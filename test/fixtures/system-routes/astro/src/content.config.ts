import { defineCollection } from 'astro:content';
import { docsLoader } from '@astrojs/starlight/loaders';

const blog = defineCollection({});

export const collections = {
  docs: defineCollection({ loader: docsLoader() }),
  blog,
};
