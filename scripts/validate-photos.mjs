#!/usr/bin/env node
/**
 * scripts/validate-photos.mjs — 照片数据校验（M2 / T2.4）
 *
 * 校验项（任一失败即以非零码退出，并逐条指出具体条目）：
 *   1. id 全局唯一
 *   2. 必填字段非空：title / alt / filename / takenAt
 *   3. alt 必须是有意义的描述：不允许是文件名的简单重复（如 "travel/20261126-01"）
 *   4. category 必须在 categories 中声明
 *   5. takenAt 格式为 YYYY-MM-DD 且是合法日期
 *   6. width/height 为正整数
 *   7. 每个声明的 src 档位，对应文件必须真实存在于 public/ 下
 *   8. 每条照片的 src 必须至少包含 w400
 *
 * 用法：npm run photos -- --check   或   node scripts/validate-photos.mjs
 */

import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataFile = path.join(root, 'src', 'data', 'photos.json');

const manifest = path.join(root, 'src/data/oss.json');
const cloud = existsSync(manifest) ? JSON.parse(readFileSync(manifest, 'utf8')) : {};
const available = url => existsSync(path.join(root, 'public', url)) ||
  (cloud.origin && /^photos\/[a-f0-9]{64}\.(webp|avif|mp4)$/.test(cloud.files?.[url]));

const errors = [];
const err = (msg) => errors.push(msg);

let data;
try {
  data = JSON.parse(readFileSync(dataFile, 'utf8'));
} catch (e) {
  console.error(`[validate] 无法读取/解析 ${path.relative(root, dataFile)}：${e.message}`);
  process.exit(1);
}

const { categories = [], photos = [] } = data;

// categories 自身校验
const declared = new Set();
for (const c of categories) {
  if (!c.slug || !c.label) err(`分类条目缺少 slug/label：${JSON.stringify(c)}`);
  else if (declared.has(c.slug)) err(`分类 slug 重复：${c.slug}`);
  else declared.add(c.slug);
}

const seenIds = new Map();
for (const p of photos) {
  const where = p.id ? `照片 ${p.id}` : '未知照片条目';

  // 1. id 唯一
  if (!p.id) {
    err(`存在缺少 id 的条目：${JSON.stringify(p).slice(0, 120)}`);
    continue;
  }
  if (seenIds.has(p.id)) {
    err(`${where}：id 重复（首次出现于 ${seenIds.get(p.id)}）`);
  } else {
    seenIds.set(p.id, where);
  }

  // 2. 必填与可选文本字段
  if (!p.title || !String(p.title).trim()) err(`${where}：缺少 title`);
  if (p.location !== undefined && (typeof p.location !== 'string' || p.location.trim().length > 80)) {
    err(`${where}：location 必须是不超过 80 个字的文本`);
  }
  if (p.tags !== undefined) {
    if (!Array.isArray(p.tags) || p.tags.length > 12) {
      err(`${where}：tags 必须是最多 12 项的数组`);
    } else {
      const seenTags = new Set();
      for (const t of p.tags) {
        const s = typeof t === 'string' ? t.trim() : '';
        if (!s || s.length > 20 || seenTags.has(s)) {
          err(`${where}：tags 包含无效或重复标签`);
          break;
        }
        seenTags.add(s);
      }
    }
  }
  if (!p.alt || !String(p.alt).trim()) err(`${where}：缺少 alt（每张照片必须有 alt 文本）`);
  if (!p.filename) err(`${where}：缺少 filename`);
  if (!p.takenAt) err(`${where}：缺少 takenAt`);

  // 3. alt 不能是文件名的简单重复
  if (p.alt && p.filename && String(p.alt).trim() === p.id) {
    err(`${where}：alt 与 id 相同，是有意义描述的要求未满足（请写画面内容，如“黄昏的河边”）`);
  }

  // 4. 分类必须已声明
  if (p.category && !declared.has(p.category)) {
    err(`${where}：分类 "${p.category}" 未在 categories 中声明（现有：${[...declared].join(', ') || '无'}）`);
  }
  if (!p.category) err(`${where}：缺少 category`);

  // 5. 日期格式 + 回验（JavaScript Date 会把 2026-02-31 归一化为 2026-03-03，
  //    必须用 UTC ISO 前 10 位与输入严格比对，ADV-3）
  if (p.takenAt && !/^\d{4}-\d{2}-\d{2}$/.test(p.takenAt)) {
    err(`${where}：takenAt 格式应为 YYYY-MM-DD，实际为 "${p.takenAt}"`);
  } else if (p.takenAt) {
    const d = new Date(p.takenAt + 'T00:00:00Z');
    if (Number.isNaN(d.getTime())) {
      err(`${where}：takenAt 不是合法日期：${p.takenAt}`);
    } else if (d.toISOString().slice(0, 10) !== p.takenAt) {
      err(`${where}：takenAt 不是真实存在的日期（被归一化为 ${d.toISOString().slice(0, 10)}）：${p.takenAt}`);
    }
  }

  // 6. 宽高
  for (const k of ['width', 'height']) {
    if (!Number.isInteger(p[k]) || p[k] <= 0) err(`${where}：${k} 必须为正整数，实际为 ${JSON.stringify(p[k])}`);
  }

  if (p.live !== undefined && (p.live !== true || !available('/photos/' + p.id + '/live.mp4'))) {
    err(`${where}：实况标记无效或缺少 live.mp4`);
  }

  // 7/8. src 档位与文件存在性
  const src = p.src || {};
  if (!src[400]) err(`${where}：src 缺少 w400 档位`);
  for (const [w, pair] of Object.entries(src)) {
    if (!pair || !pair.avif || !pair.webp) {
      err(`${where}：src.${w} 缺少 avif/webp`);
      continue;
    }
    for (const fmt of ['avif', 'webp']) {
      const rel = pair[fmt].replace(/^\//, '');
      if (!rel.startsWith('photos/')) {
        err(`${where}：src.${w}.${fmt} 路径必须以 /photos/ 开头：${pair[fmt]}`);
        continue;
      }
      if (!available('/' + rel)) {
        err(`${where}：src.${w}.${fmt} 指向的文件不存在：public/${rel}`);
      }
    }
  }
}

if (errors.length > 0) {
  console.error(`[validate] 发现 ${errors.length} 个问题：`);
  for (const e of errors) console.error(`  ✗ ${e}`);
  process.exit(1);
}

console.log(`[validate] 通过：${photos.length} 张照片，${categories.length} 个分类，无错误`);
process.exit(0);
