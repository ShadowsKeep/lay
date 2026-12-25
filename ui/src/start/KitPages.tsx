/** The pages about kits: one that is installed or comes with lay, the import of a file, and saving one. Texts of a kit are only ever drawn as text. */
import type { ComponentChildren } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { folderName } from '../desktop';
import { Icon } from '../frame/icons';
import { closePage, keepPage, openPage, useStore } from '../state';
import { addKit, allowCode, codeOf, importKit, pickKit, readKits, readProjects, removeKit, saveKit, switchOff, useStart } from './data';
import { kitRows, packState, printable, type Kit, type KitPack } from './model';

function Head({ name, version, about, children }: { name: string; version?: string; about?: string; children?: ComponentChildren }) {
  return (
    <header class="kit-head">
      <Icon name="packs" size={20} />
      <div>
        <h1>
          {printable(name)}
          {version ? <span class="dim"> {printable(version)}</span> : null}
        </h1>
        {about ? <p>{printable(about)}</p> : null}
        <div class="way-buttons">{children}</div>
      </div>
    </header>
  );
}

function Code({ text }: { text: string }) {
  return <pre class="kit-code">{printable(text)}</pre>;
}

function PackRow({ kit, pack }: { kit: string; pack: KitPack }) {
  const [code, setCode] = useState<string | undefined>(undefined);
  const state = packState(pack);
  return (
    <section class="kit-pack">
      <div class="kit-pack-h">
        <h3>{pack.name}</h3>
        <span class={state.on ? 'dim' : 'tone-warn'}>{state.text}</span>
        <span class="grow" />
        {pack.type === 'code' ? (
          <>
            <button class="second small" onClick={() => void (code === undefined ? codeOf(kit, pack.name).then(setCode) : setCode(undefined))}>
              {code === undefined ? 'Show Code' : 'Hide Code'}
            </button>
            {pack.trusted ? (
              <button class="second small" onClick={() => void switchOff(kit, pack.name)}>
                Switch Off
              </button>
            ) : (
              <button class="primary small" disabled={!pack.sha256} onClick={() => void allowCode(kit, pack.name, pack.sha256!)}>
                Allow Code...
              </button>
            )}
          </>
        ) : null}
      </div>
      {code === undefined ? null : <Code text={code} />}
    </section>
  );
}

/** `kit/…`, `library/…` or `built-in/…`. */
export function PackPage({ id }: { id: string }) {
  const { kits, library } = useStart();
  const [place, name] = [id.slice(0, id.indexOf('/')), id.slice(id.indexOf('/') + 1)];
  if (place === 'built-in')
    return (
      <div class="kit-page">
        <Head name={name} about="A pack that is part of lay. It is always on, and used in every folder it fits." />
      </div>
    );
  const mine = kits?.find((k) => k.name === name);
  const theirs = library.find((k) => k.name === name);
  const kit: Kit | undefined = place === 'kit' ? mine : theirs;
  if (!kit)
    return (
      <div class="kit-page">
        <Head name={name} about={kits ? 'This kit is not on this computer any more.' : 'Reading the packs…'} />
      </div>
    );
  const installed = place === 'kit' || theirs?.state !== 'not-added';
  return (
    <div class="kit-page">
      <Head name={kit.name} version={kit.version} about={kit.description}>
        {!installed || theirs?.state === 'differs' ? (
          <button class="primary" onClick={() => void addKit(name).then((done) => done && openPage({ kind: 'packs', id: `kit/${name}` }))}>
            {installed ? 'Update...' : 'Add'}
          </button>
        ) : null}
        {installed ? (
          <button class="second" onClick={() => void removeKit(name)}>
            Remove...
          </button>
        ) : (
          <span class="dim">Adding it does not run it: you allow its code after that.</span>
        )}
      </Head>
      <h2>Packs</h2>
      {place === 'kit'
        ? kit.packs.map((p) => <PackRow key={p.name} kit={kit.name} pack={p} />)
        : kit.packs.map((p) => (
            <section key={p.name} class="kit-pack">
              <div class="kit-pack-h">
                <h3>{p.name}</h3>
                <span class="dim">{p.type === 'code' ? 'Has code' : 'Rules only'}</span>
              </div>
            </section>
          ))}
      {kit.settings && Object.keys(kit.settings).length ? (
        <>
          <h2>Settings It Changes</h2>
          <Code text={JSON.stringify(kit.settings, null, 2)} />
        </>
      ) : null}
    </div>
  );
}

