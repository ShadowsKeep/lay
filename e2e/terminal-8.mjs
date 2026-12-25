/** lay mcp: the server an AI assistant talks to, one message a line. */
import assert from 'node:assert/strict';
import { sleep } from './lib/browser.mjs';
import { ends, place, scanned } from './terminal.mjs';
import { LIVE_MAP, call } from './terminal-7.mjs';
import { shop } from './terminal-11.mjs';

export const title = 'lay mcp';
export const start = place;

const TOOLS = ['projects', 'overview', 'search', 'connections', 'touches', 'issues', 'security', 'live', 'scan'];
const WRITTEN = "import { gone } from './nowhere';\nexport const one = (): number => 1;\nexport const two = (): number => one();\nexport const lost = gone;\n";
/** Starts lay mcp and talks to it: ask(method, params) → the answer, tool(name, arguments) → its result. */
function connect(t, args = [], how) {
  const it = t.start(['mcp', ...args], how);
  const answers = [];
  let seen = 0;
  let next = 0;
  const read = () => {
    const lines = it.out.slice(seen).split('\n');
    seen += lines.slice(0, -1).reduce((n, line) => n + line.length + 1, 0);
    for (const line of lines.slice(0, -1)) if (line.trim()) answers.push(JSON.parse(line));
  };
  it.child.stdout.on('data', read);
  const send = (value) => it.child.stdin.write(`${typeof value === 'string' ? value : JSON.stringify(value)}\n`);
  const answer = async (id) => {
    for (const until = Date.now() + 30_000; Date.now() < until; await sleep(10)) {
      const found = answers.find((a) => a.id === id);
      if (found) return found;
      if (it.child.exitCode !== null) break;
    }
    throw new Error(`No answer to ${id}:\n${it.out.slice(-2000)}\n${it.err}`);
  };
  const ask = async (method, params) => { const id = ++next; send({ jsonrpc: '2.0', id, method, ...(params ? { params } : {}) }); return answer(id); };
  return {
    ...it,
    it,
    answers,
    send,
    answer,
    ask,
    hello: async (protocolVersion = '2025-11-25') => { const r = await ask('initialize', { protocolVersion, capabilities: {}, clientInfo: { name: 'demo', version: '1' } }); send({ jsonrpc: '2.0', method: 'notifications/initialized' }); return r; },
    async tool(name, args = {}) {
      const { result, error } = await ask('tools/call', { name, arguments: args });
      assert.ok(result, JSON.stringify(error));
      const text = result.content.map((c) => c.text).join('\n');
      return { wrong: result.isError === true, text, json: () => JSON.parse(text) };
    },
  };
}
/** One server on the example project, for the lines that only ask. */
const shared = (t) => t.once('mcp', async () => { const { project } = await scanned(t); const mcp = connect(t, ['--root', project]); await mcp.hello(); return mcp; });
const tool = async (t, name, args) => (await shared(t)).tool(name, args);
const works = async (t, name, args) => { const r = await tool(t, name, args); assert.equal(r.wrong, false, r.text); return r; };
const says = async (t, name, args, text) => { const r = await tool(t, name, args); assert.equal(r.wrong, true, `${name} ${JSON.stringify(args)} was taken: ${r.text.slice(0, 200)}`); assert.match(r.text, text); };

