#!/usr/bin/env node
/**
 * scripts/make-sample-photos.mjs — 生成 10 张测试样图（仅用于 M2 验证管线）
 *
 * 覆盖场景：
 *   横图 / 竖图 / 方图
 *   EXIF Orientation 6（手机竖拍需顺时针旋转 90°）
 *   带 EXIF 拍摄日期 / 无 EXIF（回退文件修改时间）
 *   小图（旋转后宽 640px，应只生成 400 档，不放大）
 *
 * 用法：node scripts/make-sample-photos.mjs
 * 生成位置：originals/<分类>/sample-*.jpg（originals/ 不进 Git）
 */

import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const originals = path.join(root, 'originals');

// [分类, 文件名, 画布宽, 画布高, 背景渐变两端, EXIF orientation, EXIF 日期或 null]
const SAMPLES = [
  ['photography', 'sample-horiz-01.jpg', 1600, 1000, ['#f4a261', '#264653'], 1, '2026:09:12 14:30:00'],
  ['photography', 'sample-vert-02.jpg', 1000, 1600, ['#e9c46a', '#2a9d8f'], 1, '2026:08:02 09:15:00'],
  ['photography', 'sample-square-03.jpg', 1200, 1200, ['#8ab17d', '#1b1b1b'], 1, '2026:07:21 16:40:00'],
  ['travel', 'sample-horiz-04.jpg', 2048, 1365, ['#457b9d', '#f1faee'], 1, '2026:10:01 08:00:00'],
  ['travel', 'sample-rot6-05.jpg', 1000, 1600, ['#b5838d', '#f3f3f3'], 6, '2026:06:18 19:22:00'], // 竖拍手机照片
  ['travel', 'sample-vert-06.jpg', 1200, 1800, ['#2a6f97', '#a9d6e5'], 1, null], // 无 EXIF 日期
  ['crafts', 'sample-horiz-07.jpg', 1600, 1067, ['#9c6644', '#ffe8d6'], 1, '2026:05:30 10:10:00'],
  ['crafts', 'sample-square-08.jpg', 1400, 1400, ['#588157', '#dad7cd'], 1, '2026:04:12 15:45:00'],
  ['cycling', 'sample-vert-09.jpg', 1080, 1920, ['#003049', '#fcbf49'], 1, '2026:11:02 07:30:00'],
  ['cycling', 'sample-small-10.jpg', 640, 427, ['#6d6875', '#b5838d'], 1, '2026:03:15 12:00:00'], // 小图：只出 400 档
];

function svgPhoto(w, h, c1, c2, seed) {
  // 用 SVG 画一张有“照片感”的图：渐变天空 + 山形剪影 + 太阳
  const horizon = Math.round(h * (0.55 + (seed % 3) * 0.08));
  const sunX = Math.round(w * (0.2 + ((seed * 13) % 60) / 100));
  const sunR = Math.round(Math.min(w, h) * 0.07);
  const hill = (amp, y0) =>
    `M0 ${y0} Q ${w * 0.25} ${y0 - amp} ${w * 0.5} ${y0} T ${w} ${y0} L ${w} ${h} L 0 ${h} Z`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">
  <defs>
    <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="${c1}"/>
      <stop offset="1" stop-color="${c2}"/>
    </linearGradient>
  </defs>
  <rect width="${w}" height="${h}" fill="url(#sky)"/>
  <circle cx="${sunX}" cy="${Math.round(horizon * 0.5)}" r="${sunR}" fill="#ffffff" opacity="0.85"/>
  <path d="${hill(Math.round(h * 0.16), horizon)}" fill="#000000" opacity="0.35"/>
  <path d="${hill(Math.round(h * 0.1), horizon + Math.round(h * 0.08))}" fill="#000000" opacity="0.55"/>
</svg>`;
}

let i = 0;
for (const [cat, file, w, h, [c1, c2], orientation, exifDate] of SAMPLES) {
  const dir = path.join(originals, cat);
  mkdirSync(dir, { recursive: true });
  const out = path.join(dir, file);

  await sharp(Buffer.from(svgPhoto(w, h, c1, c2, i))).jpeg({ quality: 88 }).toFile(out);

  // 用 exiftool 写入 EXIF（sharp 的 EXIF 写入不可靠）：orientation 与拍摄日期
  const tags = [];
  if (orientation !== 1) tags.push(`-Orientation=${orientation}`);
  if (exifDate) tags.push(`-DateTimeOriginal=${exifDate}`, '-Make=SampleCam', '-Model=SC-100');
  if (tags.length) {
    execFileSync('exiftool', ['-overwrite_original', '-n', ...tags, out], { stdio: 'pipe' });
  }
  console.log(`[sample] ${path.relative(root, out)}（${w}×${h}, orientation=${orientation}, exif=${exifDate ?? '无'}）`);
  i += 1;
}
console.log(`[sample] 完成，共 ${i} 张。现在可以运行：npm run photos`);
