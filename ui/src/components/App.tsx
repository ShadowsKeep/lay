import { Frame } from '../frame/Frame';
import { ContextMenu } from '../frame/Menu';
import { SearchPalette } from './SearchPalette';
import { SettingsBox } from './SettingsPage';

export function App() {
  return (
    <>
      <Frame />
      <SettingsBox />
      <SearchPalette />
      <ContextMenu />
    </>
  );
}
