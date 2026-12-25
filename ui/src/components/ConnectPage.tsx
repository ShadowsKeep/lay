import { connectWays } from '../connect';
import { desktop } from '../desktop';
import { useStore } from '../state';
import { CopyButton } from './CopyButton';

export function ConnectPage() {
  const own = useStore((s) => s.meta?.own);
  return (
    <div class="text-page">
      <h1>Connect AI</h1>
      <p>An assistant can ask lay how your apps and code connect, instead of guessing. lay never changes your code, and this page runs nothing: copy what you need.</p>
      {connectWays(desktop() ? own : undefined).map((way) => (
        <section key={way.title}>
          <h2>{way.title}</h2>
          <p>{way.about}</p>
          {way.copy.map((text) => (
            <div key={text} class="copy-box">
              <pre>{text}</pre>
              <CopyButton text={text} />
            </div>
          ))}
          {way.after ? <p class="dim">{way.after}</p> : null}
        </section>
      ))}
    </div>
  );
}
