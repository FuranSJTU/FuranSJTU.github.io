/**
 * robots.txt（M5 / T5.3）
 * 允许全部页面抓取，并指向 sitemap。
 * 不放 /photos/ 的 Disallow：照片页需被搜索引擎收录（分享友好）。
 */
import { withBase } from '@/data/urls';

interface Params {
  site: URL;
}

export async function GET({ site }: Params) {
  const body = `User-agent: *\nAllow: /\n\nSitemap: ${new URL(withBase('/sitemap.xml'), site).href}\n`;
  return new Response(body, {
    headers: { 'content-type': 'text/plain; charset=utf-8' },
  });
}
