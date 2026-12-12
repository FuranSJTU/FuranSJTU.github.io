#!/usr/bin/env node
/**
 * scripts/setup-category.mjs — 登记一个（暂无照片的）分类
 *
 * 用法：node scripts/setup-category.mjs <slug>
 *
 * 在 originals/<slug>/ 下创建 .gitkeep（随仓库入库，保证全新克隆后分类仍在），
 * 并立即跑一次管线完成登记。
 *
 * 背景：Git 不跟踪空目录；originals/ 整体被 .gitignore 忽略，
 * 因此空分类目录本身不会进仓库。分类要跨克隆存活，必须靠目录里的 .gitkeep。
 * （有照片的分类不需要本脚本——照片文件在本地磁盘上，管线自动登记。）
 */

import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const slug = process.argv[2];

if (!slug || !/^[a-z0-9][a-z0-9-]*$/.test(slug)) {
  console.error('用法：node scripts/setup-category.mjs <slug>');
  console.error('  slug 用小写字母/数字/连字符，例如：node scripts/setup-category.mjs disney');
  process.exit(1);
}

const catDir = path.join(root, 'originals', slug);
const keep = path.join(catDir, '.gitkeep');

if (!existsSync(keep)) {
  mkdirSync(catDir, { recursive: true });
  writeFileSync(keep, '');
  console.log(`[setup-category] 已创建 originals/${slug}/.gitkeep`);
  console.log('  注意：.gitignore 忽略了 originals/*（保护原图隐私），' +
    '空分类的 .gitkeep 需要一次性手动加入仓库：');
  console.log(`  git add -f originals/${slug}/.gitkeep && git commit -m "chore: 登记 ${slug} 分类"`);
  console.log('  之后该分类会随仓库保留；放入照片后管线自动接管。');
} else {
  console.log(`[setup-category] originals/${slug}/.gitkeep 已存在，跳过创建`);
}

// 立即登记（管线会扫描 originals/ 并写入 photos.json 的 categories）
const { spawnSync } = await import('node:child_process');
const r = spawnSync(process.execPath, [path.join(root, 'scripts', 'process-photos.mjs')], {
  cwd: root,
  stdio: 'inherit',
});
process.exit(r.status ?? 1);