export default function ({ group, check }) {
  group('Talking to it', () => {
    check('says hello in each version of the protocol it knows, with its name, its version and how to begin', async (_, t) => {
      const project = t.small('hello', { 'a.ts': 'export {};' });
      for (const version of ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']) {
        const mcp = connect(t, ['--root', project]);
        const { result } = await mcp.hello(version);
        assert.deepEqual([result.protocolVersion, result.serverInfo.name], [version, 'lay']);
        assert.match(result.serverInfo.version, /^\d+\.\d+\.\d+$/);
        assert.match(result.instructions, /Start with overview/);
        await mcp.it.stop();
      }
    });
    check('a client with a version it does not know gets the newest one it does', async (_, t) => {
      const mcp = connect(t, ['--root', t.small('future', { 'a.ts': 'export {};' })]);
      assert.equal((await mcp.hello('2030-01-01')).result.protocolVersion, '2025-11-25');
      await mcp.it.stop();
    });
    check('several messages in one line get their answers in one line', async (_, t) => {
      const mcp = await shared(t);
      mcp.send([{ jsonrpc: '2.0', id: 'one', method: 'ping' }, { jsonrpc: '2.0', method: 'notifications/other' }, { jsonrpc: '2.0', id: 'two', method: 'nosuch' }]);
      let both;
      for (let i = 0; i < 200 && !both; i++, await sleep(20)) both = mcp.answers.find(Array.isArray);
      assert.deepEqual(both.map((a) => [a.id, a.error?.code]).sort(), [['one', undefined], ['two', -32601]]);
      const before = mcp.answers.length;
      mcp.send([]);
      for (let i = 0; i < 200 && mcp.answers.length === before; i++) await sleep(20);
      assert.equal(mcp.answers.at(-1).error.code, -32600);
    });
    check('answers without hello to a client that names the version in each message', async (_, t) => {
      const mcp = connect(t, ['--root', t.small('modern', { 'a.ts': 'export {};' })]);
      const _meta = { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {} };
      assert.equal((await mcp.ask('tools/list', { _meta })).result.tools.length, TOOLS.length);
      assert.equal((await mcp.ask('tools/list')).error.code, -32602);
      assert.ok((await mcp.ask('tools/list', { _meta: { ..._meta, 'io.modelcontextprotocol/protocolVersion': '2030-01-01' } })).error);
      await mcp.it.stop();
    });
    check('lists the nine tools of the document, each with a description and a schema that refuses other names', async (_, t) => {
      const { result } = await (await shared(t)).ask('tools/list');
      assert.deepEqual(result.tools.map((x) => x.name), TOOLS);
      for (const x of result.tools) {
        assert.ok(x.description.length > 20, x.name);
        assert.equal(x.inputSchema.additionalProperties, false, x.name);
        assert.equal(x.annotations.readOnlyHint, x.name !== 'scan', x.name);
      }
      const names = (name) => Object.keys(result.tools.find((x) => x.name === name).inputSchema.properties).filter((p) => p !== 'project');
      assert.deepEqual([names('projects'), names('search'), names('touches'), names('issues')], [[], ['query', 'in', 'kind', 'limit', 'similar'], ['target', 'direction', 'depth', 'limit'], ['severity', 'kind', 'under', 'source', 'limit', 'offset']]);
    });
    check('a wrong message gets an error and the server goes on', async (_, t) => {
      const mcp = await shared(t);
      const before = mcp.answers.length;
      mcp.send('{ not json');
      for (let i = 0; i < 200 && mcp.answers.length === before; i++) await sleep(20);
      assert.equal(mcp.answers.at(-1).error.code, -32700);
      assert.equal((await mcp.ask('nosuch/method')).error.code, -32601);
      assert.equal((await mcp.ask('tools/call', { name: 'nosuch', arguments: {} })).error.code, -32602);
      assert.deepEqual((await mcp.ask('ping')).result, {});
    });
    check('stops with 0 when the client is gone', async (_, t) => {
      const r = await t.lay(['mcp', '--root', t.small('gone', { 'a.ts': 'export {};' })]);
      assert.equal(ends(r, 0).out, '');
    });
    check('a word or an option it does not know is named', async (_, t) => {
      const [word, option] = await t.all([['mcp', 'demo'], ['mcp', '--nosuch']]);
      assert.match(ends(word, 2).err, /unexpected argument "demo"/);
      assert.match(ends(option, 2).err, /unknown option --nosuch/);
    });
    check('a --root that is not there is told, not called a project without a scan', async (_, t) => {
      const mcp = connect(t, ['--root', 'not-here']);
      await mcp.hello();
      const { text } = await mcp.tool('overview');
      await mcp.it.stop();
      assert.match(`${mcp.it.err}${text}`, /not a directory|is not there|does not exist/);
    });
  });

  group('The tools', () => {
    check('projects lists the scan with its id and age', async (_, t) => {
      const list = (await works(t, 'projects')).text;
      assert.match(list, /demo-[0-9a-f]{12}/);
      assert.match(list, /ageSeconds/);
    });
    check('overview has the apps, services, datastores and the failed line of lay.ts', async (_, t) => {
      const { text } = await works(t, 'overview');
      for (const word of ['shop-shipping', 'compose:service:website', 'compose:datastore:db', 'http:external:stripe', 'ageSeconds']) assert.ok(text.includes(word), word);
      assert.match(text, /hooks\.slack\.com|"failed": ?1/);
    });
    check('search finds code and parts, and in, kind, limit and similar narrow it', async (_, t) => {
      assert.match((await works(t, 'search', { query: 'pay' })).text, /function sym:website\/src\/checkout\.ts#pay L1-7/);
      assert.match((await works(t, 'search', { query: 'website', in: 'system' })).text, /system \S+ compose:service:website/);
      assert.doesNotMatch((await works(t, 'search', { query: 'website', in: 'code' })).text, /compose:service/);
      const { results, truncated } = (await works(t, 'search', { query: 'parcel', kind: ['file'], limit: 1 })).json();
      assert.deepEqual([results.length, /^file file:/.test(results[0]), truncated], [1, true, true]);
      const exact = (await works(t, 'search', { query: 'parcel' })).json();
      const near = (await works(t, 'search', { query: 'parcel', similar: true, limit: 50 })).json();
      assert.deepEqual([exact.results.length, near.results.length], [1, 1 + exact.similar]);
      assert.deepEqual((await works(t, 'search', { query: 'zzzz' })).json().results, []);
    });
    check('connections shows what goes in and out of a part, and the way between two', async (_, t) => {
      const all = (await works(t, 'connections', { from: 'website' })).text;
      assert.match(all, /out other=Stripe http compose:service:website http:external:stripe declared at website\/src\/checkout\.ts:2/);
      assert.match((await works(t, 'connections', { from: 'website', to: 'Stripe' })).text, /http compose:service:website http:external:stripe/);
      await says(t, 'connections', { from: 'nosuch' }, /nosuch/);
    });
    check('touches shows both sides of a file, a symbol and a part', async (_, t) => {
      assert.match((await works(t, 'touches', { target: 'website/src/checkout.ts' })).text, /stripe/i);
      assert.match((await works(t, 'touches', { target: 'website/src/checkout.ts#pay', direction: 'out', depth: 2 })).text, /pay/);
      await works(t, 'touches', { target: 'compose:service:website', direction: 'in' });
      await says(t, 'touches', { target: 'nosuch.ts' }, /nosuch\.ts/);
    });
    check('issues shows errors and warnings first, the rest when asked', async (_, t) => {
      assert.match((await works(t, 'issues')).text, /map\/unknown-node/);
      const info = (await works(t, 'issues', { severity: ['info'], source: 'code', limit: 2 })).text;
      assert.match(info, /unused-export|orphan-file/);
      assert.match(info, /"?nextOffset"?/);
      assert.match((await works(t, 'issues', { severity: ['info'], under: 'website' })).text, /checkout\.ts/);
    });
    check('security and live say what to do when there is nothing yet', async (_, t) => {
      assert.match((await tool(t, 'security')).text, /lay security/);
      const live = (await works(t, 'live')).text;
      assert.match(live, /"live":false,"note":"no live data: record traffic with lay live <dir> or lay ingest"/);
    });
    check('live has the traffic that was recorded, in each of its views', async (_, t) => {
      const project = t.demo('mcp-live', { 'lay.ts': LIVE_MAP });
      ends(await t.lay(['scan', 'mcp-live']), 0);
      t.put('mcp-live.log', `${call()}\n${call(undefined, { source: { collector: 'node', service: 'somebody' }, host: 'else.example.com' })}\n`);
      ends(await t.lay(['ingest', 'mcp-live.log', '--format', 'ndjson', '--project', 'mcp-live']), 0);
      const mcp = connect(t, ['--root', project]);
      await mcp.hello();
      const summary = (await mcp.tool('live')).json();
      assert.deepEqual([summary.totals.observations, summary.linksWithTraffic, summary.liveOnlyLinks, summary.tests.passed], [2, 1, 1, 1]);
      const links = (await mcp.tool('live', { view: 'links', window: '24h' })).json();
      assert.deepEqual(links.links.map((l) => [l.inCode, l.to, l.count]), [[true, 'http:external:stripe', 1], [false, 'else.example.com', 1]]);
      assert.equal((await mcp.tool('live', { view: 'links', limit: 1 })).json().links.length, 1);
      assert.deepEqual((await mcp.tool('live', { view: 'unmatched' })).json().unmatched, []);
      const tests = (await mcp.tool('live', { view: 'tests' })).json();
      assert.deepEqual(tests.results.map((r) => [r.status, r.label]), [['pass', 'website -> Stripe (http)']]);
      const wrong = await mcp.tool('live', { window: '5x' });
      assert.deepEqual([wrong.wrong, wrong.text], [true, 'invalid window "5x" (use 15m, 1h, 24h, 7d or <iso>..<iso> with from before to)']);
      await mcp.it.stop();
    });
    check('security gives the answer of the last check, and asks nobody', async (_, t) => {
      ends(await shop(t, 'mcp-safe')('--online', 'on'), 0);
      const mcp = connect(t, ['--root', t.at('mcp-safe')]);
      await mcp.hello();
      const all = (await mcp.tool('security')).text;
      assert.match(all, /left-pad/);
      assert.match(all, /1\.3\.0/);
      assert.match(all, /GHSA-demo|CVE-2026-1111/);
      assert.doesNotMatch((await mcp.tool('security', { group: 'malware' })).text, /GHSA-demo/);
      await mcp.it.stop();
    });
    check('scan reads the code again, and the next answer knows it', async (_, t) => {
      const project = t.small('rescan', { 'a.ts': WRITTEN });
      const mcp = connect(t, ['--root', project]);
      await mcp.hello();
      const none = await mcp.tool('overview');
      assert.equal(none.wrong, true);
      assert.match(none.text, /no saved scan for .*; call the scan tool \(or run lay scan there\)/);
      assert.equal((await mcp.tool('scan')).wrong, false);
      assert.match((await mcp.tool('issues')).text, /unresolved-import/);
      t.put('rescan/a.ts', 'export const brandNew = 1;\n');
      assert.match((await mcp.tool('search', { query: 'two' })).text, /changedSinceScan/);
      assert.equal((await mcp.tool('scan', { typecheck: 'off' })).wrong, false);
      assert.match((await mcp.tool('search', { query: 'brandNew' })).text, /sym:a\.ts#brandNew/);
      await mcp.it.stop();
    });
    check('every tool names what is wrong with its arguments and what is right', async (_, t) => {
      await says(t, 'search', {}, /"query" is required/);
      await says(t, 'search', { query: '' }, /query/);
      await says(t, 'search', { query: 5 }, /"query" must be/);
      await says(t, 'search', { query: 'a', limit: 0 }, /"limit" must be from 1 to 50/);
      await says(t, 'search', { query: 'a', in: 'bad' }, /"in" must be one of code, system, all/);
      await says(t, 'search', { query: 'a', text: 'b' }, /unknown argument "text"; search takes .*query/);
      await says(t, 'connections', {}, /"from" is required/);
      await says(t, 'touches', { target: 'website/src/checkout.ts', depth: 9 }, /"depth" must be from 1 to 3/);
      await says(t, 'issues', { severity: ['bad'] }, /severity.*error, warn, info/);
      await says(t, 'issues', { offset: -1 }, /"offset" must be/);
      await says(t, 'security', { group: 'bad' }, /"group" must be one of malware, exploited, used, dev/);
      await says(t, 'live', { view: 'bad' }, /"view" must be one of summary, links, unmatched, tests/);
      await says(t, 'scan', { typecheck: 'bad' }, /"typecheck" must be one of auto, on, off/);
      await says(t, 'overview', { project: 'nosuch' }, /no such project; call the projects tool for the ids/);
      await says(t, 'projects', { project: 'x' }, /unknown argument "project"/);
    });
    check('a kind that does not exist gets the kinds that do', async (_, t) => {
      assert.match((await works(t, 'search', { query: 'pay', kind: ['nosuch'] })).text, /"kindsFound":\[.*"function"/);
      assert.match((await works(t, 'issues', { kind: ['nosuch'] })).text, /"kindsFound":\[.*"map\/unknown-node"/);
    });
    check('live refuses a wrong window, also when there is no traffic yet', async (_, t) => {
      await says(t, 'live', { window: '5x' }, /15m, 1h, 24h, 7d/);
    });
    check('--config that is not there is told by scan', async (_, t) => {
      const mcp = connect(t, ['--root', t.small('no-config', { 'a.ts': 'export {};' }), '--config', 'nowhere.json']);
      await mcp.hello();
      const r = await mcp.tool('scan');
      await mcp.it.stop();
      assert.equal(r.wrong, true);
      assert.match(r.text, /config file not found: .*nowhere\.json/);
    });
    check('CLAUDE_PROJECT_DIR is the project when there is no --root, and without both the folder it is in', async (_, t) => {
      const { project } = await scanned(t);
      for (const how of [{ env: { CLAUDE_PROJECT_DIR: project } }, { cwd: project }]) {
        const mcp = connect(t, [], how);
        await mcp.hello();
        assert.match((await mcp.tool('overview')).text, /shop-shipping/);
        await mcp.it.stop();
      }
    });
  });
}
