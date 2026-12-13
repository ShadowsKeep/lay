import type { APIRoute } from 'astro';

export const POST: APIRoute = async ({ request, redirect }) => {
  const form = await request.formData();
  const next = form.get('next')?.toString() || '/';
  if (form.get('ok')) return redirect(next);
  return redirect(`/about?error=${encodeURIComponent(next)}`);
};
