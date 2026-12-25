import { useEffect, useState } from 'preact/hooks';
import { Icon } from '../frame/icons';

/** The way for a page that may not use the clipboard. */
function copyBySelecting(text: string): boolean {
  const before = document.activeElement;
  const area = document.createElement('textarea');
  area.value = text;
  area.style.position = 'fixed';
  area.style.opacity = '0';
  document.body.append(area);
  area.select();
  try {
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    area.remove();
    if (before instanceof HTMLElement) before.focus({ preventScroll: true });
  }
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return copyBySelecting(text);
  }
}

export function CopyButton({ text }: { text: string }) {
  // a new object at each click, so that the time begins again
  const [said, setSaid] = useState({ text: '' });
  useEffect(() => {
    if (!said.text) return;
    const timer = setTimeout(() => setSaid({ text: '' }), 1500);
    return () => clearTimeout(timer);
  }, [said]);
  const copy = async () => setSaid({ text: (await copyText(text)) ? 'Copied' : 'Could not copy' });
  return (
    <button class="btn copy" onClick={() => void copy()} aria-live="polite">
      <Icon name="copy" />
      <span class="copy-said">{said.text || 'Copy'}</span>
    </button>
  );
}
