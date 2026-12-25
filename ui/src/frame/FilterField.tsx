/** The field at the top of a side bar or a page that narrows a list. Escape empties it. */
import { useRef } from 'preact/hooks';
import { IconButton } from './TitleRow';

export const emptiedByEscape = (value: string, on: (text: string) => void) => (e: KeyboardEvent) => {
  if (e.key !== 'Escape' || !value) return;
  on('');
  e.preventDefault();
  e.stopPropagation();
};

export function FilterField({ label, hint = 'Type to filter', value, on }: { label: string; hint?: string; value: string; on: (text: string) => void }) {
  const field = useRef<HTMLInputElement>(null);
  return (
    <>
      <input
        ref={field}
        type="text"
        data-find
        value={value}
        placeholder={hint}
        aria-label={label}
        spellcheck={false}
        autocomplete="off"
        onInput={(e) => on(e.currentTarget.value)}
        onKeyDown={emptiedByEscape(value, on)}
      />
      {value ? <IconButton name="close" label="Clear" on={() => (on(''), field.current?.focus())} /> : null}
    </>
  );
}
