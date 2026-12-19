// The start page. Names and paths come from disk and from kit files, so they are only ever set as text,
// never as HTML. Files to read or write are chosen in native dialogs on the Rust side.
const { invoke } = window.__TAURI__.core;
const $ = (id) => document.getElementById(id);

let view = 'projects';
let chosen = null;
let scanning = false;
let lastStatusError = null;

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter((c) => c !== null && c !== undefined));
  return node;
}

function fail(message) {
  $('error').textContent = message ?? '';
  $('error').hidden = !message;
}

/** Runs a command and shows its error on the page; returns undefined when it failed. */
async function run(command, args) {
  fail(null);
  try {
    return await invoke(command, args);
  } catch (error) {
    fail(String(error));
    return undefined;
  }
}

// --- sections ---------------------------------------------------------------------------------

function show(next) {
  view = next;
  for (const name of ['projects', 'packs', 'ai']) $(`view-${name}`).hidden = scanning || name !== view;
  for (const button of document.querySelectorAll('nav button')) {
    if (button.dataset.view === view) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  }
}

for (const button of document.querySelectorAll('nav button')) {
  button.addEventListener('click', () => {
    fail(null);
    show(button.dataset.view);
    if (view === 'projects') showProjects();
    if (view === 'packs') showPacks();
    if (view === 'ai') showAi();
  });
}

// --- projects ---------------------------------------------------------------------------------