export function KitImport() {
  const [preview, setPreview] = useState<{ kit: Kit; replaces: boolean } | null>(null);
  const pick = async () => {
    // choosing again forgets the kit that was shown
    setPreview(null);
    setPreview((await pickKit()) ?? null);
  };
  // "Import a Kit..." asks for the file at once, also when this page is open already
  const asked = useStore((s) => s.kitAsked);
  useEffect(() => void pick(), [asked]);
  const take = async () => {
    const name = preview!.kit.name;
    if (!(await importKit())) return;
    openPage({ kind: 'packs', id: `kit/${name}` }, true);
    closePage('kitImport');
  };
  if (!preview)
    return (
      <div class="kit-page">
        <Head name="Import a Kit" about="A pack teaches lay a framework or a language. A kit is one file with packs, made to be shared. You see what is in it before anything is added.">
          <button class="primary" onClick={() => void pick()}>
            Choose a File...
          </button>
        </Head>
      </div>
    );
  const { kit, replaces } = preview;
  return (
    <div class="kit-page">
      <Head name={kit.name} version={kit.version} about={kit.description}>
        <button class="primary" onClick={() => void take()}>
          Import
        </button>
        <button class="second" onClick={() => void pick()}>
          Choose Another File...
        </button>
      </Head>
      {replaces ? <p class="tone-warn">This replaces the kit you already have with the same name.</p> : null}
      <h2>What Is in It</h2>
      {kitRows(kit).map((row) => (
        <details key={row.title} open={row.open}>
          <summary>{printable(row.title)}</summary>
          <Code text={row.text} />
        </details>
      ))}
    </div>
  );
}

export function KitExport() {
  const projects = useStart().projects.filter((p) => !p.missing);
  const [folder, setFolder] = useState('');
  const [name, setName] = useState('');
  const [settings, setSettings] = useState(false);
  const [saved, setSaved] = useState('');
  useEffect(() => {
    void readProjects();
    void readKits();
  }, []);
  const from = folder || projects[0]?.folder;
  const save = async () => {
    setSaved('');
    const file = await saveKit(from!, name.trim(), settings);
    if (file) setSaved(file);
  };
  return (
    <div class="kit-page">
      <Head name="Save a Kit" about="Makes one file of the packs in a folder's lay-packs, to share them." />
      {from ? (
        <form
          class="kit-form"
          // as a file that is edited: the next page does not take this tab over
          onInput={() => keepPage('kitExport')}
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <label>
            Folder
            <select value={from} onChange={(e) => setFolder(e.currentTarget.value)}>
              {projects.map((p) => (
                <option key={p.folder} value={p.folder}>
                  {folderName(p.folder)} ({p.folder})
                </option>
              ))}
            </select>
          </label>
          <label>
            Name of the kit
            <input type="text" value={name} placeholder="my-stack" autocomplete="off" spellcheck={false} onInput={(e) => setName(e.currentTarget.value)} />
          </label>
          <label class="kit-check">
            <span class="check">
              <input type="checkbox" checked={settings} onChange={(e) => setSettings(e.currentTarget.checked)} />
              <span class="tick">
                <Icon name="check" />
              </span>
            </span>
            With the settings of the folder
          </label>
          <div class="way-buttons">
            <button class="primary" type="submit" disabled={!name.trim()}>
              Save...
            </button>
          </div>
          <p role="status">{saved ? `Saved ${saved}` : ''}</p>
        </form>
      ) : (
        <p>Open a folder first: a kit is made of the packs in one.</p>
      )}
    </div>
  );
}
