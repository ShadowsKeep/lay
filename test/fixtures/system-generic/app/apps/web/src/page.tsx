import { Button, Chip as TwentyChip, type ButtonProps } from 'twenty-ui/input';
import * as Ui from 'twenty-ui';
import { Link } from './router';
import { Button as LocalButton } from './local';

declare function registerScreen(path: string): void;
declare const client: { people: { findMany(): unknown }; tasks: { findMany(): unknown } };
declare function createPersonRecord(): void;

export const settingsScreen = registerScreen('/settings');

export function Page(props: ButtonProps) {
  client.people.findMany();
  client.tasks.findMany();
  createPersonRecord();
  return (
    <div>
      <Button title="Go" />
      <TwentyChip label="x" />
      <Ui.Tag text="y" />
      <LocalButton />
      <Link to="/settings">Settings</Link>
      <Link to="/missing">Missing</Link>
      <Link to={props.href}>Dynamic</Link>
      <Button title="Again" />
    </div>
  );
}
