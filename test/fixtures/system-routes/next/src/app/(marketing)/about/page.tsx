import Link from 'next/link';

export default function About({ id, post }: { id: string; post: { slug: string } }) {
  return (
    <>
      <Link href={`/users/${id}`}>User</Link>
      <Link href={{ pathname: '/blog/[...slug]', query: post }}>Post</Link>
      <Link href="/blog/2026/hello?ref=about#top">Deep post</Link>
      <Link href="/shop">Shop</Link>
      <Link href="/shop/red/large">Red</Link>
      <Link href="/manual.pdf">Manual</Link>
      <Link href="/sitemap.xml">Sitemap</Link>
      <Link href="https://example.com">External</Link>
      <Link href="#section">Anchor</Link>
      <Link href="/rent">Rent</Link>
      <Link href="/gone">Gone</Link>
      <Link href="/old-login">Old login</Link>
      <Link href="/ingest/e">Ingest</Link>
      <Link href="/product/scope-1">Product</Link>
      <Link href="/pricing">Pricing</Link>
    </>
  );
}
