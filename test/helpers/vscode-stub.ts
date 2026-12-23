/** As much of VS Code as the view in vscode/src/extension.ts touches; vitest.config.ts maps `vscode` here. */
export class EventEmitter<T> {
  private listeners: ((value: T) => void)[] = [];
  event = (listener: (value: T) => void) => void this.listeners.push(listener);
  fire(value: T): void {
    for (const listener of this.listeners) listener(value);
  }
}

export interface Folder {
  uri: { scheme: string; fsPath: string };
}

export const window: { activeTextEditor?: unknown } = {};

export const workspace = {
  workspaceFolders: [] as Folder[],
  getWorkspaceFolder: (uri: { fsPath: string }): Folder | undefined => workspace.workspaceFolders.find((f) => uri.fsPath.startsWith(`${f.uri.fsPath}/`)),
};

export const Uri = { file: (fsPath: string) => ({ scheme: 'file', fsPath }) };
