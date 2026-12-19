#!/usr/bin/env node
/**
 * scripts/process-photos.mjs — 照片处理管线（M2 / T2.2–T2.4）
 *
 * 功能：
 *   1. 扫描 originals/<分类>/ 下的图片（jpg/jpeg/png/webp/tiff）
 *   2. 按 EXIF 方向自动旋转（sharp rotate({ auto: true })）
 *   3. 剥离全部元数据（GPS 等隐私信息一律不保留，产物 meta: false）
 *   4. 生成 400 / 800 / 1200 / 1600 / 2400 宽的 AVIF 与 WebP，精选和高保真照片追加满分辨率档（不放大）
 *   5. 提取中心区域主色（64×64 均值），记录宽高与拍摄日期
 *   6. 幂等：原图内容 hash 未变化则整体跳过；原图被删除则移除条目与产物
 *   7. 元数据合并：已填写的 title/alt/description/featured 保留，只补齐缺失字段
 *
 * 用法：
 *   npm run photos             处理新增/变化的照片，随后执行数据校验
 *   npm run photos -- --check  只执行数据校验（scripts/validate-photos.mjs）
 *
 * 产物位置：
 *   public/photos/<分类>/<原图名去扩展名>/w<宽度>.<ext>
 *   数据文件：src/data/photos.json（校验不通过时以非零码退出）
 *
 * 新增分类：在 originals/ 下建子文件夹并在 CATEGORY_LABELS 登记中文名即可。
 */

import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  rmdirSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const ossManifest = path.join(root, 'src/data/oss.json');
const cloud = existsSync(ossManifest) ? JSON.parse(readFileSync(ossManifest, 'utf8')) : {};
const onOss = entry => cloud.origin && cloud.files?.[entry.src?.[400]?.webp];
const originalsDir = path.join(root, 'originals');
const outDir = path.join(root, 'public', 'photos');
const dataFile = path.join(root, 'src', 'data', 'photos.json');

const WIDTHS = [400, 800, 1200, 1600, 2400];
/** 管线处理版本：变更生成逻辑（如尺寸计算）时递增，强制旧缓存重建 */
const PIPELINE_VERSION = 10;
const FORMATS = [
  { fmt: 'avif', quality: 48 },
  { fmt: 'webp', quality: 72 },
];
const IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.tiff']);

/** 分类 slug（= originals/ 子文件夹名）→ 展示名 */
const CATEGORY_LABELS = {
  photography: '摄影',
  travel: '旅行',
  crafts: '手作',
  cycling: '骑行',
  disney: '迪士尼',
  garden: '一尺花园',
};

const args = process.argv.slice(2);
const avifEffort = args.includes('--editor-upload') ? 3 : 6;
if (args.includes('--check')) {
  const { validate } = await import('./validate-photos.mjs');
  process.exit(validate());
}

// ADV-10：显式清空开关。默认情况下，扫描结果为零张而数据中已有照片时，
// 管线拒绝执行任何删除/写入（防止新检出仓库或 originals/ 被意外移空导致数据丢失）。
// 主动清空全部照片须显式传入 --clear-all。
const explicitClearAll = args.includes('--clear-all');

// ---------------------------------------------------------------- 工具函数

const log = (msg) => console.log(`[photos] ${msg}`);
const dateOnly = (d) => d.toISOString().slice(0, 10);

/** 文件字节 sha256 前 32 位 hex，作为内容指纹 */
function fileFingerprint(filePath) {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex').slice(0, 32);
}

/** 中心区域主色：autoOrient 后取 64×64 cover，求 RGB 均值，返回 #rrggbb */
async function dominantColor(srcPath) {
  const { data: buf, info } = await sharp(srcPath)
    .autoOrient()
    .resize(64, 64, { fit: 'cover' })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  let r = 0,
    g = 0,
    b = 0;
  const n = info.width * info.height;
  for (let i = 0; i < buf.length; i += 3) {
    r += buf[i];
    g += buf[i + 1];
    b += buf[i + 2];
  }
  const hex = (v) => Math.round(v / n).toString(16).padStart(2, '0');
  return `#${hex(r)}${hex(g)}${hex(b)}`;
}

