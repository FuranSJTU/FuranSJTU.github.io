import { withBase } from '@/data/urls';
import type { APIRoute } from 'astro';
import photosData from '@/data/photos.json';
import { site as siteInfo } from '@/data/site';

const entities: Record<string, string> = {
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;',
};
const xml = (text: string) => text.replace(/[&<>"']/g, (character) => entities[character]);

export const GET: APIRoute = ({ site }) => {
  const home = new URL(withBase('/'), site).href;
  const self = new URL(withBase('/rss.xml'), home).href;
  const photos = [...photosData.photos].sort((a, b) => b.takenAt.localeCompare(a.takenAt));
  const items = photos.map((photo) => {
    const id = photo.id.split('/').map(encodeURIComponent).join('/');
    const link = xml(new URL(withBase(`/photo/${id}/`), home).href);
    // RSS readers may interpret item descriptions as HTML.
    const description = xml(xml(photo.description.trim() || photo.alt));
    return `    <item>
      <title>${xml(photo.title)}</title>
      <link>${link}</link>
      <guid isPermaLink="true">${link}</guid>
      <description>${description}</description>
      <pubDate>${new Date(`${photo.takenAt}T00:00:00Z`).toUTCString()}</pubDate>
    </item>`;
  });

  return new Response(`<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>${xml(siteInfo.name)}</title>
    <link>${xml(home)}</link>
    <description>${xml(siteInfo.description)}</description>
    <language>zh-CN</language>
    <atom:link href="${xml(self)}" rel="self" type="application/rss+xml" />
${items.join('\n')}
  </channel>
</rss>
`, { headers: { 'Content-Type': 'application/rss+xml; charset=utf-8' } });
};
