export const db = process.env.DATABASE_URL;
export const key = process.env['API_KEY'];
export const missing = process.env.MISSING_ONE;
export const missingAgain = process.env.MISSING_ONE;
export const { REDIS_URL, NODE_ENV } = process.env;

const env = process.env;
export const flag = env.EDGE_FLAG;
export const production = env.PROD_ONLY;
export const telemetry = process.env.TELEMETRY_URL;
export const build = process.env.BUILD_ID;
export const queue = process.env.QUEUE_NAME;
export const expo = process.env.EXPO_PUBLIC_API;
export const optional = process.env.OPTIONAL_LIMIT;
export const sibling = process.env.SIBLING_VAR;
export const settings = process.env.SETTINGS_ONE;

const required = (name: string) => {
  const value = process.env[name];
  if (!value) throw new Error(name);
  return value;
};
export const shipping = required('SHIPPING_TOKEN');

export function setup() {
  process.env.WRITTEN_ONLY = '1';
  delete process.env.DELETED_ONLY;
}

export const mode = import.meta.env.MODE;
export const base = import.meta.env.BASE_URL;
export const title = import.meta.env.PUBLIC_SITE_TITLE;
export const port = process.env.PORT ?? 3000;
export const server = process.env.BASE_URL;
export const looped = ['LOOPED_ONE'].map((name) => process.env[name]);
export function insecure() {
  process.env.SET_WHEN_MISSING ??= '0';
}
export const proxy = process.env.HTTPS_PROXY;
