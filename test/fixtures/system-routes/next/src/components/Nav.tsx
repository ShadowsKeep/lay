import Link from 'next/link';
import { redirect } from './redirect';

const ROUTES = { about: '/about' } as const;

export function Nav({ items }: { items: { href: string }[] }) {
  redirect('/not-next');
  return (
    <nav>
      <Link href={ROUTES.about}>About</Link>
      <Link href="/api/nothing">Broken</Link>
      {items.map((item) => (
        <Link key={item.href} href={item.href} />
      ))}
    </nav>
  );
}
