// Puts the licences of what Vite bundled into the UI beside the bundle, so the npm package carries them.
import { fileURLToPath } from 'node:url';
import { writeUiNotices } from '../desktop/scripts/notices.mjs';

writeUiNotices(fileURLToPath(new URL('..', import.meta.url)));
