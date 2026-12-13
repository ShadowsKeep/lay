const base = `${process.env.TWENTY_API_URL}/rest`;

export const twentyGet = async (path: string) => fetch(`${base}${path}`);
export const twentyPost = async (path: string, body: unknown) => fetch(`${base}${path}`, { method: 'POST', body: JSON.stringify(body) });

export const createTwentyRecord = async (objectPlural: string, data: unknown) => twentyPost(`/${objectPlural}`, data);
export const findFirstTwentyRecord = async (objectPlural: string, filter: string) => twentyGet(`/${objectPlural}?filter=${filter}`);
