const legacy = [
  ['/rent', '/about'],
  ['/gone', '/no-such-page'],
];

export default async function redirects() {
  return [
    ...legacy.map(([source, destination]) => ({ source, destination, permanent: true })),
    { source: '/product/:path*', destination: '/shop', permanent: true },
  ];
}