// ---------------------------------------------------------------- 主流程

if (!existsSync(originalsDir)) {
  console.error('未找到 originals/ 目录。先把照片放入 originals/<分类>/ 再运行。');
  process.exit(1);
}

// 读取现有数据（不存在则视为空）
let data = { categories: [], photos: [] };
if (existsSync(dataFile)) {
  try {
    data = JSON.parse(readFileSync(dataFile, 'utf8'));
  } catch (err) {
    console.error(`读取 ${dataFile} 失败：${err.message}。请修复后重试。`);
    process.exit(1);
  }
}

const byId = new Map(data.photos.map((p) => [p.id, p]));
const categories = new Map(data.categories.map((c) => [c.slug, c]));
let added = 0,
  updated = 0,
  skipped = 0,
  removed = 0;

const subDirs = readdirSync(originalsDir, { withFileTypes: true })
  .filter((e) => e.isDirectory())
  .map((e) => e.name)
  .sort();

// ADV-9：收集所有发现的原图 ID，用于全局清理（整类删除时也能触发）
const allFoundIds = new Set();

for (const slug of subDirs) {
  if (!categories.has(slug)) {
    categories.set(slug, { slug, label: CATEGORY_LABELS[slug] ?? slug });
    log(`发现新分类：${slug}（${CATEGORY_LABELS[slug] ?? slug}）`);
  }

  const files = readdirSync(path.join(originalsDir, slug))
    .filter((f) => IMAGE_EXTS.has(path.extname(f).toLowerCase()) && !f.startsWith('.'))
    .sort();

  const expectedIds = new Set();

  for (const file of files) {
    const srcPath = path.join(originalsDir, slug, file);
    const stem = path.basename(file, path.extname(file));
    const id = `${slug}/${stem}`;
    expectedIds.add(id);
    allFoundIds.add(id);
    const assetDir = path.join(outDir, slug, stem);
    const cacheFile = path.join(assetDir, '.meta.json');

    const fingerprint = fileFingerprint(srcPath);

    // ---- 幂等：已处理且原图未变化则跳过 ----
    // 缓存命中前验证所有声明的产物文件仍存在；缺失则重建该照片（ADV-5）。
    const existing = byId.get(id);
    if (existsSync(cacheFile)) {
      try {
        const cache = JSON.parse(readFileSync(cacheFile, 'utf8'));
        const artifactsOk =
          existing &&
          Object.keys(existing.src ?? {}).every((w) => {
            const pair = existing.src?.[w];
            return !pair || (existsSync(path.join(assetDir, `w${w}.avif`)) && existsSync(path.join(assetDir, `w${w}.webp`)));
          });
        if (cache.fingerprint === fingerprint && cache.pipelineVersion === PIPELINE_VERSION && artifactsOk) {
          // ADV-11：缓存中留有“EXIF 读取失败”标记（exifRetry）时，
          // 工具恢复后需重试元数据读取：成功则更新 takenAt/dateSource（无需重编码），
          // 仍失败则保持现状继续跳过。
          if (existing && cache.exifRetry === true) {
            const retry = (() => {
              try {
                const r = execFileSync('exiftool', ['-q', '-q', '-n', '-s', '-DateTimeOriginal', '-DateTime', srcPath], { encoding: 'utf8' });
                for (const line of (r || '').split('\n')) {
                  const value = line.includes(':') ? line.slice(line.indexOf(':') + 1).trim() : line.trim();
                  const m = value.match(/^(\d{4})[:\-](\d{2})[:\-](\d{2})/);
                  if (m) return { source: 'exif', date: `${m[1]}-${m[2]}-${m[3]}` };
                }
                return { source: 'no-date' };
              } catch {
                return { source: 'error' };
              }
            })();
            if (retry.source === 'exif' || retry.source === 'no-date') {
              existing.takenAt =
                retry.source === 'exif' ? retry.date : dateOnly(statSync(srcPath).mtime);
              existing.dateSource = retry.source === 'exif' ? 'exif' : 'mtime';
              cache.exifRetry = false;
              cache.dateSource = existing.dateSource;
              writeFileSync(cacheFile, JSON.stringify(cache, null, 2));
              updated += 1;
              log(`纠正 ${id} 日期：${existing.takenAt}（source=${existing.dateSource}，EXIF 重试成功）`);
            } else {
              skipped += 1;
            }
            continue;
          }
          // ADV-7：mtime 回退的照片在 mtime 变化后需刷新 takenAt
          if (existing && cache.dateSource === 'mtime') {
            const newTakenAt = dateOnly(statSync(srcPath).mtime);
            if (newTakenAt !== existing.takenAt) {
              existing.takenAt = newTakenAt;
              updated += 1;
              log(`刷新 ${id} takenAt：${existing.takenAt}（mtime 变化）`);
            } else {
              skipped += 1;
            }
          } else {
            skipped += 1;
          }
          continue;
        }
      } catch {
        // 缓存损坏，按未处理继续
      }
    }

    log(`处理 ${id} …`);

    // ---- 读取原图元信息（只读，绝不回写） ----
    const meta = await sharp(srcPath).metadata();
    const ow = meta.width;
    const oh = meta.height;
    if (!ow || !oh) {
      console.error(`  跳过 ${id}：无法读取图片尺寸（${file}）`);
      continue;
    }

    // EXIF Orientation：≥5 表示旋转后宽高互换
    const orientation = meta.orientation ?? 1;
    const swap = orientation >= 5;
    const width = swap ? oh : ow;
    const height = swap ? ow : oh;

    // ---- 生成各档位：不放大，旋转后宽度小于档位则跳过 ----
    // 满分辨率档：源图宽度向下取整到 100px，且高于最高常规档时才追加。
    // 这样有原图的照片在灯箱里能按 1:1 显示，同时不必把原图本身发布到线上。
    const fullWidth = Math.floor(width / 100) * 100;
    const fullQuality = existing?.fullQuality || args.includes('--full-quality');
    const keepLarge = fullQuality || existing?.featured;
    const widths = keepLarge && fullWidth > WIDTHS.at(-1) ? [...WIDTHS, fullWidth] : WIDTHS;
    mkdirSync(assetDir, { recursive: true });
    for (const name of readdirSync(assetDir)) {
      if (existing?.live && name === 'live.mp4') continue;
      rmSync(path.join(assetDir, name), { recursive: true, force: true });
    }

    const src = {};
    // autoOrient 将 EXIF 方向烘焙进像素数据，不保留容器旋转标记。
    // 若用 .rotate(angle)，AVIF 编码会保留容器旋转（AVIF 0-6 的 sharp 不烘焙），
    // 导致解码尺寸与 WebP 不一致（ADV-1）。
    const base = sharp(srcPath).autoOrient();
    for (const w of widths) {
      if (width < w) continue;
      // 显式传入四舍五入后的目标高度：只给宽度时 sharp 会向下取整，
      // 造成宽高比偏差（如 2048×1365 → 400×266 而非 400×267），
      // 瀑布流预留空间与实际图片高度不一致，产生 CLS。
      // Math.max(1, ...) 防止极端宽高比（如 5000×1）取整为 0（ADV-2）。
      const h = Math.max(1, Math.round((w * height) / width));
      const entry = {};
      for (const { fmt, quality } of FORMATS) {
        const fileName = `w${w}.${fmt}`;
        const builder = base.clone().resize({ width: w, height: h });
        if (fmt === 'avif') await builder.avif({ quality, effort: avifEffort }).toFile(path.join(assetDir, fileName));
        else await builder.webp({ quality, effort: 6 }).toFile(path.join(assetDir, fileName));
        entry[fmt] = `/photos/${slug}/${stem}/${fileName}`;
      }
      src[w] = entry;
    }

    // ADV-8：一次 EXIF 读取同时返回日期和来源，避免两次调用间工具故障导致
    // 日期来源误标。区分三种结果：exif（有日期）、no-date（无 EXIF 日期）、
    // error（exiftool 调用失败，保留已有 dateSource 不覆盖）。
    const exifResult = (() => {
      try {
        const r = execFileSync('exiftool', ['-q', '-q', '-n', '-s', '-DateTimeOriginal', '-DateTime', srcPath], { encoding: 'utf8' });
        for (const line of (r || '').split('\n')) {
          const value = line.includes(':') ? line.slice(line.indexOf(':') + 1).trim() : line.trim();
          const m = value.match(/^(\d{4})[:\-](\d{2})[:\-](\d{2})/);
          if (m) return { source: 'exif', date: `${m[1]}-${m[2]}-${m[3]}` };
        }
        return { source: 'no-date' };
      } catch {
        return { source: 'error' };
      }
    })();

    const existingEntry = byId.get(id);
    let takenAt, dateSource;
    if (exifResult.source === 'exif') {
      takenAt = exifResult.date;
      dateSource = 'exif';
    } else if (exifResult.source === 'no-date') {
      takenAt = dateOnly(statSync(srcPath).mtime);
      dateSource = 'mtime';
    } else {
      // exiftool 调用失败：保留已有 dateSource 和 takenAt，避免误覆盖
      if (existingEntry) {
        takenAt = existingEntry.takenAt;
        dateSource = existingEntry.dateSource || 'exif';
        log(`  警告：${id} EXIF 读取失败，保留已有日期 ${takenAt}（source=${dateSource}）`);
      } else {
        takenAt = dateOnly(statSync(srcPath).mtime);
        dateSource = 'mtime';
        log(`  警告：${id} EXIF 读取失败且无已有数据，回退 mtime（工具恢复后自动纠正）`);
      }
    }
    // ADV-11：本次 EXIF 读取失败时留下可重试标记，缓存命中会重新尝试读取
    const exifRetry = exifResult.source === 'error';

    const [color] = await Promise.all([dominantColor(srcPath)]);

    writeFileSync(
      cacheFile,
      JSON.stringify(
        {
          fingerprint,
          pipelineVersion: PIPELINE_VERSION,
          generatedAt: new Date().toISOString(),
          width,
          height,
          dateSource,
          exifRetry,
        },
        null,
        2,
      ),
    );

    // ---- 合并元数据：保留用户已填写的字段 ----
    // 默认 alt 为“文件名（待补充描述）”：明确标记这是占位文本，
    // 提醒站长为每张照片填写有意义的画面描述（验收标准 A2）。
    const prev = existing ?? {};
    const entry = {
      id,
      category: slug,
      filename: file,
      title: prev.title || stem,
      ...(fullQuality ? { fullQuality: true } : {}),
      ...(prev.location ? { location: prev.location } : {}),
      ...(Array.isArray(prev.tags) && prev.tags.length ? { tags: prev.tags } : {}),
      alt: prev.alt || `${stem}（待补充描述）`,
      description: prev.description || '',
      featured: prev.featured ?? false,
      ...(prev.order !== undefined ? { order: prev.order } : {}),
      ...(prev.addedAt ? { addedAt: prev.addedAt } : {}),
      takenAt,
      dateSource,
      width,
      height,
      src,
      dominantColor: color,
    };
    // 重新处理已有照片时保留手工编辑字段（管线会重建整个条目）
    if (existing) for (const k of ['title', 'location', 'tags', 'alt', 'description', 'featured', 'order', 'addedAt', 'live']) if (k in existing) entry[k] = existing[k];
    byId.set(id, entry);
    if (!existing) added += 1;
    else updated += 1;
  }

  // ---- 清理：当前分类中原图已删除、且产物也不存在的照片条目 ----
  // 注意：通过编辑器上传的照片，其原图只在本机（originals/ 不入库）。换机器克隆后 originals/
  // 里没有这些文件，但 public/photos/ 产物仍在。此时绝不能因为「原图不在」就删条目，
  // 否则会误删所有编辑器上传的照片。只有原图与产物都不存在时才视为真正删除。
  for (const [id, entry] of [...byId]) {
    if (entry.category !== slug || expectedIds.has(id)) continue;
    const assetDir = path.join(outDir, slug, path.basename(id));
    if (existsSync(assetDir) || onOss(entry)) continue;
    byId.delete(id);
    removed += 1;
    log(`移除 ${id}（原图与产物均已不存在）`);
  }
}

