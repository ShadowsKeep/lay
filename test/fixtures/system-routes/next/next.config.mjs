import redirects from './redirects.mjs';

export default {
  basePath: '/site',
  redirects,
  async rewrites() {
    return [{ source: '/ingest/:path*', destination: 'https://us.example.com/:path*' }];
  },
};
