/** A stand-in for a platform SDK: the test's fake pack understands these calls. */
export const db = {} as any;
export const defineFunction = (name: string, run: (input: any) => unknown) => ({ name, run });
export const defineRoute = (_method: string, _path: string, _handler: unknown, _options: { from: string }) => {};
export const HOST = 'api.example.com';
