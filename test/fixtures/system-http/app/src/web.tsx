export async function load(id: string) {
  await fetch('/api/users');
  await fetch(`/api/users/${id}`);
  await fetch('/api/users', { method: 'DELETE' });
  await fetch('/api/missing?x=1');
  await fetch('/static/logo.png');
  await fetch(`/api/${id}`);
}
