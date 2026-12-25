/** What the Welcome page is made of, in the form VS Code gives it. With a project: ProjectWelcome.tsx; without one: src/start/Welcome.tsx. */
import type { ComponentChildren } from 'preact';
import { run } from '../commands';
import { setSetting, useStore } from '../state';
import { valueOf } from '../settings';
import { Icon, type IconName } from './icons';
import './welcome.css';

export type StartRow = readonly [icon: IconName, text: string, command: string];

export function StartList({ rows }: { rows: readonly StartRow[] }) {
  return (
    <ul>
      {rows.map(([icon, text, id]) => (
        <li key={id} class="wel-start">
          <button class="text-link" onClick={() => run(id)}>
            <Icon name={icon} />
            {text}
          </button>
        </li>
      ))}
    </ul>
  );
}

export function Card({ icon, title, about, on }: { icon: IconName; title: string; about: string; on: () => void }) {
  return (
    <button class="wel-card" onClick={on}>
      <Icon name={icon} size={20} />
      <span class="wel-card-text">
        <b>{title}</b>
        <span class="dim">{about}</span>
      </span>
    </button>
  );
}

/** `atStart`: the page can come up when lay's own window opens. */
export function WelcomeLook({ left, right, atStart }: { left: ComponentChildren; right: ComponentChildren; atStart: boolean }) {
  const comes = useStore((s) => valueOf(s.settings, 'workbench.startupEditor') === 'welcomePage');
  return (
    <div class="welcome">
      <div class="wel-body">
        <header>
          <h1>lay</h1>
          <p>See how your apps and code connect</p>
        </header>
        <div class="wel-column">{left}</div>
        <div class="wel-column">{right}</div>
      </div>
      {atStart ? (
        <label class="wel-again">
          <span class="check">
            <input type="checkbox" checked={comes} onChange={(e) => setSetting('workbench.startupEditor', e.currentTarget.checked ? undefined : 'none')} />
            <span class="tick">
              <Icon name="check" />
            </span>
          </span>
          Show welcome page on startup
        </label>
      ) : null}
    </div>
  );
}
