import { render } from 'preact';
import 'virtual:lay-theme.css';
import './styles.css';
import { App } from './components/App';
import { askPartsSoon, loadMeta, startLive } from './live';
import { applyTheme, followComputer, startHashSync, store } from './state';

applyTheme(store.state.theme);
followComputer();
startHashSync();
void loadMeta();
askPartsSoon();
startLive();

const mount = document.getElementById('app');
if (mount) render(<App />, mount);
