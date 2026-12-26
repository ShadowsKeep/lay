/** Find on the map, as in VS Code's editor: "2 of 7", with Enter to the next one. */
import { useLayoutEffect, useRef } from 'preact/hooks';
import { IconButton } from '../frame/TitleRow';

export interface FindBoxProps {
  /** Goes up each time Find is asked for: the field then takes the focus again. */
  asked: number;
  text: string;
  /** Which of them is shown; -1 before the first. */
  at: number;
  count: number;
  onText: (text: string) => void;
  onNext: (by: 1 | -1) => void;
  onClose: () => void;
}

export function FindBox({ asked, text, at, count, onText, onNext, onClose }: FindBoxProps) {
  const field = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    field.current?.focus();
    field.current?.select();
  }, [asked]);
  const none = !!text.trim() && !count;
  return (
    <div class="find-box" role="search" aria-label="Find on the map">
      <input
        ref={field}
        type="text"
        value={text}
        placeholder="Find"
        aria-label="Find on the map"
        spellcheck={false}
        autocomplete="off"
        onInput={(e) => onText(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') onNext(e.shiftKey ? -1 : 1);
          else if (e.key === 'Escape') onClose();
          else return;
          e.preventDefault();
          e.stopPropagation();
        }}
      />
      <span class={`find-count${none ? ' none' : ''}`} role="status">
        {none || !text.trim() ? 'No results' : `${at < 0 ? '?' : at + 1} of ${count}`}
      </span>
      <IconButton name="arrowUp" label="Previous Match" hint="Shift+Enter" off={!count} on={() => onNext(-1)} />
      <IconButton name="arrowDown" label="Next Match" hint="Enter" off={!count} on={() => onNext(1)} />
      <IconButton name="close" label="Close" hint="Escape" on={onClose} />
    </div>
  );
}
