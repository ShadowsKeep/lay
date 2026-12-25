/** The menu of a right click on a part, on the map and in the tree. */
import type { SystemNode } from '../../../src/system/types';
import { copy } from '../copy';
import { openInEditor } from '../editor';
import type { MenuItem } from '../frame/Menu';
import { showPanel } from '../state';

export interface PartMenu {
  /** What a double click does. */
  open?: { text: string; on: () => void };
  /** In the tree: takes the map there. On the map it is picked already. */
  onMap?: () => void;
  openCode?: (entityId: string) => void;
}

export function partMenu(root: string, node: SystemNode, does: PartMenu): MenuItem[] {
  const { file, line, entity, name, id } = node;
  const items: MenuItem[] = [];
  if (does.open) items.push(does.open);
  if (does.onMap) items.push({ text: 'Show on the Map', on: does.onMap });
  items.push(
    {
      text: 'Show Details',
      on: () => {
        does.onMap?.();
        showPanel('details');
      },
    },
    '-',
  );
  if (entity && does.openCode) items.push({ text: 'Show on the Code Map', on: () => does.openCode!(entity) });
  if (file) items.push({ text: 'Open in Editor', on: () => openInEditor(root, { file, line }) });
  items.push('-', { text: 'Copy Name', on: () => void copy(name || id) });
  if (file) items.push({ text: 'Copy Relative Path', on: () => void copy(file) });
  return items;
}
