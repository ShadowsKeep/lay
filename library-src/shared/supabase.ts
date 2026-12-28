/** Names both the Supabase and the Hono pack use, so that what one finds hangs on what the other made. */

/** The variables that usually hold the address of a Supabase project. */
export const SUPABASE_URL_ENV = ['SUPABASE_URL', 'VITE_SUPABASE_URL', 'NEXT_PUBLIC_SUPABASE_URL', 'EXPO_PUBLIC_SUPABASE_URL', 'PUBLIC_SUPABASE_URL'];

/** The node of an edge function; `root` is the folder that holds "supabase/". */
export const edgeFunctionId = (root: string, name: string): string => `supabase:function:${root ? `${root}:` : ''}${name}`;

/** The edge function a file belongs to. */
export function edgeFunctionOf(rel: string): { root: string; name: string; dir: string } | undefined {
  const found = /^((?:.*\/)?)supabase\/functions\/([^/]+)\//.exec(rel);
  if (!found || found[2].startsWith('_')) return undefined;
  return { root: found[1].replace(/\/$/, ''), name: found[2], dir: `${found[1]}supabase/functions/${found[2]}` };
}