// ---- ADV-10：已有照片但本次扫描为零张 → 拒绝执行任何删除/写入 ----
// 典型场景：新检出的仓库只跟踪 originals/.gitkeep，或用户误把 originals/ 移空。
// 若确需清空，显式运行 `npm run photos -- --clear-all`。
if (byId.size > 0 && allFoundIds.size === 0 && !explicitClearAll) {
  console.error(
    '扫描 originals/ 未发现任何照片，但 photos.json 中已有 ' +
      byId.size +
      ' 条记录。为保护已发布数据，本次未做任何删除或写入。\n' +
      '若确需清空全部照片，请显式运行：npm run photos -- --clear-all',
  );
  process.exit(1);
}

// ---- ADV-9：全局清理——整类目录被移除后的条目 ----
// 同样遵循「原图与产物都不存在才移除」的原则（保护编辑器上传的照片）。
for (const [id, entry] of [...byId]) {
  if (allFoundIds.has(id)) continue;
  const slug = entry.category;
  const assetDir = path.join(outDir, slug, path.basename(id));
  if (existsSync(assetDir) || onOss(entry)) continue;
  byId.delete(id);
  removed += 1;
  log(`移除 ${id}（原图与产物均已不存在）`);
}

// ---- 孤立产物清理：public/photos/ 下存在、但已无数据条目且无原图目录的资产目录 ----
// （如 verify/调试遗留、数据条目被手工删除后残留的产物）
// 注意：必须遍历 public/photos/ 实际目录而不是 categories ——
// 刚被「移除空分类」删掉的分类，其产物目录仍会残留在这里。
{
  const pubPhotosDir = path.join(outDir, '');
  if (existsSync(pubPhotosDir)) {
    for (const slugEntry of readdirSync(pubPhotosDir, { withFileTypes: true })) {
      if (!slugEntry.isDirectory()) continue;
      const catPubDir = path.join(pubPhotosDir, slugEntry.name);
      for (const stem of readdirSync(catPubDir, { withFileTypes: true })) {
        if (!stem.isDirectory()) continue;
        const id = `${slugEntry.name}/${stem.name}`;
        if (byId.has(id) || allFoundIds.has(id)) continue;
        rmSync(path.join(catPubDir, stem.name), { recursive: true, force: true });
        removed += 1;
        log(`移除 ${id}（孤立产物）`);
      }
      // 清理后若分类目录为空：
      // - 原图目录仍存在（即使为空）→ 保留空产物目录（分类待投放照片，如 disney/garden）
      // - 原图目录已被整体移除 → 移除空产物目录
      if (readdirSync(catPubDir).length === 0 && !existsSync(path.join(originalsDir, slugEntry.name))) {
        rmdirSync(catPubDir);
        log(`移除空产物目录：${slugEntry.name}/`);
      }
    }
  }
}

