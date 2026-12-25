/** Small parts that the side bar and both pages of Security share. */
import type { ComponentChildren } from 'preact';
import { Icon } from '../frame/icons';
import type { SecurityData } from './data';
import { sentence } from './view';

/** The word of a rating, with its colour beside it. */
export const Rating = ({ word, tone }: { word: string; tone?: 'error' | 'warn' }) => <span class={`rate${tone ? ` ${tone}` : ''}`}>{word}</span>;

export const Badge = ({ text }: { text?: string }) => (text ? <span class="badge">{text}</span> : null);

const Message = ({ tone, children }: { tone: 'error' | 'warn'; children: ComponentChildren }) => (
  <p class={`sec-message tone-${tone}`} role={tone === 'error' ? 'alert' : undefined}>
    <Icon name={tone} />
    <span>{children}</span>
  </p>
);

/** What stands in the way, above everything else on both pages. `row`: the package this page is about. */
export function Messages({ data: { answer, error, refused }, row }: { data: SecurityData; row?: string }) {
  return (
    <>
      {error ? <Message tone="error">What is shown may be old: {error}</Message> : null}
      {refused && refused.row === row ? <Message tone="error">{sentence(refused.why)}</Message> : null}
      {answer?.problem ? <Message tone="error">{sentence(answer.problem)}</Message> : null}
      {answer?.whyNot ? <Message tone="warn">{sentence(answer.whyNot)}</Message> : null}
    </>
  );
}
