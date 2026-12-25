/** The one module that knows VS Code: the view, the commands, and the lay server behind them. */
import { execFile, spawn } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import * as vscode from 'vscode';
import type { OpenRequest, TouchesResponse } from '../../src/model/api.js';
import { type ConnectDeps, connectClaude, runnable } from './claude.js';
import { BROWSER_COMMAND, type MapHost, mapHash, openMap, themeOf } from './map.js';
import { LayServers, type ServeChild, openAsked } from './server.js';
import { type Row as Item, modelEvents, nextFile, relativeFile, touchRows } from './view.js';

const RETRY_MS = 2000;
const CONNECT_TIMEOUT_MS = 180_000;

let servers: LayServers | undefined;

const fileOf = (editor: vscode.TextEditor | undefined) => editor && { scheme: editor.document.uri.scheme, fsPath: editor.document.uri.fsPath };

/** The folder lay serves for a file: the one that holds it, else the first. */
function folderOf(file: string | undefined): vscode.WorkspaceFolder | undefined {
  const holding = file === undefined ? undefined : vscode.workspace.getWorkspaceFolder(vscode.Uri.file(file));
  return holding ?? vscode.workspace.workspaceFolders?.find((f) => f.uri.scheme === 'file');
}

/** What `vscode.open` takes to show a place in a file. */
function opening(folder: vscode.Uri, { file, line = 1, col = 1 }: OpenRequest): [vscode.Uri, vscode.TextDocumentShowOptions] {
  const at = new vscode.Position(Math.max(0, line - 1), Math.max(0, col - 1));
  return [vscode.Uri.joinPath(folder, file), { selection: new vscode.Range(at, at) }];
}

const openFile = (folder: vscode.Uri, at: OpenRequest) => vscode.commands.executeCommand('vscode.open', ...opening(folder, at));

async function touches(url: string, file: string): Promise<TouchesResponse | undefined> {
  const response = await fetch(`${url}/api/touches?file=${encodeURIComponent(file)}`);
  if (response.status === 404) return undefined;
  if (!response.ok) throw new Error(`lay answered ${response.status}`);
  return (await response.json()) as TouchesResponse;
}

export class TouchesView implements vscode.TreeDataProvider<Item> {
  private readonly changed = new vscode.EventEmitter<Item | undefined>();
  readonly onDidChangeTreeData = this.changed.event;
  tree!: vscode.TreeView<Item>;
  file = nextFile(undefined, fileOf(vscode.window.activeTextEditor));
  private rows: Item[] = [];
  private stale = true;
  private generation = 0;
  private starting = false;
  private following?: { url: string; abort: AbortController };
  private retry?: NodeJS.Timeout;

  constructor(private readonly lay: LayServers) {}

  /** VS Code asks only while the view is on screen, so nothing starts before it is. */
  getChildren(element?: Item): Item[] {
    if (element) return element.children ?? [];
    if (this.stale) {
      this.stale = false;
      void this.load();
    }
    return this.rows;
  }

  getTreeItem(item: Item): vscode.TreeItem {
    const state = !item.children?.length
      ? vscode.TreeItemCollapsibleState.None
      : this.rows.includes(item)
        ? vscode.TreeItemCollapsibleState.Expanded
        : vscode.TreeItemCollapsibleState.Collapsed;
    const element = new vscode.TreeItem(item.label, state);
    if (item.detail) element.description = item.detail;
    element.tooltip = item.detail ? `${item.label}\n${item.detail}` : item.label;
    const folder = folderOf(this.file);
    if (item.command) element.command = { command: item.command, title: item.label };
    else if (item.at && folder) {
      element.command = { command: 'vscode.open', title: 'Open', arguments: opening(folder.uri, item.at) };
    }
    return element;
  }

  /** Read again, when the view is next on screen. */
  invalidate(): void {
    this.stale = true;
    this.changed.fire(undefined);
  }

  follow(editor: vscode.TextEditor | undefined): void {
    const next = nextFile(this.file, fileOf(editor));
    if (next === this.file) return;
    this.file = next;
    this.rows = [];
    this.invalidate();
  }

  progress(line: string): void {
    if (this.starting && line.trim()) this.tree.message = line.trim();
  }

  stopped(folder: string, reason: string): void {
    if (folderOf(this.file)?.uri.fsPath !== folder) return;
    this.following?.abort.abort();
    this.following = undefined;
    this.show(`lay stopped: ${reason}`, [{ label: 'Restart lay', command: 'lay.restart' }, { label: 'Show the Log', command: 'lay.showLog' }]);
  }

