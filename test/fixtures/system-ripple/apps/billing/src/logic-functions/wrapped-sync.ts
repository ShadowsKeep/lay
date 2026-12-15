import { defineLogicFunction } from 'twenty-sdk/define';

import { fileNote } from 'src/utils/file-note';
import { pause, traced } from 'src/utils/traced';

const handler = async () => {
  await traced('inline', async () => {
    await pause(10);
  });
  await traced('named', fileNote);
};

export default defineLogicFunction({
  name: 'wrapped-sync',
  handler,
});
