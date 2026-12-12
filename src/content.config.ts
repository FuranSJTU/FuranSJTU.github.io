import { defineCollection } from 'astro:content';
import { glob } from 'astro/loaders';
import { z } from 'astro/zod';

const blog = defineCollection({
  loader: glob({ pattern: '*.md', base: './src/content/blog' }),
  schema: z.object({
    title: z.string().trim().min(1),
    description: z.string().trim().min(1),
    published: z.iso.date(),
    coverPhoto: z.string().trim().min(1).optional(),
    draft: z.boolean().default(false),
    tags: z.array(z.string().trim().min(1)).default([]),
  }),
});

export const collections = { blog };
