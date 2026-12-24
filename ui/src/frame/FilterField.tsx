/** The field at the top of a side bar or a page that narrows a list. Escape empties it. */
import { IconButton } from './TitleRow';

export function FilterField({ label, hint = 'Type to filter', value, on }: { label: string; hint?: string; value: string; on: (text: string) => void }) {
  return (
    <>
      <input
        type="text"
        data-find
        value={value}
        placeholder={hint}
        aria-label={label}
        spellcheck={false}
        autocomplete="off"
        onInput={(e) => on(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.key !== 'Escape' || !value) return;
          on('');
          e.preventDefault();
          e.stopPropagation();
        }}
      />
      {value ? <IconButton name="close" label="Clear" on={() => on('')} /> : null}
    </>
  );
}
