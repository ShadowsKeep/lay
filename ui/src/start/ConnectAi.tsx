/** Connect AI in lay's own window: the lines name the lay that is inside the app, so they can be used as they are. */
import { useEffect, useState } from 'preact/hooks';
import { CopyButton } from '../components/CopyButton';
import { aiSetup, saveSkill } from './data';

function Copy({ text }: { text: string }) {
  return (
    <div class="copy-box">
      <pre>{text}</pre>
      <CopyButton text={text} />
    </div>
  );
}

export function ConnectAi() {
  /** Null while it is asked for, undefined when it could not be made. */
  const [setup, setSetup] = useState<{ command: string; json: string } | null | undefined>(null);
  const [saved, setSaved] = useState('');
  const ask = () => void aiSetup().then(setSetup);
  useEffect(ask, []);
  const lines = (text: 'command' | 'json') =>
    setup ? (
      <Copy text={setup[text]} />
    ) : setup === undefined ? (
      <p class="tone-warn" role="status">
        This could not be made.{' '}
        <button class="text-link" onClick={ask}>
          Try again
        </button>
      </p>
    ) : null;
  return (
    <div class="text-page">
      <h1>Connect AI</h1>
      <p>An assistant can ask lay how your apps and code connect, instead of guessing. It reads your maps. It cannot change your code.</p>
      <section>
        <h2>Claude Code</h2>
        <p>Run this once in a terminal.</p>
        {lines('command')}
      </section>
      <section>
        <h2>Other tools</h2>
        <p>Add this to the MCP servers of the tool.</p>
        {lines('json')}
      </section>
      <section>
        <h2>Skill</h2>
        <p>
          Tells Claude when to ask lay. Save it as <code>~/.claude/skills/lay/SKILL.md</code>.
        </p>
        <button class="second" onClick={() => void saveSkill().then((file) => file && setSaved(file))}>
          Save the Skill File...
        </button>
        <p role="status">{saved ? `Saved ${saved}` : ''}</p>
      </section>
    </div>
  );
}
