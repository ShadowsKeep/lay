import type { OpenRequest } from '../../src/model/api';
import { api } from './api';
import { host } from './state';
import { editorHref } from './system/api';

/** A click on an "open in editor" link. Elsewhere the link itself opens the editor. */
export function editorClick(e: Pick<Event, 'stopPropagation' | 'preventDefault'>, at: OpenRequest, inEditor = host.inEditor): void {
  e.stopPropagation();
  if (!inEditor) return;
  e.preventDefault();
  void api.open(at).catch(() => {});
}

/** The same from a menu, where there is no link. */
export function openInEditor(root: string, at: OpenRequest): void {
  if (host.inEditor) return void api.open(at).catch(() => {});
  const href = editorHref(root, at.file, at.line, at.col);
  if (href) location.href = href;
}
