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
  const [setup, setSetup] = useState<{ command: string; json: string } | undefined>(undefined);
  const [saved, setSaved] = useState('');
  useEffect(() => void aiSetup().then(setSetup), []);
  return (
    <div class="text-page">
      <h1>Connect AI</h1>
      <p>An assistant can ask lay how your apps and code connect, instead of guessing. It reads your maps. It cannot change your code.</p>
      {setup ? (
        <>
          <section>
            <h2>Claude Code</h2>
            <p>Run this once in a terminal.</p>
            <Copy text={setup.command} />
          </section>
          <section>
            <h2>Other tools</h2>
            <p>Add this to the MCP servers of the tool.</p>
            <Copy text={setup.json} />
          </section>
        </>
      ) : null}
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
