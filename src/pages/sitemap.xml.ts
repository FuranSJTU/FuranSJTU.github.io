/**
 * sitemap.xml（M5 / T5.3）
 * 静态生成：首页、关于、分类和博客文章。
 * lastmod 用该页所含照片的最新 takenAt（无照片则用构建日期）。
 * 照片本身是图片资源，不进 sitemap（T5.4 可选 ImageGallery 结构化数据另行处理）。
 */
import { withBase } from '@/data/urls';
import photosData from '@/data/photos.json';
import { blogHref, getPublishedPosts } from '@/data/blog';

interface Params {
  site: URL;
}

// 链接已经带有部署子路径，使用站点域名生成绝对地址。
const joinUrl = (base: URL, p: string) => new URL(p, base).href;

export async function GET({ site }: Params) {
  const buildDate = new Date().toISOString().slice(0, 10);

  const latestByCategory = new Map<string, string>();
  for (const p of photosData.photos) {
    const cur = latestByCategory.get(p.category);
    if (!cur || p.takenAt > cur) latestByCategory.set(p.category, p.takenAt);
  }

  const urls: Array<{ loc: string; lastmod: string }> = [
    { loc: joinUrl(site, withBase('/')), lastmod: buildDate },
    { loc: joinUrl(site, withBase('/timeline/')), lastmod: buildDate },
    { loc: joinUrl(site, withBase('/about/')), lastmod: buildDate },
  ];
  for (const c of photosData.categories) {
    urls.push({ loc: joinUrl(site, withBase(`/category/${c.slug}/timeline/`)), lastmod: buildDate });
    urls.push({
      loc: joinUrl(site, withBase(`/category/${c.slug}/`)),
      lastmod: latestByCategory.get(c.slug) ?? buildDate,
    });
  }

  const posts = await getPublishedPosts();
  urls.push({ loc: joinUrl(site, withBase('/blog/')), lastmod: posts[0]?.data.published ?? buildDate });
  for (const post of posts) {
    urls.push({ loc: joinUrl(site, blogHref(post.id)), lastmod: post.data.published });
  }
  const tags = new Map<string, string>();
  const years = new Map<string, string>();
  for (const post of posts) {
    for (const tag of post.data.tags ?? []) tags.set(tag, post.data.published > (tags.get(tag) ?? '') ? post.data.published : (tags.get(tag) ?? ''));
    const year = post.data.published.slice(0, 4);
    years.set(year, post.data.published > (years.get(year) ?? '') ? post.data.published : (years.get(year) ?? ''));
  }
  for (const [tag, lastmod] of tags) urls.push({ loc: joinUrl(site, withBase(`/blog/tag/${encodeURIComponent(tag)}/`)), lastmod });
  for (const [year, lastmod] of years) urls.push({ loc: joinUrl(site, withBase(`/blog/${year}/`)), lastmod });

  const xml =
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n` +
    urls
      .map(
        (u) =>
          `  <url>\n    <loc>${u.loc}</loc>\n    <lastmod>${u.lastmod}</lastmod>\n  </url>`,
      )
      .join('\n') +
    `\n</urlset>\n`;

  return new Response(xml, {
    headers: { 'content-type': 'application/xml; charset=utf-8' },
  });
}