const SVG = 'http://www.w3.org/2000/svg';
const svg = (tag, attrs) => {
  const node = document.createElementNS(SVG, tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
  return node;
};

/** A tiny picture of the last scan: parts as dots, links as lines, broken parts in red. */
function thumbnail(thumb) {
  const picture = svg('svg', { class: 'thumb', viewBox: '0 0 96 64', 'aria-hidden': 'true' });
  if (!thumb) return picture;
  const at = (n) => ({ x: 8 + n.x * 80, y: 8 + n.y * 48 });
  for (const [a, b] of thumb.links) {
    const from = thumb.nodes[a];
    const to = thumb.nodes[b];
    if (from && to) picture.append(svg('line', { x1: at(from).x, y1: at(from).y, x2: at(to).x, y2: at(to).y }));
  }
  for (const node of thumb.nodes) {
    const p = at(node);
    const kind = node.bad ? 'bad' : node.app ? 'app' : 'part';
    picture.append(svg('circle', { cx: p.x, cy: p.y, r: node.app ? 3.5 : 2.5, class: kind }));
  }
  return picture;
}

function ago(iso) {
  const seconds = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  if (seconds < 90) return 'just now';
  if (seconds < 5400) return `${Math.round(seconds / 60)} min ago`;
  if (seconds < 129600) return `${Math.round(seconds / 3600)} h ago`;
  return `${Math.round(seconds / 86400)} days ago`;
}

const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

function counts(project) {
  const box = el('span', { className: 'counts' });
  if (project.missing) return el('span', { className: 'counts' }, el('b', { className: 'warn', textContent: 'folder missing' }));
  const c = project.counts;
  if (!c) return box;
  if (c.errors) box.append(el('b', { className: 'err', textContent: `${c.errors} to fix` }));
  else if (c.warnings) box.append(el('b', { className: 'warn', textContent: plural(c.warnings, 'warning') }));
  else box.append(el('b', { className: 'ok', textContent: 'nothing broken' }));
  box.append(`${plural(c.nodes, 'part')}, ${plural(c.links, 'link')}`);
  return box;
}

function choose(project) {
  chosen = project;
  $('chosen').hidden = !project;
  if (!project) return;
  $('chosen-folder').textContent = project.folder;
  $('chosen-config').textContent = project.config ?? "No settings file: lay uses the folder's lay.config.json if it has one, otherwise scans everything.";
  $('drop-config').hidden = !project.config;
}

async function openProject(project) {
  choose(null);
  await run('open', { project: { folder: project.folder, config: project.config ?? null } });
  await refresh();
}

let renders = 0;

async function showProjects() {
  // The plain list is instant; the pictures and counts come from the saved scans a moment later.
  const render = ++renders;
  const recent = (await run('recent')) ?? [];
  if (render !== renders) return;
  renderProjects(recent);
  if (!recent.length) return;
  const detailed = await invoke('projects').catch(() => null);
  if (detailed && render === renders) renderProjects(detailed);
}

function renderProjects(projects) {
  $('no-projects').hidden = projects.length > 0;
  $('projects').replaceChildren(
    ...projects.map((project) => {
      const name = project.folder.split(/[\\/]/).filter(Boolean).pop() ?? project.folder;
      const where = project.scannedAt ? `${project.folder} · scanned ${ago(project.scannedAt)}` : project.folder;
      const main = el('button', { className: 'project', disabled: !!project.missing },
        thumbnail(project.thumb),
        el('span', {}, el('strong', { textContent: name }), el('span', { className: 'path', textContent: where })),
        counts(project));
      main.addEventListener('click', () => openProject(project));
      const settings = el('button', { className: 'quiet', textContent: 'Settings', title: project.config ?? 'Choose a settings file' });
      settings.addEventListener('click', () => choose({ folder: project.folder, config: project.config ?? null }));
      const forget = el('button', { className: 'quiet', textContent: 'Forget', title: 'Remove from this list. Nothing on disk is deleted.' });
      forget.addEventListener('click', async () => {
        await run('forget', { folder: project.folder });
        await showProjects();
      });
      return el('li', {}, main, settings, forget);
    }),
  );
}

async function openFolder(folder) {
  // Windows ignores case in a path; elsewhere (a path that starts with "/") two spellings are two folders.
  const same = (path) => (path.startsWith('/') ? path : path.toLowerCase());
  const known = ((await run('recent')) ?? []).find((p) => same(p.folder) === same(folder));
  show('projects');
  choose({ folder, config: known?.config ?? null });
}

$('pick-folder').addEventListener('click', async () => {
  const folder = await run('pick_folder');
  if (folder) await openFolder(folder);
});
$('pick-config').addEventListener('click', async () => {
  const config = await run('pick_config');
  if (config && chosen) choose({ ...chosen, config });
});
$('drop-config').addEventListener('click', () => chosen && choose({ ...chosen, config: null }));
$('close-chosen').addEventListener('click', () => choose(null));
$('go').addEventListener('click', () => chosen && openProject(chosen));

// --- packs ------------------------------------------------------------------------------------

// What shows as nothing, as a plain space or in another order is spelled out, as "lay kit show" does it:
// otherwise code could read differently from what runs, on the screen where somebody decides to allow it.
const UNSEEN = /(?![\t\n ])[\p{Cc}\p{Cf}\p{Cs}\p{Zs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/gu;
function spelled(c) {
  const code = c.codePointAt(0);
  const hex = code > 0xffff ? `\\u{${code.toString(16)}}` : `\\u${code.toString(16).padStart(4, '0')}`;
  return c === '\r' || c === '\u2028' || c === '\u2029' ? `${hex}\n` : hex;
}
const printable = (text) => String(text).replace(/\r\n/g, '\n').replace(UNSEEN, spelled);

async function showPacks() {
  const [packs, recent] = await Promise.all([run('packs'), invoke('recent').catch(() => [])]);
  $('export-project').replaceChildren(...recent.map((p) => el('option', { value: p.folder, textContent: p.folder })));
  $('export').disabled = !recent.length;
  if (!packs) return;
  const kits = packs.kits ?? [];
  $('builtin').textContent = (packs.builtin ?? []).join(', ');
  $('no-kits').hidden = kits.length > 0;
  $('kits').replaceChildren(...kits.map(kitRow));
  if (packs.problems?.length) fail(packs.problems.join('\n'));
  const library = await run('kit_library');
  if (library) $('library').replaceChildren(...(library.kits ?? []).map(libraryRow));
}

function libraryRow(kit) {
  const title = el('span', {}, el('strong', { textContent: kit.name }), printable(` ${kit.version ?? ''} ${kit.description ?? ''}`));
  const head = el('div', { className: 'kit-head' }, title);
  if (kit.state === 'added') head.append(el('span', { className: 'muted', textContent: 'Added' }));
  else {
    const add = el('button', { textContent: kit.state === 'differs' ? 'Update…' : 'Add' });
    add.addEventListener('click', async () => {
      if (await run('kit_add', { kit: kit.name })) await showPacks();
    });
    head.append(add);
  }
  return el('li', { className: 'kit' }, head);
}

function packRow(kit, pack) {
  const row = el('div', { className: 'pack' }, el('code', { textContent: pack.name }));
  if (pack.type !== 'code') {
    const on = pack.active !== false;
    row.append(el('span', { className: on ? 'state' : 'state off', textContent: on ? 'rules only, on' : 'rules only, not loaded' }));
    return row;
  }
  const state = !pack.trusted ? 'code switched off' : pack.active === false ? 'code allowed, not loaded' : 'code allowed';
  row.append(el('span', { className: state === 'code allowed' ? 'state' : 'state off', textContent: state }));
  // The code can be read here before it is allowed.
  const look = el('button', { className: 'quiet', textContent: 'Show code' });
  look.addEventListener('click', async () => {
    if (row.nextElementSibling?.matches('pre')) return row.nextElementSibling.remove();
    const shown = await run('kit_show', { kit: kit.name });
    const source = (shown?.kit?.packs ?? shown?.packs ?? []).find((p) => p.name === pack.name)?.source;
    if (source) row.after(el('pre', { textContent: printable(source) }));
  });
  row.append(look);
  const button = el('button', { textContent: pack.trusted ? 'Switch off' : 'Allow code…' });
  button.addEventListener('click', async () => {
    // Allowing asks again in a native dialog that shows the code's fingerprint.
    if (pack.trusted) await run('kit_untrust', { kit: kit.name, pack: pack.name });
    else await run('kit_trust', { kit: kit.name, pack: pack.name, sha256: pack.sha256 });
    await showPacks();
  });
  row.append(button);
  return row;
}

function kitRow(kit) {
  const remove = el('button', { className: 'quiet', textContent: 'Remove' });
  remove.addEventListener('click', async () => {
    await run('kit_remove', { kit: kit.name });
    await showPacks();
  });
  const title = el('span', {}, el('strong', { textContent: kit.name }), printable(` ${kit.version ?? ''} ${kit.description ?? ''}`));
  return el('li', { className: 'kit' }, el('div', { className: 'kit-head' }, title, remove), ...(kit.packs ?? []).map((pack) => packRow(kit, pack)));
}

function block(summary, text, openIt) {
  return el('details', { open: openIt }, el('summary', { textContent: summary }), el('pre', { textContent: printable(text) }));
}

$('kit-pick').addEventListener('click', async () => {
  $('preview').hidden = true; // picking again forgets the kit that was shown
  const preview = await run('kit_preview');
  if (!preview) return;
  const { kit } = preview;
  $('preview').hidden = false;
  $('preview-name').textContent = printable(`${kit.name} ${kit.version ?? ''}`);
  $('preview-about').textContent = [kit.description && printable(kit.description), preview.replaces ? 'This replaces the kit you already have with the same name.' : ''].filter(Boolean).join(' ');
  const blocks = kit.packs.map((pack) => {
    const code = pack.type === 'code';
    const label = code ? `${pack.name}: JavaScript code. It stays off until you allow it.` : `${pack.name}: rules only`;
    return block(label, pack.source ?? JSON.stringify(pack.definition, null, 2), code);
  });
  const settings = kit.settings && Object.keys(kit.settings).length ? [block('Settings it changes', JSON.stringify(kit.settings, null, 2), true)] : [];
  $('preview-packs').replaceChildren(...blocks, ...settings);
});

$('preview-close').addEventListener('click', () => ($('preview').hidden = true));
$('kit-import').addEventListener('click', async () => {
  // Replacing a kit is asked about again in a native dialog; null means the answer was no.
  if (!(await run('kit_import'))) return;
  $('preview').hidden = true;
  await showPacks();
});

$('export').addEventListener('click', async () => {
  $('exported').hidden = true;
  const file = await run('kit_export', {
    folder: $('export-project').value,
    name: $('export-name').value.trim(),
    settings: $('export-settings').checked,
  });
  if (!file) return;
  $('exported').textContent = `Saved ${file}`;
  $('exported').hidden = false;
});

// --- connect AI -------------------------------------------------------------------------------

async function showAi() {
  const setup = await run('ai_setup');
  if (!setup) return;
  $('ai-command').textContent = setup.command;
  $('ai-json').textContent = setup.json;
}

for (const button of document.querySelectorAll('[data-copy]')) {
  button.addEventListener('click', async () => {
    const target = $(button.dataset.copy);
    try {
      await navigator.clipboard.writeText(target.textContent);
      button.textContent = 'Copied';
      setTimeout(() => (button.textContent = 'Copy'), 1500);
    } catch {
      getSelection().selectAllChildren(target); // no clipboard access: leave it selected to copy by hand
    }
  });
}

$('save-skill').addEventListener('click', async () => {
  const file = await run('save_skill');
  if (!file) return;
  $('skill-saved').textContent = `Saved ${file}`;
  $('skill-saved').hidden = false;
});

// --- scanning ---------------------------------------------------------------------------------

const STAGE_LINES = [/discovering programs/, /building \d+ program|programs built|typecheck/, /extracted facts|analysis done/, /scanned in|serving |system: /];

function stageOf(log) {
  let stage = 0;
  for (const line of log) STAGE_LINES.forEach((pattern, index) => pattern.test(line) && (stage = Math.max(stage, index)));
  return stage;
}

// While "opening", lay is ready and the window waits for its page. The window stays here until the page answers:
// sent there earlier it keeps showing this screen as if nothing happened, and the browser's own error page
// takes its place if the project is opened again meanwhile.
const HINTS = {
  scanning: 'A large folder can take many minutes. A settings file that limits what is scanned is much faster.',
  opening: 'lay is ready and is getting its page ready. A large project can take a minute or more.',
};
const TITLES = { scanning: 'Scanning', opening: 'Opening the map' };

async function refresh() {
  const status = await invoke('status');
  const was = scanning;
  const opening = status.state === 'opening';
  scanning = status.state === 'scanning' || opening;
  $('scanning').hidden = !scanning;
  document.querySelector('nav').inert = scanning;
  if (scanning) {
    const phase = opening ? 'opening' : 'scanning';
    $('scanning-title').textContent = TITLES[phase];
    if ($('scanning-status').textContent !== TITLES[phase]) $('scanning-status').textContent = TITLES[phase];
    $('scanning-hint').textContent = HINTS[phase];
    $('scanning-folder').textContent = status.project?.folder ?? '';
    $('elapsed').textContent = `${status.seconds} s`;
    $('log').textContent = status.log.slice(-12).join('\n');
    const now = opening ? STAGE_LINES.length : stageOf(status.log);
    [...$('stages').children].forEach((item, index) => {
      item.className = index < now ? 'done' : index === now ? 'now' : '';
    });
  }
  if (scanning !== was) {
    show(view);
    if (!scanning) showProjects();
  }
  // Shown once: a kit's or a command's own message must not be replaced by an old one every 700 ms.
  if (status.error !== lastStatusError && status.error) fail(status.error);
  lastStatusError = status.error;
}

$('cancel').addEventListener('click', async () => {
  await run('cancel');
  await refresh();
});

// A folder dropped anywhere on the window is offered for scanning. Rust checks it is a folder.
const { listen } = window.__TAURI__.event;
listen('tauri://drag-enter', () => document.body.classList.add('dragging'));
listen('tauri://drag-leave', () => document.body.classList.remove('dragging'));
listen('tauri://drag-drop', () => document.body.classList.remove('dragging'));
listen('lay://dropped-folder', (event) => openFolder(event.payload));

showProjects();
refresh();
setInterval(refresh, 700);
