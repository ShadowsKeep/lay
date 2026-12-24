/** Where the open page is: the project, then the folders and the file, or the app and the part. */
import { useEffect } from 'preact/hooks';
import { api } from '../api';
import { PAGES } from '../pages';
import { activePage, goPlace, hasDetailsColumn, openPage, selectEntity, setSelAncestors, setSystemSelection, store, useStore } from '../state';
import { useSystem } from '../system/data';
import { placeTitle } from '../system/focus';
import { useScreen } from '../system/screen';
import { Icon } from './icons';
import { codePath, partPath } from './path';

/** The folders around what is picked in the code, for the path and the tree of files. */
function useAncestors(id: string | undefined): readonly string[] | undefined {
  const rev = useStore((s) => s.dataRev);
  const known = useStore((s) => s.selAncestors);
  useEffect(() => {
    if (!id) return;
    api.entity(id).then(
      (d) => store.state.selection?.type === 'entity' && store.state.selection.id === id && setSelAncestors(id, (d.ancestors ?? []).map((a) => a.id)),
      () => {},
    );
  }, [id, rev]);
  return known?.id === id ? known?.ancestors : undefined;
}

export function PathBar() {
  const root = useStore((s) => s.meta?.rootName);
  const folder = useStore((s) => s.meta?.root);
  const page = useStore(activePage);
  const place = page && PAGES[page.kind].place;
  const picked = useStore((s) => (s.selection?.type === 'entity' ? s.selection.id : undefined));
  const ofCode = useStore(hasDetailsColumn);
  const ancestors = useAncestors(ofCode ? picked : undefined);
  const { index } = useSystem(false);
  const facts = useScreen((s) => (s?.active ? s.facts : undefined));
  const trail = useScreen((s) => s?.trail);
  const act = useScreen((s) => s?.act);
  const onMap = useScreen((s) => (s?.active && s.picked?.type === 'node' ? s.picked.id : undefined));
  if (!page || !root) return <div class="path-bar" />;

  // on the map: the way through the overview, and what is picked; or, with every part shown, where the picked one is
  const last = onMap && index?.byId.get(onMap);
  const mapSteps = facts && trail ? [...trail.map((p, i) => ({ id: `${i}`, text: placeTitle(facts, p), on: () => act?.step(i) })), ...(last ? [{ id: last.id, text: last.name, on: () => {} }] : [])] : undefined;
  const steps = page.kind === 'system' && mapSteps
    ? mapSteps
    : ofCode
    ? (picked ? codePath(picked, ancestors) : []).map((s) => ({ ...s, on: () => selectEntity(s.id) }))
    : (page.id || onMap ? partPath((page.id ?? onMap)!, index) : []).map((s) => ({
        ...s,
        on: () => {
          openPage({ kind: 'system' });
          setSystemSelection(s.id);
        },
      }));
  return (
    <nav class="path-bar" aria-label="Where this is">
      <button class="path-step" title={folder} onClick={() => goPlace(place ?? 'system')}>
        {root}
      </button>
      {steps.length ? null : (
        <>
          <Icon name="right" />
          <span class="path-here">{PAGES[page.kind].title}</span>
        </>
      )}
      {steps.map((s, i) => (
        <span key={s.id} class="path-part">
          <Icon name="right" />
          {i === steps.length - 1 ? (
            <span class="path-here" aria-current="location" title={s.text}>
              {s.text}
            </span>
          ) : (
            <button class="path-step" title={s.text} onClick={s.on}>
              {s.text}
            </button>
          )}
        </span>
      ))}
    </nav>
  );
}
