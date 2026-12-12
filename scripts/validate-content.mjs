#!/usr/bin/env node
/**
 * scripts/validate-content.mjs — 内容引用完整性校验
 *
 * 在照片数据校验之外，检查：
 *   1. 相册封面必须指向存在的照片，且封面照片必须属于该相册
 *   2. 分组 photoIds 必须指向存在的照片，且照片必须属于该相册
 *   3. 分组 photoIds 不得重复
 *   4. 博客 frontmatter 的 coverPhoto 必须存在
 *   5. 博客正文中的 [[photo:<id>]] / [[group:<slug>/<groupId>]] 引用必须存在
 *
 * 用法：node scripts/validate-content.mjs
 */

import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => JSON.parse(readFileSync(path.join(root, rel), 'utf8'));
const errors = [];
const err = (msg) => errors.push(msg);

const { categories = [], photos = [] } = read('src/data/photos.json');
const sections = read('src/data/album-sections.json');
const byId = new Map(photos.map((p) => [p.id, p]));
const slugSet = new Set(categories.map((c) => c.slug));

// 1. 相册封面
for (const c of categories) {
  if (!c.coverPhoto) continue;
  const photo = byId.get(c.coverPhoto);
  if (!photo) err(`相册「${c.label}」的封面照片不存在：${c.coverPhoto}`);
  else if (photo.category !== c.slug) err(`相册「${c.label}」的封面照片 ${c.coverPhoto} 不属于该相册`);
}

// 2–3. 分组引用
for (const [slug, groups] of Object.entries(sections)) {
  if (!slugSet.has(slug)) err(`分组数据引用了未声明的相册：${slug}`);
  for (const group of groups) {
    if (!group.id || !group.title) err(`相册 ${slug} 存在缺少 id/title 的分组：${JSON.stringify(group).slice(0, 80)}`);
    const seen = new Set();
    for (const id of group.photoIds ?? []) {
      const photo = byId.get(id);
      if (!photo) err(`分组「${group.title}」(${slug}/${group.id}) 引用了不存在的照片：${id}`);
      else if (photo.category !== slug) err(`分组「${group.title}」(${slug}/${group.id}) 引用的照片 ${id} 不属于该相册`);
      if (seen.has(id)) err(`分组「${group.title}」(${slug}/${group.id}) 重复引用照片：${id}`);
      else seen.add(id);
    }
  }
}

// 4–5. 博客引用
const blogDir = path.join(root, 'src/content/blog');
for (const file of readdirSync(blogDir).filter((f) => f.endsWith('.md'))) {
  const raw = readFileSync(path.join(blogDir, file), 'utf8');
  const fm = /^---\n([\s\S]*?)\n---/.exec(raw);
  if (!fm) continue;
  const cover = /^coverPhoto:\s*(.+)$/m.exec(fm[1])?.[1].trim().replace(/^["']|["']$/g, '');
  if (cover && !byId.has(cover)) err(`文章 ${file} 的封面照片不存在：${cover}`);
  for (const m of raw.slice(fm[0].length).matchAll(/\[\[photo:([^\]]+)\]\]/g)) {
    if (!byId.has(m[1])) err(`文章 ${file} 引用了不存在的照片：${m[1]}`);
  }
  for (const m of raw.slice(fm[0].length).matchAll(/\[\[group:([^\]]+)\]\]/g)) {
    const [slug, groupId] = m[1].split('/');
    if (!(sections[slug] ?? []).some((g) => g.id === groupId)) err(`文章 ${file} 引用了不存在的分组：${m[1]}`);
  }
}

if (errors.length) {
  console.error(`[content] 发现 ${errors.length} 个问题：`);
  for (const e of errors) console.error(`  ✗ ${e}`);
  process.exit(1);
}
console.log(`[content] 通过：${categories.length} 个相册、${Object.values(sections).flat().length} 个分组、博客引用全部有效`);