// 已登记的相册始终保留（空相册由编辑器创建，跨克隆靠 originals/<slug>/.gitkeep 存活）。
// 仅当相册既无照片、原图目录又已不存在时才移除。
for (const slug of [...categories.keys()]) {
  const hasPhotos = [...byId.values()].some((p) => p.category === slug);
  if (!hasPhotos && !existsSync(path.join(originalsDir, slug))) {
    categories.delete(slug);
    log(`移除空分类：${slug}`);
  }
}

// 保留分类的产物目录始终存在（空分类如 disney/garden 也要有目录，
// 否则管线重跑会丢失「分类已登记」的状态）
for (const { slug } of categories.values()) {
  mkdirSync(path.join(outDir, slug), { recursive: true });
}

// ---------------------------------------------------------------- 写回数据

const photos = [...byId.values()].sort(
  (a, b) => b.takenAt.localeCompare(a.takenAt) || a.id.localeCompare(b.id),
);

writeFileSync(dataFile, JSON.stringify({ categories: [...categories.values()], photos }, null, 2) + '\n');

log(`完成：新增 ${added}，更新 ${updated}，跳过 ${skipped}（未变化），移除 ${removed}`);
log(`数据已写入 ${path.relative(root, dataFile)}（共 ${photos.length} 张照片）`);

// ---------------------------------------------------------------- 数据校验（T2.4）

const { validate } = await import('./validate-photos.mjs');
if (validate() !== 0) process.exit(1);
await import('./validate-content.mjs');
process.exit(0);
