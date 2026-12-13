import { render } from 'preact';
import './styles.css';
import { App } from './components/App';
import { loadMeta, startLive } from './live';
import { applyTheme, startHashSync, store } from './state';

applyTheme(store.state.theme);
startHashSync();
void loadMeta();
startLive();

const mount = document.getElementById('app');
if (mount) render(<App />, mount);
