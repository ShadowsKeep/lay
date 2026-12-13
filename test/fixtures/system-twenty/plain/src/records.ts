declare function createTwentyRecord(objectPlural: string, data: unknown): Promise<void>;

export const save = () => createTwentyRecord('people', {});
