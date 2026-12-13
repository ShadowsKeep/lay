import { defineConfig } from 'astro/config';
import sitemap from '@astrojs/sitemap';
import starlight from '@astrojs/starlight';
import { fileURLToPath } from 'url';
import locals from './src/config/locals.json' with { type: 'json' };
import sidebar from './src/config/sidebar.json' with { type: 'json' };

export const locales = locals;

export default defineConfig({
  redirects: { '/old': '/about' },
  integrations: [
    starlight({
      title: 'Fixture',
      locales,
      sidebar: sidebar.sidebar || [],
      components: {
        Header: './src/components/Header.astro',
      },
    }),
    sitemap(),
  ],
  vite: { resolve: { alias: { '~': fileURLToPath(new URL('./src', import.meta.url)) } } },
});
