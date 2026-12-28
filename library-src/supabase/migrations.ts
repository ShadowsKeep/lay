/**
 * What the SQL migrations of a project say there is: tables and views, functions with the tables their
 * body touches, triggers and pg_cron jobs. Read with patterns, not a SQL parser, so what it cannot
 * make out is left out.
 */

export interface At {
  file: string;
  line: number;
}

export interface Touch extends At {
  table: string;
  write: boolean;
}

export interface Schema {
  tables: Map<string, At & { view?: boolean }>;
  functions: Map<string, At & { touches: Touch[] }>;
  triggers: Array<At & { table: string; fn: string }>;
  jobs: Array<At & { name: string; schedule: string; edge?: string; fn?: string }>;
}

/** Comments become spaces, so that every offset still gives the same line. */
function blankComments(sql: string): string {
  return sql.replace(/--[^\n]*|\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));
}

/** As Postgres takes it: a quoted part keeps its letters, another is lower case; "public." goes. */
export const objectName = (written: string): string =>
  (written.match(/"[^"]+"|[^."]+/g) ?? [])
    .map((part) => (part.startsWith('"') ? part.slice(1, -1) : part.toLowerCase()))
    .join('.')
    .replace(/^public\./, '');

const NAME = '((?:"[^"]+"|[A-Za-z_][\\w$]*)(?:\\.(?:"[^"]+"|[A-Za-z_][\\w$]*))?)';

const each = (text: string, pattern: string): RegExpExecArray[] => {
  const re = new RegExp(pattern, 'gi');
  const out: RegExpExecArray[] = [];
  for (let m = re.exec(text); m; m = re.exec(text)) out.push(m);
  return out;
};

function lineAt(text: string): (offset: number) => number {
  const starts = [0];
  for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) starts.push(i + 1);
  return (offset) => {
    let low = 0;
    let high = starts.length - 1;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if (starts[mid] <= offset) low = mid;
      else high = mid - 1;
    }
    return low + 1;
  };
}

/** Migrations in the order they run: a later file may drop or rename what an earlier one made. */
export function readSchema(files: ReadonlyArray<{ file: string; text: string }>): Schema {
  const schema: Schema = { tables: new Map(), functions: new Map(), triggers: [], jobs: [] };
  for (const { file, text } of files) {
    const sql = blankComments(text);
    const line = lineAt(sql);
    const at = (offset: number): At => ({ file, line: line(offset) });

    // statements in the order they are written
    const changes: Array<[number, () => void]> = [];
    for (const m of each(sql, `\\bcreate\\s+(?:or\\s+replace\\s+)?(temp(?:orary)?\\s+)?(?:unlogged\\s+)?(table|view|materialized\\s+view)\\s+(?:if\\s+not\\s+exists\\s+)?${NAME}`)) {
      const name = objectName(m[3]);
      if (!m[1]) changes.push([m.index, () => void (schema.tables.has(name) || schema.tables.set(name, { ...at(m.index), ...(/view/i.test(m[2]) ? { view: true } : {}) }))]);
    }
    for (const m of each(sql, `\\bdrop\\s+(?:table|view|materialized\\s+view)\\s+(?:if\\s+exists\\s+)?${NAME}`)) {
      changes.push([m.index, () => void schema.tables.delete(objectName(m[1]))]);
    }
    for (const m of each(sql, `\\balter\\s+table\\s+(?:if\\s+exists\\s+)?(?:only\\s+)?${NAME}\\s+rename\\s+to\\s+${NAME}`)) {
      changes.push([
        m.index,
        () => {
          const from = objectName(m[1]);
          if (!schema.tables.delete(from)) return;
          const to = objectName(m[2]);
          schema.tables.set(to.includes('.') || !from.includes('.') ? to : `${from.split('.')[0]}.${to}`, at(m.index));
        },
      ]);
    }
    for (const [, change] of changes.sort((a, b) => a[0] - b[0])) change();

    for (const m of each(sql, `\\bcreate\\s+(?:or\\s+replace\\s+)?function\\s+${NAME}\\s*\\(`)) {
      const rest = sql.slice(m.index);
      const open = /\$([A-Za-z_]*)\$/.exec(rest);
      const touches: Touch[] = [];
      const next = /\bcreate\s+(?:or\s+replace\s+)?function\b/i.exec(rest.slice(m[0].length));
      if (open && (!next || open.index < next.index + m[0].length)) {
        const start = m.index + open.index + open[0].length;
        const end = sql.indexOf(open[0], start);
        const body = sql.slice(start, end < 0 ? sql.length : end);
        for (const t of each(body, `\\b(insert\\s+into|delete\\s+from|update|from|join)\\s+(?:only\\s+)?${NAME}`)) {
          touches.push({ ...at(start + t.index), table: objectName(t[2]), write: !/^(from|join)$/i.test(t[1]) });
        }
      }
      schema.functions.set(objectName(m[1]), { ...at(m.index), touches });
    }
    for (const m of each(sql, `\\bcreate\\s+(?:or\\s+replace\\s+)?(?:constraint\\s+)?trigger\\s+\\S+\\s+(?:before|after|instead\\s+of)\\s[^;]*?\\bon\\s+${NAME}[^;]*?\\bexecute\\s+(?:function|procedure)\\s+${NAME}`)) {
      schema.triggers.push({ ...at(m.index), table: objectName(m[1]), fn: objectName(m[2]) });
    }
    for (const m of each(sql, `\\bcron\\.schedule\\s*\\(\\s*'([^']+)'\\s*,\\s*'([^']+)'\\s*,`)) {
      const after = sql.slice(m.index + m[0].length, m.index + m[0].length + 2000);
      const command = after.split(/\)\s*;/)[0];
      const edge = /functions\/v1\/([A-Za-z0-9_-]+)/.exec(command)?.[1];
      const fn = new RegExp(`\\bselect\\s+${NAME}\\s*\\(`, 'i').exec(command)?.[1];
      schema.jobs.push({ ...at(m.index), name: m[1], schedule: m[2], ...(edge ? { edge } : {}), ...(fn ? { fn: objectName(fn) } : {}) });
    }
  }
  return schema;
}