  dispose(): void {
    clearTimeout(this.retry);
    this.following?.abort.abort();
  }

  private show(message: string | undefined, rows: Item[] = []): void {
    this.tree.message = message;
    this.rows = rows;
    this.changed.fire(undefined);
  }

  private async load(): Promise<void> {
    const generation = ++this.generation;
    const current = () => generation === this.generation;
    clearTimeout(this.retry);
    const folder = folderOf(this.file);
    if (!folder) return this.show('Open a folder to see what its files touch.');
    const file = this.file && relativeFile(folder.uri.fsPath, this.file);
    // switching files does not restart a lay that stopped; Restart and the commands do
    const reason = this.lay.stopped(folder.uri.fsPath);
    if (reason) return this.stopped(folder.uri.fsPath, reason);

    let url: string;
    try {
      this.starting = true;
      url = await this.lay.url(folder.uri.fsPath);
    } catch (error) {
      if (current()) this.stopped(folder.uri.fsPath, (error as Error).message);
      return;
    } finally {
      this.starting = false;
    }
    // only the latest load: a slower folder must not take over the events of the one on screen
    if (!current()) return;
    this.watch(url);
    if (!this.file) return this.show('Open a file to see what it touches.');
    if (!file) return this.show('This file is outside the folder.');

    try {
      const response = await touches(url, file);
      if (!current()) return;
      if (!response) return this.show('This file is not in the scan.');
      const rows = touchRows(response);
      // above the tree: VS Code hides a single view's description and capitalises its title
      this.show(file, rows);
      if (response.system === 'pending' || response.refreshing) this.retry = setTimeout(() => this.invalidate(), RETRY_MS);
    } catch (error) {
      if (current()) this.show((error as Error).message, [{ label: 'Restart lay', command: 'lay.restart' }]);
    }
  }

  /** Read again whenever the server says the scan changed. */
  private watch(url: string): void {
    if (this.following?.url === url) return;
    this.following?.abort.abort();
    const following = { url, abort: new AbortController() };
    this.following = following;
    void (async () => {
      const response = await fetch(`${url}/api/events`, { signal: following.abort.signal });
      const decoder = new TextDecoder();
      let buffer = '';
      for await (const chunk of response.body!) {
        const events = modelEvents(buffer + decoder.decode(chunk as Uint8Array, { stream: true }));
        buffer = events.rest;
        if (events.changed) this.invalidate();
      }
    })()
      .catch(() => {})
      .finally(() => {
        if (this.following === following) this.following = undefined;
      });
  }
}

async function connect(context: vscode.ExtensionContext, output: vscode.OutputChannel): Promise<void> {
  const { findProgram, isProjectProgram } = (await import(pathToFileURL(context.asAbsolutePath('lay/dist/which.js')).href)) as typeof import('../../src/which.js');
  const storage = context.globalStorageUri.fsPath;
  mkdirSync(storage, { recursive: true });
  const projects = (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath);

  const deps: ConnectDeps = {
    find: (name) => {
      const found = findProgram(name, storage);
      return found && !projects.some((folder) => isProjectProgram(found, folder)) ? found : undefined;
    },
    bundled: () => {
      const extension = vscode.extensions.getExtension('anthropic.claude-code');
      const binary = extension && path.join(extension.extensionPath, 'resources', 'native-binary', process.platform === 'win32' ? 'claude.exe' : 'claude');
      return binary && existsSync(binary) ? binary : undefined;
    },
    run: (program, args) =>
      new Promise((resolve) => {
        const run = runnable(program, args, process.platform, process.env);
        const options = { cwd: storage, timeout: CONNECT_TIMEOUT_MS, windowsHide: true, windowsVerbatimArguments: run.windowsVerbatimArguments };
        output.appendLine(`> ${program} ${args.join(' ')}`);
        const child = execFile(run.file, run.args, options, (error, stdout, stderr) => {
          output.append(stdout + stderr);
          const code = error ? (typeof error.code === 'number' ? error.code : 1) : 0;
          resolve({ code, stdout, stderr: stderr || (error && !stdout ? error.message : '') });
        });
        child.stdin?.end();
      }),
    confirm: async (commands) =>
      (await vscode.window.showInformationMessage('Connect Claude to lay?', { modal: true, detail: `This runs:\n\n${commands.join('\n')}` }, 'Run')) === 'Run',
  };

  const result = await vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title: 'lay: connecting Claude' }, () => connectClaude(deps));
  switch (result.kind) {
    case 'already':
      void vscode.window.showInformationMessage('Claude is already connected to lay.');
      return;
    case 'installed':
    case 'enabled':
      void vscode.window.showInformationMessage('Claude is connected to lay. Start a new Claude session to use it.');
      return;
    case 'missing':
      void vscode.window.showWarningMessage(`lay's Claude plugin needs ${result.what.join(', ')}.`);
      return;
    case 'noClaude':
      if (await vscode.window.showWarningMessage('Claude Code was not found. Run these two commands where it is installed.', 'Copy Commands')) {
        await vscode.env.clipboard.writeText(result.commands.join('\n'));
      }
      return;
    case 'failed':
      if (await vscode.window.showErrorMessage(`${result.command} failed. ${result.output.split('\n').at(-1) ?? ''}`, 'Show Log')) output.show();
      return;
  }
}

