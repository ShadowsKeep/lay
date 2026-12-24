import { describe, expect, it } from 'vitest';
import { GROUPS, SETTINGS, changedJson, findSettings, readSettings, settingJson, valueOf, withSetting } from './settings';

describe('the settings', () => {
  it('each have an id, a name, a text and a default that is one of their values', () => {
    expect(new Set(SETTINGS.map((s) => s.id)).size).toBe(SETTINGS.length);
    for (const s of SETTINGS) {
      expect(s.id, s.id).toMatch(/^[a-z][A-Za-z]*(\.[a-z][A-Za-z]*)+$/);
      expect(s.about.length, s.id).toBeGreaterThan(10);
      expect(GROUPS.flatMap((g) => g.categories), s.id).toContain(s.category);
      if (s.kind === 'choice') expect(s.options.map((o) => o.value), s.id).toContain(s.normal);
      if (s.kind === 'check') expect(typeof s.normal, s.id).toBe('boolean');
      if (s.kind === 'number') expect(s.normal >= s.min && s.normal <= s.max, s.id).toBe(true);
    }
  });
});

describe('what was saved', () => {
  it('counts where it makes sense, and nowhere else', () => {
    const saved = readSettings('{"workbench.colorTheme":"light","codeMap.mostParts":100,"workbench.editor.enablePreview":false}');
    expect(valueOf(saved, 'workbench.colorTheme')).toBe('light');
    expect(valueOf(saved, 'codeMap.mostParts')).toBe(100);
    expect(valueOf(saved, 'workbench.editor.enablePreview')).toBe(false);
    expect(valueOf(saved, 'live.enabled')).toBe(true);
    for (const bad of [null, '', '{', '[]', '"x"', '{"workbench.colorTheme":"pink","codeMap.mostParts":-4,"live.enabled":"yes","constructor":1,"x.y":2}']) expect(readSettings(bad), String(bad)).toEqual({});
  });

  it('is taken over from what older versions kept', () => {
    expect(readSettings(null, { theme: 'dark', liveWindow: '24h' })).toEqual({ 'workbench.colorTheme': 'dark', 'live.timeWindow': '24h' });
    expect(readSettings(null, { theme: 'pink', liveWindow: 'x' })).toEqual({});
    // as soon as something new was saved, that counts
    expect(readSettings('{}', { theme: 'dark', liveWindow: null })).toEqual({});
  });

  it('holds only what differs from the default', () => {
    const on = withSetting({}, 'systemMap.hideWorkedOutLinks', true);
    expect(on).toEqual({ 'systemMap.hideWorkedOutLinks': true });
    expect(withSetting(on, 'systemMap.hideWorkedOutLinks', false)).toEqual({});
    expect(withSetting(on, 'systemMap.hideWorkedOutLinks', undefined)).toEqual({});
  });

  it('stays inside its limits', () => {
    expect(withSetting({}, 'codeMap.mostParts', 1e9)).toEqual({ 'codeMap.mostParts': 100000 });
    expect(withSetting({}, 'codeMap.mostParts', Number.NaN)).toEqual({});
  });
});

describe('a search', () => {
  it('finds by name, text and id, every word in any order', () => {
    expect(findSettings('theme').map((s) => s.id)).toEqual(['workbench.colorTheme']);
    expect(findSettings('map most').map((s) => s.id)).toEqual(['codeMap.mostParts']);
    expect(findSettings('live.enabled').map((s) => s.id)).toEqual(['live.enabled']);
    expect(findSettings('', {}, true)).toEqual(SETTINGS);
    expect(findSettings('nothing like this')).toEqual([]);
  });

  it('finds the changed ones with @modified, as VS Code does', () => {
    const saved = { 'live.enabled': false };
    expect(findSettings('@modified', saved).map((s) => s.id)).toEqual(['live.enabled']);
    expect(findSettings('@modified theme', saved)).toEqual([]);
    expect(findSettings('@id:live.enabled').map((s) => s.id)).toEqual(['live.enabled']);
  });
});

describe('a setting of the desktop app', () => {
  it('is found only there', () => {
    expect(findSettings('startup editor', {}, true).map((s) => s.id)).toEqual(['workbench.startupEditor']);
    expect(findSettings('startup editor')).toEqual([]);
    expect(readSettings('{"workbench.startupEditor":"none"}')).toEqual({ 'workbench.startupEditor': 'none' });
  });
});

describe('a setting as JSON', () => {
  it('is what a settings file would hold', () => {
    expect(settingJson('live.enabled', false)).toBe('"live.enabled": false');
    expect(changedJson({ 'live.enabled': false, 'workbench.colorTheme': 'light' })).toBe('{\n  "live.enabled": false,\n  "workbench.colorTheme": "light"\n}');
  });
});
