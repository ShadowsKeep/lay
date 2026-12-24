/** The first page of lay's own window, bundled with the app (desktop/). It asks the app, and never a server. */
import { render } from 'preact';
import 'virtual:lay-theme.css';
import '../styles.css';
import { applyTheme, followComputer, store, withoutFolder } from '../state';
import { begin, look } from './data';
import { StartApp } from './StartApp';

const LOOK_MS = 700;

withoutFolder();
applyTheme(store.state.theme);
followComputer();
void begin().then(() => {
  const mount = document.getElementById('app');
  if (mount) render(<StartApp />, mount);
  setInterval(() => void look(), LOOK_MS);
});
