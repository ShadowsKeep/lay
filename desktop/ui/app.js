// The start page. Project paths come from the disk, so they are only ever set as text, never as HTML.
const { invoke } = window.__TAURI__.core;
const $ = (id) => document.getElementById(id);

let chosen = null;

function fail(message) {
  $('error').textContent = message ?? '';
  $('error').hidden = !message;
}

function choose(project) {
  chosen = project;
  $('chosen').hidden = false;
  $('chosen-folder').textContent = project.folder;
  $('chosen-config').textContent = project.config ?? 'No settings file: lay uses the folder\'s lay.config.json if it has one, otherwise scans everything.';
  $('drop-config').hidden = !project.config;
}

async function open(project) {
  fail(null);
  try {
    await invoke('open', { project });
    await refresh();
  } catch (error) {
    fail(String(error));
  }
}

async function showRecent() {
  const list = await invoke('recent');
  $('recent-block').hidden = list.length === 0;
  $('recent').replaceChildren(
    ...list.map((project) => {
      const item = document.createElement('li');
      const button = document.createElement('button');
      const folder = document.createElement('span');
      folder.textContent = project.folder;
      button.append(folder);
      if (project.config) {
        const config = document.createElement('small');
        config.textContent = project.config;
        button.append(config);
      }
      button.addEventListener('click', () => open(project));
      item.append(button);
      return item;
    }),
  );
}

async function refresh() {
  const status = await invoke('status');
  const scanning = status.state === 'scanning';
  $('choose').hidden = scanning;
  $('scanning').hidden = !scanning;
  if (scanning) {
    $('scanning-folder').textContent = status.project?.folder ?? '';
    $('elapsed').textContent = `${status.seconds} s`;
    $('log').textContent = status.log.slice(-8).join('\n');
  }
  if (status.error) fail(status.error);
  return scanning;
}

$('pick-folder').addEventListener('click', async () => {
  fail(null);
  const folder = await invoke('pick_folder');
  if (!folder) return;
  const known = (await invoke('recent')).find((p) => p.folder.toLowerCase() === folder.toLowerCase());
  choose({ folder, config: known?.config ?? null });
});

$('pick-config').addEventListener('click', async () => {
  const config = await invoke('pick_config');
  if (config && chosen) choose({ ...chosen, config });
});

$('drop-config').addEventListener('click', () => chosen && choose({ ...chosen, config: null }));

$('go').addEventListener('click', () => chosen && open(chosen));

$('cancel').addEventListener('click', async () => {
  await invoke('cancel');
  await refresh();
});

showRecent();
refresh();
setInterval(refresh, 700);
