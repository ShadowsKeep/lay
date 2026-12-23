import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { VERSION } from '../src/version.js';

const manifest = () => JSON.parse(readFileSync(new URL('../vscode/package.json', import.meta.url), 'utf8'));

describe('the VS Code extension manifest', () => {
  it('carries lay’s version and the VS Code it needs', () => {
    expect(manifest()).toMatchObject({ name: 'lay', publisher: 'shadowskeep', version: VERSION, engines: { vscode: '^1.101.0' } });
  });

  it('names that version wherever else it is written', () => {
    const read = (file: string) => readFileSync(new URL(`../vscode/${file}`, import.meta.url), 'utf8');
    const lock = JSON.parse(read('package-lock.json'));
    expect([lock.version, lock.packages[''].version]).toEqual([VERSION, VERSION]);
    expect(read('README.md')).toContain(`lay-${VERSION}.vsix`);
  });

  it('runs where the files are, and not in untrusted or virtual workspaces', () => {
    const m = manifest();
    expect(m.extensionKind).toEqual(['workspace']);
    expect(m.capabilities.untrustedWorkspaces.supported).toBe(false);
    expect(m.capabilities.virtualWorkspaces.supported).toBe(false);
  });
});

describe('what the extension contributes', () => {
  const source = () => readFileSync(new URL('../vscode/src/extension.ts', import.meta.url), 'utf8');

  it('registers every command it offers, and the view', () => {
    const { contributes } = manifest();
    expect(contributes.views.lay.map((v: { id: string }) => v.id)).toEqual(['lay.touches']);
    const commands: string[] = contributes.commands.map((c: { command: string }) => c.command);
    expect(commands).toEqual(['lay.openMap', 'lay.showOnMap', 'lay.connectClaude', 'lay.restart', 'lay.showLog']);
    for (const command of [...commands, 'lay.touches']) expect(source()).toContain(`'${command}'`);
  });

  it('starts nothing until the view or a command is used', () => {
    expect(manifest().activationEvents ?? []).toEqual([]);
  });
});