export function activate(context: vscode.ExtensionContext): void {
  const output = vscode.window.createOutputChannel('lay');
  let view: TouchesView;
  const lay = new LayServers({
    execPath: process.execPath,
    cli: context.asAbsolutePath('lay/dist/cli.js'),
    cwd: context.globalStorageUri.fsPath,
    env: process.env,
    spawn: (command, args, options) => spawn(command, args, options) as unknown as ServeChild,
    onLine: (folder, line) => {
      output.appendLine(line);
      view.progress(line);
      const at = openAsked(line);
      if (at) void openFile(vscode.Uri.file(folder), at);
    },
    onStop: (folder, reason) => {
      output.appendLine(reason);
      view.stopped(folder, reason);
    },
  });
  servers = lay;
  view = new TouchesView(lay);
  view.tree = vscode.window.createTreeView('lay.touches', { treeDataProvider: view });

  const host: MapHost = {
    external: async (url) => (await vscode.env.asExternalUri(vscode.Uri.parse(url))).toString(true),
    commands: async () => vscode.commands.getCommands(true),
    browser: async (url, reuse) => void (await vscode.commands.executeCommand(BROWSER_COMMAND, { url, reuseUrlFilter: reuse })),
    // as a string, so the part after # is not encoded a second time
    system: async (url) => void (await vscode.env.openExternal(url as unknown as vscode.Uri)),
    theme: () => themeOf(vscode.window.activeColorTheme.kind),
  };

  /** Run something that needs the server, saying so while it starts and why if it cannot. */
  const withServer = async (act: (url: string, folder: vscode.WorkspaceFolder) => Promise<void>): Promise<void> => {
    const folder = folderOf(view.file);
    if (!folder) return void vscode.window.showInformationMessage('Open a folder first.');
    try {
      const url = await vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title: 'lay: scanning' }, () => lay.url(folder.uri.fsPath));
      view.invalidate();
      await act(url, folder);
    } catch (error) {
      if (await vscode.window.showErrorMessage(`lay: ${(error as Error).message}`, 'Show Log')) output.show();
    }
  };

  context.subscriptions.push(
    output,
    view.tree,
    view,
    vscode.window.onDidChangeActiveTextEditor((editor) => view.follow(editor)),
    vscode.workspace.onDidChangeWorkspaceFolders(() => view.invalidate()),
    vscode.commands.registerCommand('lay.openMap', () => withServer((url) => openMap(url, '', host))),
    vscode.commands.registerCommand('lay.showOnMap', () =>
      withServer(async (url, folder) => {
        const file = view.file && relativeFile(folder.uri.fsPath, view.file);
        const found = file ? await touches(url, file) : undefined;
        const at = found?.ancestors.length ? mapHash(found.file, found.ancestors) : '';
        await openMap(url, at, host);
        if (!at) void vscode.window.showInformationMessage(file ? `${file} is not on the map: lay reads the TypeScript and JavaScript files of a project.` : 'Open a file of this folder first, to see it on the map.');
      }),
    ),
    vscode.commands.registerCommand('lay.connectClaude', async () => {
      try {
        await connect(context, output);
      } catch (error) {
        if (await vscode.window.showErrorMessage(`lay: ${(error as Error).message}`, 'Show Log')) output.show();
      }
    }),
    vscode.commands.registerCommand('lay.restart', async () => {
      const folder = folderOf(view.file);
      if (!folder) return void vscode.window.showInformationMessage('Open a folder first: lay runs for the folder that is open.');
      // the view follows the start; a failure arrives through onStop
      void lay.restart(folder.uri.fsPath).catch(() => {});
      await new Promise((resolve) => setImmediate(resolve));
      view.invalidate();
    }),
    vscode.commands.registerCommand('lay.showLog', () => output.show()),
  );
}

export function deactivate(): Promise<void> | undefined {
  return servers?.dispose();
}
