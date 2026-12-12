import { withBase } from '@/data/urls';
import { getCollection } from 'astro:content';
import photosData from '@/data/photos.json';
import type { PhotoEntry } from '@/data/types';

const dateFormatter = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'long', timeZone: 'UTC' });
type Posts = Awaited<ReturnType<typeof getPublishedPosts>>;

export async function getPublishedPosts() {
  const posts = await getCollection('blog', ({ data }) => !data.draft);
  return posts.sort((a, b) => b.data.published.localeCompare(a.data.published) || a.id.localeCompare(b.id));
}

export const blogDate = (date: string) => dateFormatter.format(new Date(`${date}T00:00:00Z`));
export const blogHref = (id: string) => withBase(`/blog/${encodeURIComponent(id)}/`);
export const tagHref = (tag: string) => withBase(`/blog/tag/${encodeURIComponent(tag)}/`);

export function blogCover(id?: string): PhotoEntry | undefined {
  return photosData.photos.find((photo) => photo.id === id) as PhotoEntry | undefined;
}

/** 正文里引用的照片 id（封面 + [[photo:]]） */
export function postPhotoIds(post: { data: { coverPhoto?: string }; body?: string }): string[] {
  const ids = new Set<string>();
  if (post.data.coverPhoto) ids.add(post.data.coverPhoto);
  for (const m of (post.body ?? '').matchAll(/\[\[photo:([^\]]+)\]\]/g)) ids.add(m[1]);
  return [...ids].filter((id) => photosData.photos.some((p) => p.id === id));
}

/** 照片 → 引用它的已发布文章（反向关联） */
export function postsForPhoto(photoId: string, posts: Posts) {
  return posts.filter((post) => postPhotoIds(post).includes(photoId));
}

/** 相关文章：共享标签优先，其次发布日期相近 */
export function relatedPosts(current: { id: string; data: { tags?: string[]; published: string } }, posts: Posts, limit = 3) {
  const tags = new Set(current.data.tags ?? []);
  return posts
    .filter((post) => post.id !== current.id)
    .map((post) => ({
      post,
      score: (post.data.tags ?? []).filter((t) => tags.has(t)).length * 10 - Math.abs(Date.parse(post.data.published) - Date.parse(current.data.published)) / 86400000,
    }))
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map(({ post }) => post);
}

/** 按年份归档 */
export function archiveYears(posts: Posts) {
  const map = new Map<string, typeof posts>();
  for (const post of posts) {
    const year = post.data.published.slice(0, 4);
    if (!map.has(year)) map.set(year, []);
    map.get(year)!.push(post);
  }
  return [...map.entries()].sort((a, b) => b[0].localeCompare(a[0]));
}

/** 从正文标题生成目录 */
export function tableOfContents(body?: string) {
  return [...(body ?? '').matchAll(/^## (.+)$/gm)].map((m) => ({ text: m[1].trim(), id: m[1].trim().toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '') }));
}
