// 博客文章：列表 / 保存 / 删除 / 引用扫描
import { promises as fs } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { blogDir, buildFrontmatter, now, parseFrontmatter, required, trash } from './lib.mjs';

const FILE_RE = /^[A-Za-z0-9][A-Za-z0-9-_]*$/;

export async function listPosts(data) {
  await fs.mkdir(blogDir, { recursive: true });
  const photos = new Map(data.photos.map((p) => [p.id, p]));
  const posts = [];
  for (const file of (await fs.readdir(blogDir)).filter((f) => f.endsWith('.md')).sort()) {
    const raw = await fs.readFile(path.join(blogDir, file), 'utf8');
    const { meta, body } = parseFrontmatter(raw);
    const id = file.slice(0, -3);
    const refs = [...body.matchAll(/\[\[photo:([^\]]+)\]\]/g)].map((m) => m[1]);
    posts.push({
      id,
      title: String(meta.title ?? id),
      description: String(meta.description ?? ''),
      published: String(meta.published ?? ''),
      coverPhoto: meta.coverPhoto ? String(meta.coverPhoto) : '',
      draft: meta.draft === 'true',
      tags: Array.isArray(meta.tags) ? meta.tags : [],
      photoIds: [...new Set([...(meta.coverPhoto ? [String(meta.coverPhoto)] : []), ...refs])].filter((id) => photos.has(id)),
    });
  }
  return posts.sort((a, b) => b.published.localeCompare(a.published) || a.id.localeCompare(b.id));
}

export async function readPost(id) {
  if (!FILE_RE.test(id)) throw new Error('文章标识无效。');
  const file = path.join(blogDir, `${id}.md`);
  const raw = await fs.readFile(file, 'utf8').catch(() => { throw new Error('文章不存在。'); });
  const { meta, body } = parseFrontmatter(raw);
  return { id, meta, body, raw };
}

export async function savePost(request) {
  let id = String(request.id ?? '').trim();
  if (!id) id = `post-${Date.now().toString(36)}`;
  if (!FILE_RE.test(id)) throw new Error('文章标识只能用字母、数字、连字符。');
  const title = required(request.title, '标题');
  const description = required(request.description, '摘要');
  const published = String(request.published ?? '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(published)) throw new Error('发布日期格式应为 YYYY-MM-DD。');
  const tags = (Array.isArray(request.tags) ? request.tags : String(request.tags ?? '').split(/[,，]/))
    .map((t) => String(t).trim()).filter(Boolean).slice(0, 12);
  const meta = {
    title, description, published,
    ...(request.coverPhoto ? { coverPhoto: String(request.coverPhoto) } : {}),
    draft: request.draft ? 'true' : 'false',
    ...(tags.length ? { tags } : {}),
  };
  const file = path.join(blogDir, `${id}.md`);
  const content = buildFrontmatter(meta) + String(request.body ?? '').replace(/^\n+/, '');
  await fs.mkdir(blogDir, { recursive: true });
  await fs.writeFile(file, content);
  return { id };
}

export async function deletePost(id) {
  const post = await readPost(id);
  const dir = path.join(trash, randomUUID());
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, 'post.md'), post.raw);
  await fs.writeFile(path.join(dir, 'post.json'), JSON.stringify({ id, title: post.meta.title, removedAt: now() }, null, 2));
  await fs.rm(path.join(blogDir, `${id}.md`));
  return { id };
}

/** 文章 → 照片引用映射，供编辑器展示“被引用”标记 */
export async function photoReferences() {
  await fs.mkdir(blogDir, { recursive: true });
  const map = new Map();
  for (const file of (await fs.readdir(blogDir)).filter((f) => f.endsWith('.md'))) {
    const raw = await fs.readFile(path.join(blogDir, file), 'utf8');
    const { meta, body } = parseFrontmatter(raw);
    const id = file.slice(0, -3);
    const title = String(meta.title ?? id);
    for (const ref of [meta.coverPhoto, ...[...body.matchAll(/\[\[photo:([^\]]+)\]\]/g)].map((m) => m[1])]) {
      if (!ref) continue;
      if (!map.has(ref)) map.set(ref, []);
      map.get(ref).push({ id, title });
    }
  }
  return map;
}
