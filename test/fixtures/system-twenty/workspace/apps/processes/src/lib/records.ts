import { createTwentyRecord, findFirstTwentyRecord, twentyPost } from './twentyRestClient';

export const findFirstByFilter = (objectPluralName: string, filter: string) => findFirstTwentyRecord(objectPluralName, filter);

export async function upsertRelatedRecord(objectPlural: string, key: string) {
  const found = await findFirstTwentyRecord(objectPlural, key);
  if (!found) await createTwentyRecord(objectPlural, { key });
}

export async function linkNote(noteId: string, personId: string, collection: string) {
  await findFirstByFilter('people', personId);
  await createTwentyRecord(collection, { noteId });
  await twentyPost('/batch/noteTargets', [{ noteId, personId }]);
}
