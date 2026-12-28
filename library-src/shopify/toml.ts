/** The few keys of a shopify.app.toml or extension toml the pack reads. Not a TOML parser. */

export interface Entry {
  /** The table it stands in, "" at the top: "webhooks.subscriptions". */
  table: string;
  /** Which of the tables of that name ([[…]]) it is in. */
  block: number;
  key: string;
  values: string[];
  line: number;
}

export function readToml(text: string): Entry[] {
  const lines = text.split('\n');
  const out: Entry[] = [];
  let table = '';
  let block = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    const header = /^\[\[?\s*([\w.-]+)\s*\]\]?/.exec(line);
    if (header) {
      table = header[1];
      block++;
      continue;
    }
    const pair = /^([\w.-]+)\s*=\s*(.*)$/.exec(line);
    if (!pair) continue;
    const at = i + 1;
    let value = pair[2];
    // a list written over several lines
    while (value.startsWith('[') && !/\]\s*(#.*)?$/.test(value) && i + 1 < lines.length) value += ` ${lines[++i].replace(/^\s*#.*$/, '').trim()}`;
    const strings = [...value.matchAll(/"((?:[^"\\]|\\.)*)"|'([^']*)'/g)].map((m) => m[1] ?? m[2]);
    out.push({ table, block, key: pair[1], values: value.startsWith('[') ? strings : [strings[0] ?? value.replace(/\s*#.*$/, '')], line: at });
  }
  return out;
}
