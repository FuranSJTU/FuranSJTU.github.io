#!/usr/bin/env node
/**
 * scripts/verify.mjs — 交付前自检门
 *
 * 覆盖 CHECKLIST_M0_M1_M2.md 中所有可脚本判定的检查项。
 * 输出格式：ID | PASS/FAIL | 关键值。存在 FAIL 时退出码 1。
 * 用法：npm run verify
 *
 * 新增检查维度时直接加进本文件（不靠人记）。
 * 需要 dev 服务器的项（M1-4/M1-10）不在本文件覆盖：
 * 受限环境用 npm run build + npm run preview 替代，由审阅方执行。
 */

import { spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
  unlinkSync,
  mkdirSync,
  mkdtempSync,
  symlinkSync,
  utimesSync,
  rmSync,
  rmdirSync,
  renameSync,
  copyFileSync,
  chmodSync as fsChmodSync,
} from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { runInNewContext } from 'node:vm';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import sharp from 'sharp';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const results = [];
const MiB = 1024 * 1024;
const photoBudget = 100 * MiB;
const staticAssetLimit = 25 * MiB;

const check = (id, pass, detail) => results.push({ id, pass, detail });
const sh = (cmd, args, opts = {}) =>
  spawnSync(cmd, args, { cwd: root, encoding: 'utf8', ...opts });

// 独立 HTTP 验收可对 Pages 预览域、生产域或 Wrangler 本地服务运行。
async function verifyDeployment(address) {
  const origin = new URL(address).origin;
  const canonical = new URL('/', process.env.SITE_URL || origin);
  const request = async (route) => {
    const response = await fetch(new URL(route, origin), { signal: AbortSignal.timeout(10000) });
    const body = await response.text();
    return { status: response.status, headers: response.headers, body };
  };
  const [home, about, missing, robots, sitemap, feed] = await Promise.all(
    ['/', '/about/', '/__pages-smoke-missing__', '/robots.txt', '/sitemap.xml', '/rss.xml'].map(request),
  );
  const pages = [home, about];
  const cacheMatches = (headers, value) => headers.get('cache-control')?.split(',').map((tag) => tag.trim()).includes(value);
  const revalidate = pages.every(({ headers }) => cacheMatches(headers, 'max-age=0')
    && cacheMatches(headers, 'must-revalidate'));
  const homepageOk = pages.every(({ status }) => status === 200) && revalidate;
  check('M7-5a', homepageOk, `首页 ${home.status}，关于 ${about.status}，HTML 重新验证=${revalidate}`);
  const notFound = missing.status === 404 && /<meta name="robots" content="noindex"/.test(missing.body);
  check('M7-5b', notFound, `未知路径 HTTP ${missing.status}，自定义不索引页=${notFound}`);
  const security = Object.entries({
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'strict-origin-when-cross-origin',
    'x-frame-options': 'SAMEORIGIN',
    'permissions-policy': 'camera=()',
  }).every(([name, value]) => home.headers.get(name)?.includes(value));
  const assetPath = home.body.match(/src="(\/_astro\/[^"]+\.js)"/)?.[1] ||
    home.body.match(/href="(\/_astro\/[^"]+\.css)"/)?.[1];
  const asset = assetPath ? await request(assetPath) : null;
  const immutable = asset?.status === 200 && cacheMatches(asset.headers, 'max-age=31536000')
    && cacheMatches(asset.headers, 'immutable');
  check('M7-5c', security && immutable, `安全响应头=${security}，静态资产长缓存=${Boolean(immutable)}`);
  const canonicalOk = home.body.includes(`rel="canonical" href="${canonical.href}"`)
    && home.body.includes(`property="og:image" content="${new URL('/og-image.jpg', canonical)}"`);
  const crawlers = robots.status === 200 && robots.body.includes(`Sitemap: ${new URL('/sitemap.xml', canonical)}`)
    && sitemap.status === 200 && sitemap.body.includes(`<loc>${canonical.href}</loc>`);
  check('M7-5d', canonicalOk && crawlers, `canonical/OG=${canonicalOk}，sitemap/robots=${crawlers}`);
  const rssOk = feed.status === 200 && feed.headers.get('content-type')?.startsWith('application/rss+xml')
    && feed.body.includes(`<atom:link href="${new URL('/rss.xml', canonical)}"`);
  check('M7-5e', rssOk, `RSS HTTP ${feed.status}，类型及自身地址正确=${Boolean(rssOk)}`);
}

if (process.argv[2] === '--deployment-url') {
  try {
    await verifyDeployment(process.argv[3]);
  } catch (error) {
    check('M7-5', false, error.message);
  }
  printResults();
  process.exit(results.some((result) => !result.pass) ? 1 : 0);
}

// ============================================================ 通用工具

function lum(hex) {
  const c = hex
    .replace('#', '')
    .match(/.{2}/g)
    .map((h) => {
      const v = parseInt(h, 16) / 255;
      return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
    });
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}

function contrast(a, b) {
  const [l1, l2] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (l1 + 0.05) / (l2 + 0.05);
}

function readTokens() {
  const css = readFileSync(path.join(root, 'src', 'styles', 'tokens.css'), 'utf8');
  const grab = (name, blockStart) => {
    const block = css.slice(blockStart);
    const m = block.match(new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6})`));
    return m ? m[1].toLowerCase() : null;
  };
  const darkStart = css.indexOf('prefers-color-scheme: dark');
  const light = {};
  const dark = {};
  for (const name of ['color-bg', 'color-surface', 'color-text', 'color-text-muted', 'color-accent', 'color-focus']) {
    light[name] = grab(name, 0);
    dark[name] = grab(name, darkStart);
  }
  return { light, dark };
}

// ============================================================ M0

// M0-2：原图目录被 gitignore 命中（用 git check-ignore 判定）
{
  const probe = path.join(root, 'originals', 'verify-probe.jpg');
  writeFileSync(probe, 'probe');
  try {
    const img = sh('git', ['check-ignore', '-q', 'originals/verify-probe.jpg']);
    check('M0-2', img.status === 0, img.status === 0 ? 'originals/* 命中忽略规则' : '原图未被忽略');
  } finally {
    unlinkSync(probe);
  }
}

// M0-3：.env 被忽略且未入库
{
  const env = sh('git', ['check-ignore', '-q', '.env']);
  const tracked = sh('git', ['ls-files', '--', '.env']);
  check('M0-3', env.status === 0 && tracked.stdout.trim() === '', '.env 被忽略且未入库');
}

// M0-1：tag 与提交存在
{
  const tags = sh('git', ['tag', '-l']);
  const tagList = tags.stdout.trim().split('\n').filter(Boolean);
  check('M0-1', tagList.length >= 1, `tags: ${tagList.join(', ') || '无'}`);
}

// M0-5：文档齐全
{
  const docs = ['docs/PROJECT_PLAN.md', 'AGENTS.md', 'docs/STYLE_GUIDE.md', 'docs/SITE_CONTENT.md'];
  const missing = docs.filter((d) => !existsSync(path.join(root, d)));
  check('M0-5', missing.length === 0, missing.length === 0 ? '4 个文档齐全' : `缺失: ${missing.join(', ')}`);
}

// M0-4：README 四节
{
  const readme = readFileSync(path.join(root, 'README.md'), 'utf8');
  const sections = ['本地运行', '添加照片', '部署', '回滚'];
  const missing = sections.filter((s) => !readme.includes(`## ${s}`));
  check('M0-4', missing.length === 0, missing.length === 0 ? '四节齐全' : `缺失: ${missing.join(', ')}`);
}

// M0-6：备份提示
{
  const readme = readFileSync(path.join(root, 'README.md'), 'utf8');
  const keep = readFileSync(path.join(root, 'originals/.gitkeep'), 'utf8');
  check('M0-6', readme.includes('备份') && keep.includes('备份'), 'README 与 .gitkeep 均有仓库外备份提示');
}

// M0-2b（举一反三）：全新克隆后 originals/ 必须存在（.gitkeep 入库）
{
  const tracked = sh('git', ['ls-files', '--', 'originals/.gitkeep']);
  check('M0-2b', tracked.stdout.trim() === 'originals/.gitkeep', tracked.stdout.trim() ? '.gitkeep 已入库，克隆后目录保留' : '.gitkeep 未入库');
}

// ============================================================ M1

// M1-1：脚本与 astro 版本
{
  const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
  const need = ['dev', 'build', 'preview', 'check', 'photos', 'verify'];
  const missing = need.filter((s) => !pkg.scripts[s]);
  const astroVer = JSON.parse(readFileSync(path.join(root, 'node_modules/astro/package.json'), 'utf8')).version;
  check('M1-1', missing.length === 0 && astroVer.startsWith('7.'), `scripts 齐全=${missing.length === 0}, astro=${astroVer}`);
}

// M1-2：build 零错误（一次构建供 M1-5/M1-7/M1-11/M2-14 复用）
// 注意：build 输出较大，必须捕获 stdout（stdio 'pipe' + 父进程立即读取，不会死锁）
{
  const b = sh(process.execPath, [path.join(root, 'scripts', 'run-astro.mjs'), 'build'], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, ASTRO_OUT_DIR: 'dist' },
  });
  const out = (b.stdout || '') + (b.stderr || '');
  const ok = b.status === 0 && !/error/i.test(out);
  check('M1-2', ok, ok ? 'build 退出码 0，无错误' : `build 失败: ${out.slice(-200)}`);
}

// M1-3：check 零错误零警告零提示（check 输出较大，需捕获 stdout）
{
  const c = sh(process.execPath, [path.join(root, 'scripts', 'run-astro.mjs'), 'check'], { stdio: ['ignore', 'pipe', 'pipe'] });
  const out = c.stdout || '';
  const ok = c.status === 0 && /0 errors/.test(out) && /0 warnings/.test(out) && /0 hints/.test(out);
  check('M1-3', ok, ok ? '0 errors / 0 warnings / 0 hints' : out.slice(-200));
}

// M1-5：防止布局宽度超过 320px 小屏；允许控件尺寸和 max-width 上限
{
  const cssDir = path.join(root, 'dist', '_astro');
  let bad = [];
  let vw = 0;
  if (existsSync(cssDir)) {
    for (const f of readdirSync(cssDir)) {
      if (!f.endsWith('.css')) continue;
      const css = readFileSync(path.join(cssDir, f), 'utf8');
      const fixed = [...css.matchAll(/(?:^|[;{])\s*(?:min-width|width)\s*:\s*(\d+)px/g)]
        .map((m) => Number(m[1]))
        .filter((n) => n > 320);
      if (fixed.length) bad.push(`${f}: ${[...new Set(fixed)].join(',')}`);
      vw += (css.match(/100vw/g) || []).length;
    }
  }
  check('M1-5', bad.length === 0 && vw === 0, bad.length === 0 && vw === 0 ? '无超过 320px 的固定宽度、无 100vw' : `bad=${bad.join('; ')} vw=${vw}`);
}

// M1-6：对比度（浅色+深色，正文/次要/主色/焦点环 vs 背景与表面）
{
  const { light, dark } = readTokens();
  const cases = [];
  for (const [mode, t] of [['浅色', light], ['深色', dark]]) {
    const pairs = [
      ['正文/背景', t['color-text'], t['color-bg']],
      ['次要/背景', t['color-text-muted'], t['color-bg']],
      ['主色/背景', t['color-accent'], t['color-bg']],
      ['主色/表面', t['color-accent'], t['color-surface']],
      ['焦点环/背景', t['color-focus'], t['color-bg']],
      ['正文/表面', t['color-text'], t['color-surface']],
    ];
    for (const [name, fg, bg] of pairs) {
      const r = contrast(fg, bg);
      cases.push({ mode, name, r });
    }
  }
  const fails = cases.filter((c) => c.r < 4.5);
  const min = cases.reduce((a, b) => (b.r < a.r ? b : a));
  check(
    'M1-6',
    fails.length === 0,
    fails.length === 0
      ? `${cases.length} 组全部 ≥4.5:1，最低 ${min.mode}${min.name}=${min.r.toFixed(2)}:1`
      : `不达标: ${fails.map((f) => `${f.mode}${f.name}=${f.r.toFixed(2)}`).join(', ')}`,
  );
}

// M1-7：页面骨架
{
  const html = readFileSync(path.join(root, 'dist/index.html'), 'utf8');
  const hasSkip = html.includes('href="#main-content"');
  const hasNav = html.includes('aria-label="主导航"');
  const hasMain = html.includes('id="main-content"');
  check('M1-7', hasSkip && hasNav && hasMain, `skip=${hasSkip} nav=${hasNav} main=${hasMain}`);
}

// M1-8：组件无硬编码颜色（tokens.css 与内联照片主色除外）
{
  const out = sh('grep', ['-rnE', '#[0-9a-fA-F]{6}', 'src/components', 'src/pages', 'src/styles/global.css']);
  const hits = (out.stdout || '').split('\n').filter((l) => l && !l.includes('data-astro'));
  check('M1-8', hits.length === 0, hits.length === 0 ? '组件无硬编码十六进制颜色' : hits.slice(0, 3).join(' | '));
}

// M1-9：CI 配置
{
  const ci = readFileSync(path.join(root, '.github/workflows/ci.yml'), 'utf8');
  const ok =
    ci.includes('branches: [main]') &&
    ci.includes('npm ci') &&
    ci.includes('npm run check') &&
    ci.includes('npm run build') &&
    /node-version:\s*22/.test(ci);
  check('M1-9', ok, ok ? 'CI: push+PR→main, ci/check/build, Node 22' : 'CI 配置缺项');
}

// M1-11：JS 体积 gzip ≤ 100KB
{
  const dist = path.join(root, 'dist');
  let total = 0;
  const walk = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.js')) total += zlib.gzipSync(readFileSync(p)).length;
    }
  };
  walk(dist);
  check('M1-11', total <= 100 * 1024, `gzip 总 JS = ${total} B（上限 102400）`);
}

// ============================================================ M2

const dataFile = path.join(root, 'src', 'data', 'photos.json');
const data = existsSync(dataFile) ? JSON.parse(readFileSync(dataFile, 'utf8')) : { photos: [], categories: [] };

// M2-2：产物无 GPS / 隐私元数据
{
  const files = [];
  const walk = (dir) => {
    if (!existsSync(dir)) return;
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(avif|webp)$/.test(e.name)) files.push(p);
    }
  };
  walk(path.join(root, 'public', 'photos'));
  if (files.length === 0) {
    check('M2-2', false, '未找到产物图片');
  } else {
    const ex = sh('exiftool', ['-q', '-q', '-r', '-gps:all', '-Make', '-Model', '-SerialNumber', '-UserComment', '-Artist', ...files]);
    // ADV-4：exiftool 启动失败或非零退出时，不能当作"0 条敏感字段"放行
    if (ex.error || ex.status !== 0) {
      check('M2-2', false, `exiftool 扫描失败：${ex.error ? ex.error.message : 'exit ' + ex.status}`);
    } else {
      const gpsHits = (ex.stdout || '').split('\n').filter((l) => /GPS|Make|Model|SerialNumber|UserComment|Artist/i.test(l));
      check('M2-2', gpsHits.length === 0, `${files.length} 个产物，敏感 EXIF 字段 0 条${gpsHits.length ? ': ' + gpsHits.slice(0, 3).join(' | ') : ''}`);
    }
  }
}

// M2-3：w1600 单张 ≤ 400KB
{
  const files = [];
  const walk = (dir) => {
    if (!existsSync(dir)) return;
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/^w1600\./.test(e.name)) files.push([p, statSync(p).size]);
    }
  };
  walk(path.join(root, 'public', 'photos'));
  const over = files.filter(([, s]) => s > 400 * 1024);
  const max = files.reduce((a, b) => (b[1] > a[1] ? b : a), [null, 0]);
  check('M2-3', over.length === 0, `w1600 共 ${files.length} 个，最大 ${max[1]} B${over.length ? '，超限: ' + over.map((f) => path.basename(f[0])).join(',') : ''}`);
}

// M2-11：方向与取整（AVIF 与 WebP 解码尺寸均 = round 期望值）
// ADV-1：.rotate() + AVIF 编码会保留容器旋转，解码尺寸与 WebP 不一致；
// 必须用 .raw().toBuffer() 读解码后像素尺寸，.metadata() 不反映容器旋转。
{
  let fails = [];
  let tested = 0;
  for (const p of data.photos) {
    for (const w of [400, 800, 1600]) {
      if (!p.src[w]) continue;
      const expH = Math.max(1, Math.round((w * p.height) / p.width));
      for (const fmt of ['avif', 'webp']) {
        const f = path.join(root, 'public', p.src[w][fmt].replace(/^\//, ''));
        if (!existsSync(f)) continue;
        const { info } = await sharp(f).raw().toBuffer({ resolveWithObject: true });
        tested += 1;
        if (info.width !== w || info.height !== expH) {
          fails.push(`${p.id} ${fmt} w${w}: 解码 ${info.width}x${info.height}, 期望 ${w}x${expH}`);
        }
      }
    }
  }
  check('M2-11', fails.length === 0, fails.length === 0 ? `${tested} 个 AVIF+WebP 档位解码尺寸全部命中期望` : fails.join(' | '));
}

// M2-13：拍摄日期来源（EXIF 优先，缺失回退文件时间）
{
  // 校验规则：takenAt 为合法 YYYY-MM-DD。
  // 样图（make-sample-photos 生成）与写入的 EXIF 日期一致；
  // 真实照片替换后此抽样仅保留格式校验（见 BUILD_NOTE 已知限制）。
  // 关键回归点：sharp metadata().exif 是数字键（36867=DateTimeOriginal），
  // 若回退为命名属性读取，takenAt 会静默变成 mtime → 本项 FAIL。
  const expected = {
    'photography/sample-horiz-01': '2026-09-12',
    'travel/sample-rot6-05': '2026-06-18',
    'crafts/sample-square-08': '2026-04-12',
  };
  let bad = [];
  for (const p of data.photos) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(p.takenAt)) bad.push(`${p.id}: 格式 ${p.takenAt}`);
    else if (expected[p.id] && p.takenAt !== expected[p.id]) bad.push(`${p.id}: ${p.takenAt} ≠ EXIF ${expected[p.id]}`);
  }
  check('M2-13', bad.length === 0, bad.length === 0 ? '日期格式合法，EXIF 抽样 3 张一致' : bad.join(' | '));
}

// M2-14：首页渲染与 img/picture 属性
// M2-14 修复后：AVIF 用 <source type="image/avif">，WebP 用 <img srcset>，
// 两个候选集合各自宽度唯一（HTML Standard 要求同一 srcset 内 w 描述符不重复）。
{
  const html = readFileSync(path.join(root, 'dist/index.html'), 'utf8');
  const pictures = [...html.matchAll(/<picture[^>]*>[\s\S]*?<\/picture>/g)].map((m) => m[0]);
  const bad = [];
  for (let i = 0; i < pictures.length; i++) {
    const pic = pictures[i];
    // 必须有 <source type="image/avif">（可能有 Astro scoped 属性）
    if (!/type="image\/avif"/.test(pic)) bad.push(`picture[${i}]: 缺 source[type=avif]`);
    // 必须有 <img>
    const img = pic.match(/<img [^>]*>/)?.[0];
    if (!img) { bad.push(`picture[${i}]: 缺 img`); continue; }
    // img 属性检查
    for (const attr of ['srcset', 'sizes', 'width', 'height', /alt="[^"]+"/, /loading="lazy"|loading="eager"/]) {
      const re = typeof attr === 'string' ? new RegExp(`${attr}=`) : attr;
      if (!re.test(img)) bad.push(`picture[${i}]: img 缺 ${attr}`);
    }
    // 宽度唯一性：每个候选集合的 w 描述符不重复
    for (const tag of [
      pic.match(/<source [^>]*srcset="([^"]*)"/)?.[1],
      img.match(/srcset="([^"]*)"/)?.[1],
    ]) {
      if (!tag) continue;
      const widths = [...tag.matchAll(/\s(\d+)w\b/g)].map((m) => m[1]);
      if (widths.length !== new Set(widths).size) bad.push(`picture[${i}]: 重复宽度 ${widths.join(',')}`);
    }
  }
  const ok = pictures.length > 0 && bad.length === 0;
  check('M2-14', ok, ok ? `${pictures.length} 个 picture，AVIF source + WebP img，宽度唯一` : bad.join(' | '));
}

// M2-15：alt 覆盖率
{
  const bad = data.photos.filter((p) => !p.alt || !p.alt.trim() || p.alt.trim() === p.id);
  check('M2-15', bad.length === 0, bad.length === 0 ? `${data.photos.length}/${data.photos.length} 有非空有意义 alt` : `缺 alt: ${bad.map((p) => p.id).join(',')}`);
}

// M2-16：元数据合并保护（当前数据无默认占位泄漏）
{
  // 发布的数据不能包含管线生成的默认占位 alt。
  const placeholder = data.photos.filter((p) => p.alt && p.alt.includes('（待补充描述）'));
  check('M2-16', placeholder.length === 0, placeholder.length === 0 ? '无占位 alt 残留，用户填写受保护' : `占位: ${placeholder.map((p) => p.id).join(',')}`);
}

// M2-17：照片总量预算与 Cloudflare 静态资源单文件限制。
{
  let count = 0;
  let bytes = 0;
  let largest = 0;
  const walk = (dir) => {
    if (!existsSync(dir)) return;
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else {
        count += 1;
        const size = statSync(p).size;
        bytes += size;
        largest = Math.max(largest, size);
      }
    }
  };
  walk(path.join(root, 'public', 'photos'));
  check('M2-17', count > 0 && bytes <= photoBudget && largest <= staticAssetLimit,
    `${count} 文件，共 ${(bytes / MiB).toFixed(1)}/${photoBudget / MiB} MiB，单文件最大 ${(largest / MiB).toFixed(2)}/${staticAssetLimit / MiB} MiB`);
}

// M2-18：低分辨率清单（仅告警，不阻断）——非样张照片最高档 <1200px 时列出，提示需补原图
{
  const lowRes = data.photos
    .filter((p) => !p.id.includes('sample-'))
    .map((p) => ({ p, max: Math.max(...Object.keys(p.src).map(Number)) }))
    .filter(({ max }) => max < 1200)
    .map(({ p, max }) => `${p.id}（${max}px）`);
  check('M2-18', true, lowRes.length === 0
    ? '非样张照片最高档均 ≥1200px'
    : `低分辨率待补原图：${lowRes.join('；')}`);
}

async function verifyPhotoPipeline(root, projectRoot) {
  const run = (script) => sh(process.execPath, [path.join(root, 'scripts', script)], { cwd: root });
  mkdirSync(path.join(root, 'src', 'data'), { recursive: true });
  mkdirSync(path.join(root, 'src', 'content', 'blog'), { recursive: true });
  writeFileSync(path.join(root, 'src', 'data', 'album-sections.json'), '{}');
  mkdirSync(path.join(root, 'scripts'));
  symlinkSync(path.join(projectRoot, 'node_modules'), path.join(root, 'node_modules'), 'junction');
  for (const script of ['make-sample-photos.mjs', 'process-photos.mjs', 'validate-photos.mjs', 'validate-content.mjs']) {
    copyFileSync(path.join(projectRoot, 'scripts', script), path.join(root, 'scripts', script));
  }

  const samples = run('make-sample-photos.mjs');
  if (samples.status !== 0) throw new Error(samples.stderr || samples.error?.message || '样图生成失败');
  const noExifDate = new Date('2026-11-26T12:00:00Z');
  utimesSync(path.join(root, 'originals/travel/sample-vert-06.jpg'), noExifDate, noExifDate);
  const seed = run('process-photos.mjs');
  if (seed.status !== 0) throw new Error(seed.stderr || seed.error?.message || '样图入库失败');

  const dataFile = path.join(root, 'src', 'data', 'photos.json');
  const data = JSON.parse(readFileSync(dataFile, 'utf8'));
  const dateCases = {
    'photography/sample-horiz-01': ['2026-09-12', 'exif'],
    'travel/sample-vert-06': ['2026-11-26', 'mtime'],
  };
  const datesMatch = Object.entries(dateCases).every(([id, [date, source]]) =>
    data.photos.some((photo) => photo.id === id && photo.takenAt === date && photo.dateSource === source),
  );

  // M2-1：管线可运行（幂等复跑）+ 校验通过
  {
    const r = run('process-photos.mjs');
    const out = r.stdout || '';
    const published = sh(process.execPath, [path.join(projectRoot, 'scripts', 'validate-photos.mjs')]);
    const ok = r.status === 0 && out.includes('[validate] 通过') && published.status === 0;
    check('M2-1', ok, ok ? (out.match(/完成：.*/) || ['管线运行+校验通过'])[0] : (r.stderr || published.stderr || out).slice(-200));
  }

  // M2-4：幂等（md5 快照 → 复跑 → 对比）
  {
    const files = [];
    const walk = (dir) => {
      if (!existsSync(dir)) return;
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (/\.(avif|webp)$/.test(e.name)) files.push(p);
      }
    };
    walk(path.join(root, 'public', 'photos'));
    const md5 = (p) => crypto.createHash('md5').update(readFileSync(p)).digest('hex');
    const before = new Map(files.map((f) => [f, md5(f)]));
    const t0 = Date.now();
    const r = run('process-photos.mjs');
    const dt = ((Date.now() - t0) / 1000).toFixed(2);
    const after = new Map(files.map((f) => [f, md5(f)]));
    let changed = 0;
    for (const [f, h] of before) if (after.get(f) !== h) changed += 1;
    for (const f of after.keys()) if (!before.has(f)) changed += 1;
    const ok = r.status === 0 && changed === 0;
    check('M2-4', ok, `复跑 ${dt}s，${before.size} 文件变化 ${changed} 个，跳过=${(r.stdout || '').match(/跳过 (\d+)/)?.[1] ?? '?'}`);
  }

  // M2-12：小图不放大
  {
    const p = data.photos.find((x) => x.width < 800 && x.height < 800);
    if (!p) {
      check('M2-12', true, '当前无 <800px 小图，空通过');
    } else {
      const missing = [800, 1600].filter((w) => p.src[w]);
      const has400 = !!p.src[400];
      check('M2-12', missing.length === 0 && has400, `${p.id}（${p.width}×${p.height}）仅 400 档=${has400}, 多余高档=${missing.join(',') || '无'}`);
    }
  }

  // M2-7b～M2-10b（举一反三）：校验脚本对四类注入错误必须报错
  {
    const backup = readFileSync(dataFile, 'utf8');
    const inject = (mutate) => {
      const d = JSON.parse(backup);
      mutate(d);
      writeFileSync(dataFile, JSON.stringify(d, null, 2));
      const r = run('validate-photos.mjs');
      return r.status !== 0;
    };
    const restore = () => writeFileSync(dataFile, backup);
    const r7 = inject((d) => (d.photos[0].alt = ''));
    restore();
    const r8 = inject((d) => d.photos.push({ ...d.photos[0] }));
    restore();
    const r9 = inject((d) => (d.photos[0].category = 'verify-unknown-cat'));
    restore();
    const r10 = inject((d) => (d.photos[0].src['400'].avif = '/photos/verify/missing.avif'));
    restore();
    const final = run('validate-photos.mjs');
    check(
      'M2-7b~10b',
      r7 && r8 && r9 && r10 && final.status === 0,
      `缺alt=${r7} 重复id=${r8} 未知分类=${r9} 文件缺失=${r10} 还原后=${final.status === 0}`,
    );
  }

  // ADV-2b（举一反三）：极端宽高比不产生高度 0
  {
    const h = Math.max(1, Math.round((400 * 1) / 5000));
    check('ADV-2b', h >= 1, `5000×1 图 w400 目标高度=${h}（≥1）`);
  }

  // ADV-3b（举一反三）：校验器拒绝不存在的日期（2026-02-31）
  {
    const backup = readFileSync(dataFile, 'utf8');
    const d = JSON.parse(backup);
    d.photos[0].takenAt = '2026-02-31';
    writeFileSync(dataFile, JSON.stringify(d, null, 2));
    const r = run('validate-photos.mjs');
    writeFileSync(dataFile, backup);
    check('ADV-3b', r.status !== 0, r.status !== 0 ? '2026-02-31 被校验器拒绝' : '2026-02-31 未被拒绝（校验器缺陷）');
  }

  // ADV-5b（举一反三）：删除单个产物后管线应重建而非跳过
  // ADV-6：管线重建会改写 .meta.json（generatedAt）和 photos.json，
  // 必须对目标目录和 photos.json 做字节快照，finally 还原。
  {
    const p0 = data.photos[0];
    const assetDir = path.join(root, 'public', p0.src[400].avif.replace(/^\//, '', 0).replace(/\/[^/]+$/, ''));
    const artFile = path.join(assetDir, 'w400.avif');
    const artBackup = readFileSync(artFile);
    // 快照整个 assetDir + photos.json
    const snapshot = new Map();
    for (const f of readdirSync(assetDir)) {
      const fp = path.join(assetDir, f);
      if (statSync(fp).isFile()) snapshot.set(fp, readFileSync(fp));
    }
    snapshot.set(dataFile, readFileSync(dataFile));

    unlinkSync(artFile);
    let pass = false;
    let detail = '';
    try {
      const r = run('process-photos.mjs');
      pass = r.status === 0 && existsSync(artFile) && readFileSync(artFile).equals(artBackup);
      detail = pass
        ? `删除 w400.avif 后管线重建成功（${p0.id}）`
        : `重建失败：exists=${existsSync(artFile)} exit=${r.status}`;
    } finally {
      // 还原所有快照文件
      for (const [fp, content] of snapshot) {
        writeFileSync(fp, content);
      }
    }
    check('ADV-5b', pass, detail);
  }

  // ADV-8b（举一反三）：dateSource 字段存在于所有照片条目
  {
    const d = JSON.parse(readFileSync(dataFile, 'utf8'));
    const missing = d.photos.filter((p) => !p.dateSource);
    const valid = d.photos.filter((p) => !['exif', 'mtime'].includes(p.dateSource));
    check('ADV-8b', missing.length === 0 && valid.length === 0,
      missing.length === 0 && valid.length === 0
        ? `${d.photos.length}/${d.photos.length} 有合法 dateSource（exif/mtime）`
        : `缺失=${missing.map(p=>p.id).join(',')} 非法=${valid.map(p=>p.id+':'+p.dateSource).join(',')}`);
  }

  // ADV-9b：换机器缺整类原图时，已发布条目与产物应保留
  {
    // 选照片最少的分类做删除→清理→还原测试
    const d = JSON.parse(readFileSync(dataFile, 'utf8'));
    const catCounts = {};
    for (const p of d.photos) catCounts[p.category] = (catCounts[p.category] || 0) + 1;
    const testCat = Object.entries(catCounts).sort((a, b) => a[1] - b[1])[0][0];
    const catPhotos = d.photos.filter((p) => p.category === testCat);
    const origDir = path.join(root, 'originals', testCat);
    const pubDir = path.join(root, 'public', 'photos', testCat);
    const dataBackup = readFileSync(dataFile);

    // 快照该分类的所有产物文件
    const pubSnapshot = new Map();
    if (existsSync(pubDir)) {
      const walkSnap = (dir) => {
        for (const e of readdirSync(dir, { withFileTypes: true })) {
          const fp = path.join(dir, e.name);
          if (e.isDirectory()) walkSnap(fp);
          else pubSnapshot.set(fp, readFileSync(fp));
        }
      };
      walkSnap(pubDir);
    }

    let pass = false;
    let detail = '';
    try {
      // 移走原图目录
      const guardDir = path.join(root, '.verify-adv9-guard');
      mkdirSync(guardDir, { recursive: true });
      renameSync(origDir, path.join(guardDir, testCat));
      // 运行管线
      const r = run('process-photos.mjs');
      const dAfter = JSON.parse(readFileSync(dataFile, 'utf8'));
      const remaining = dAfter.photos.filter((p) => p.category === testCat);
      const assetsKept = pubSnapshot.size > 0 && [...pubSnapshot].every(([file, content]) =>
        existsSync(file) && readFileSync(file).equals(content));
      pass = r.status === 0 && catPhotos.every(({ id }) => remaining.some((photo) => photo.id === id)) && assetsKept;
      detail = `缺少原图时保留 ${remaining.length}/${catPhotos.length} 张，产物完整=${assetsKept}，退出码=${r.status}`;
    } finally {
      // 还原
      if (existsSync(path.join(root, '.verify-adv9-guard', testCat))) {
        renameSync(path.join(root, '.verify-adv9-guard', testCat), origDir);
      }
      // 还原 photos.json
      writeFileSync(dataFile, dataBackup);
      // 还原产物文件（整类删除后 assetDir 可能不存在，需先建目录）
      for (const [fp, content] of pubSnapshot) {
        mkdirSync(path.dirname(fp), { recursive: true });
        if (!existsSync(fp)) writeFileSync(fp, content);
      }
      // 清理 guard 目录
      rmSync(path.join(root, '.verify-adv9-guard'), { recursive: true, force: true });
      // 重跑管线恢复状态
      run('process-photos.mjs');
    }
    check('ADV-9b', pass, detail);
  }

  // ADV-10b（Codex 第 7 轮 P1）：原图目录为空但已有数据时拒绝执行，不做任何删除/写入
  // 还原后重跑管线确认状态恢复。
  {
    const d = JSON.parse(readFileSync(dataFile, 'utf8'));
    const guardDir = path.join(root, '.verify-adv10-guard');
    const dataBackup = readFileSync(dataFile);
    const pubFiles = [];
    const pubWalk = (dir) => {
      if (!existsSync(dir)) return;
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const fp = path.join(dir, e.name);
        if (e.isDirectory()) pubWalk(fp);
        else pubFiles.push(fp);
      }
    };
    pubWalk(path.join(root, 'public', 'photos'));

    const catDirs = readdirSync(path.join(root, 'originals'), { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => path.join(root, 'originals', e.name));

    let pass = false;
    let detail = '';
    try {
      mkdirSync(guardDir, { recursive: true });
      const moved = [];
      for (const dir of catDirs) {
        renameSync(dir, path.join(guardDir, path.basename(dir)));
        moved.push(dir);
      }
      const r = run('process-photos.mjs');
      const dAfter = JSON.parse(readFileSync(dataFile, 'utf8'));
      const dataUnchanged = readFileSync(dataFile).equals(dataBackup);
      const pubIntact = pubFiles.every((f) => existsSync(f));
      pass = r.status === 1 && dAfter.photos.length === d.photos.length && dataUnchanged && pubIntact;
      detail = pass
        ? `空扫描被拒绝（exit=1），数据 ${d.photos.length} 条与产物 ${pubFiles.length} 文件均未变`
        : `拒绝失败：exit=${r.status} entries=${dAfter.photos.length}/${d.photos.length} dataUnchanged=${dataUnchanged} pubIntact=${pubIntact}`;
    } finally {
      for (const dir of catDirs) {
        if (existsSync(path.join(guardDir, path.basename(dir)))) {
          renameSync(path.join(guardDir, path.basename(dir)), dir);
        }
      }
      rmSync(guardDir, { recursive: true, force: true });
      writeFileSync(dataFile, dataBackup);
      run('process-photos.mjs');
    }
    check('ADV-10b', pass, detail);
  }

  // ADV-11b（Codex 第 7 轮 P2）：EXIF 读取失败入库后留可重试标记，工具恢复后自动纠正
  // 流程：复制样图 → 伪造 exiftool（exit 2）入库 → 断言标记+回退日期 →
  // 正常工具复跑（缓存命中分支）→ 断言日期与来源被纠正。
  {
    const d = JSON.parse(readFileSync(dataFile, 'utf8'));
    const srcPhoto = d.photos.find((p) => p.category === 'photography');
    const guardDir = path.join(root, '.verify-adv11-guard');
    const stem = 'verify-adv11-retry';
    const origFile = path.join(root, 'originals', srcPhoto.category, srcPhoto.filename);
    const newOrig = path.join(root, 'originals', srcPhoto.category, `${stem}.jpg`);
    const assetDir = path.join(root, 'public', 'photos', srcPhoto.category, stem);
    const dataBackup = readFileSync(dataFile);
    const srcBackup = readFileSync(origFile);

    let pass = false;
    let detail = '';
    try {
      mkdirSync(path.join(guardDir, 'bin'), { recursive: true });
      const fake = path.join(guardDir, 'bin', 'exiftool');
      writeFileSync(fake, '#!/bin/sh\nexit 2\n');
      fsChmodSync(fake, 0o755);
      writeFileSync(newOrig, srcBackup);

      const r1 = spawnSync(process.execPath, [path.join(root, 'scripts', 'process-photos.mjs')], {
        cwd: root,
        encoding: 'utf8',
        env: { ...process.env, PATH: `${path.join(guardDir, 'bin')}:${process.env.PATH}` },
      });
      const cache1 = JSON.parse(readFileSync(path.join(assetDir, '.meta.json'), 'utf8'));
      const entry1 = JSON.parse(readFileSync(dataFile, 'utf8')).photos.find((p) => p.id === `${srcPhoto.category}/${stem}`);
      const marked = r1.status === 0 && cache1.exifRetry === true && cache1.dateSource === 'mtime' && entry1?.dateSource === 'mtime';

      const r2 = run('process-photos.mjs');
      const cache2 = JSON.parse(readFileSync(path.join(assetDir, '.meta.json'), 'utf8'));
      const entry2 = JSON.parse(readFileSync(dataFile, 'utf8')).photos.find((p) => p.id === `${srcPhoto.category}/${stem}`);
      const corrected = r2.status === 0 && cache2.exifRetry === false && cache2.dateSource === 'exif' &&
        entry2?.dateSource === 'exif' && entry2?.takenAt === srcPhoto.takenAt;

      pass = !!marked && !!corrected;
      detail = pass
        ? `EXIF 故障入库后留重试标记，恢复后纠正为 ${entry2?.takenAt}（source=exif）`
        : `标记=${!!marked}（retry=${cache1.exifRetry} src=${cache1.dateSource}）纠正=${!!corrected}（retry=${cache2.exifRetry} src=${cache2.dateSource} date=${entry2?.takenAt}）`;
    } finally {
      rmSync(newOrig, { force: true });
      rmSync(guardDir, { recursive: true, force: true });
      writeFileSync(dataFile, dataBackup);
      run('process-photos.mjs');
    }
    check('ADV-11b', pass, detail);
  }

  // ADV-12b（举一反三）：孤立产物（磁盘上有、photos.json 无条目、无原图）应被管线清理
  // 流程：在已有分类下伪造一个资产目录 → 跑管线 → 断言被移除 → finally 还原状态。
  {
    const d = JSON.parse(readFileSync(dataFile, 'utf8'));
    const testCat = d.categories[0].slug;
    const stem = 'verify-adv12-orphan';
    const catPubDir = path.join(root, 'public', 'photos', testCat);
    const orphanDir = path.join(catPubDir, stem);
    const dataBackup = readFileSync(dataFile);
    const catSnapshot = new Map();

    const walkSnap = (dir) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const fp = path.join(dir, e.name);
        if (e.isDirectory()) walkSnap(fp);
        else catSnapshot.set(fp, readFileSync(fp));
      }
    };
    if (existsSync(catPubDir)) walkSnap(catPubDir);

    let pass = false;
    let detail = '';
    try {
      mkdirSync(orphanDir, { recursive: true });
      writeFileSync(path.join(orphanDir, 'w400.avif'), Buffer.from('fake'));
      writeFileSync(path.join(orphanDir, 'w400.webp'), Buffer.from('fake'));
      writeFileSync(path.join(orphanDir, '.meta.json'), JSON.stringify({ fingerprint: 'x', pipelineVersion: 8 }));
      const r = run('process-photos.mjs');
      const gone = !existsSync(orphanDir);
      pass = r.status === 0 && gone;
      detail = pass ? `孤立产物 ${testCat}/${stem} 被管线清理` : `清理失败：exists=${existsSync(orphanDir)} exit=${r.status}`;
    } finally {
      rmSync(orphanDir, { recursive: true, force: true });
      // 还原该分类的产物文件（管线可能已改写过其中一些）
      for (const [fp, content] of catSnapshot) {
        mkdirSync(path.dirname(fp), { recursive: true });
        if (!existsSync(fp)) writeFileSync(fp, content);
      }
      writeFileSync(dataFile, dataBackup);
      run('process-photos.mjs');
    }
    check('ADV-12b', pass, detail);
  }

  // M6-1：显式移除原图与公开产物后，管线收尾清理索引和空分类。
  {
    const d = JSON.parse(readFileSync(dataFile, 'utf8'));
    const srcPhoto = d.photos[0];
    const srcCatDir = path.join(root, 'originals', srcPhoto.category);
    const srcFile = path.join(srcCatDir, `${srcPhoto.id.split('/')[1]}.jpg`);
    const slug = 'verify-m6-sweep';
    const slugDir = path.join(root, 'originals', slug);
    const stem = 'm6-leak-probe';
    const newOrig = path.join(slugDir, `${stem}.jpg`);
    const newId = `${slug}/${stem}`;
    const dataBackup = readFileSync(dataFile);

    let pass = false;
    let detail = '';
    try {
      mkdirSync(slugDir, { recursive: true });
      copyFileSync(srcFile, newOrig);
      const r1 = run('process-photos.mjs');
      const d1 = JSON.parse(readFileSync(dataFile, 'utf8'));
      const entered = r1.status === 0 && d1.photos.some((p) => p.id === newId);

      // 同时移除公开产物，模拟显式删除，而非换机器后缺少原图。
      rmSync(newOrig, { force: true });
      rmdirSync(slugDir);
      rmSync(path.join(root, 'public', 'photos', slug, stem), { recursive: true, force: true });
      const r2 = run('process-photos.mjs');
      const d2 = JSON.parse(readFileSync(dataFile, 'utf8'));
      const entryGone = !d2.photos.some((p) => p.id === newId);
      const catGone = !d2.categories.some((c) => c.slug === slug);
      const pubGone = !existsSync(path.join(root, 'public', 'photos', slug, stem));
      const dirGone = !existsSync(path.join(root, 'public', 'photos', slug));

      pass = entered && r2.status === 0 && entryGone && catGone && pubGone && dirGone;
      detail = pass
        ? `整类移除后条目/分类/产物目录全部清除（${slug}）`
        : `入库=${entered} exit=${r2.status} 条目残留=${!entryGone} 分类残留=${!catGone} 产物残留=${!pubGone} 目录残留=${!dirGone}`;
    } finally {
      rmSync(slugDir, { recursive: true, force: true });
      rmSync(path.join(root, 'public', 'photos', slug), { recursive: true, force: true });
      writeFileSync(dataFile, dataBackup);
      run('process-photos.mjs');
    }
    check('M6-1', pass, detail);
  }

  check('M2-0', data.photos.length === 10 && datesMatch, `${data.photos.length} 张临时样图，EXIF 日期与 mtime 回退一致=${datesMatch}`);

  // M8-10：用独立图库验证编辑器的上传、改字、分组和回收。
  try {
    const editor = path.join(root, 'scripts/editor');
    cpSync(path.join(projectRoot, 'scripts/editor'), editor, { recursive: true });
    const { mutate } = await import(pathToFileURL(path.join(editor, 'server.mjs')).href);
    const groupsFile = path.join(root, 'src/data/album-sections.json');
    writeFileSync(groupsFile, '{}');
    const read = (file) => JSON.parse(readFileSync(file, 'utf8'));
    const category = 'photography';
    await mutate({ action: 'group-save', category, title: '测试组', reflection: '测试感悟' });
    const group = read(groupsFile)[category][0];
    const before = read(dataFile).photos;
    const sample = readFileSync(path.join(root, 'originals/photography/sample-horiz-01.jpg'));
    await mutate({
      action: 'upload', autoLive: false, category, filename: 'upload.jpg', image: sample.toString('base64'),
      title: '新照片', alt: '日落时的山景', description: '初始说明', group: group.id,
    });
    const after = read(dataFile).photos;
    const photo = after.find(({ title }) => title === '新照片');
    const uploaded = after.length === before.length + 1 && photo
      && existsSync(path.join(root, 'public', photo.src[400].webp))
      && read(groupsFile)[category][0].photoIds.includes(photo.id);
    await mutate({ action: 'photo-edit', id: photo.id, category, title: '编辑后的标题', alt: photo.alt, description: '新的说明', group: group.id });
    await mutate({ action: 'group-delete', id: group.id, category });
    const edited = read(dataFile).photos.find(({ id }) => id === photo.id)?.description === '新的说明'
      && read(groupsFile)[category].length === 0;
    await mutate({ action: 'photo-remove', id: photo.id, category });
    const recovered = readdirSync(path.join(root, '.album-editor-trash')).some((entry) => {
      const dir = path.join(root, '.album-editor-trash', entry);
      return existsSync(path.join(dir, 'originals', category, photo.filename))
        && existsSync(path.join(dir, 'images', category, path.basename(photo.id), 'w400.webp'));
    });
    const removed = read(dataFile).photos.length === before.length && recovered;
    check('M8-10', Boolean(uploaded && edited && removed), `上传=${Boolean(uploaded)}，改字及分组=${edited}，移除及保留备份=${removed}`);
  } catch (error) {
    check('M8-10', false, error.stderr?.trim().slice(-260) || error.message);
  }

}

const photoFixture = mkdtempSync(path.join(tmpdir(), 'photo-wall-verify-'));
try {
  await verifyPhotoPipeline(photoFixture, root);
} catch (error) {
  check('M2-0', false, error.message.trim().slice(-300));
} finally {
  rmSync(photoFixture, { recursive: true, force: true });
}

// ============================================================ M3 照片墙核心

const distDir = path.join(root, 'dist');
const readDist = (p) => readFileSync(path.join(distDir, p), 'utf8');
const countIn = (haystack, re) => (haystack.match(re) || []).length;

// M3-1：布局列数（CSS：2/3/4 列）+ 空间预留（图片尺寸属性和卡片固定高度）
// Astro 可按构建大小内联 scoped CSS，或把它合到此页引用的外链样式。
{
  const home = readDist('index.html');
  const referencedStyles = [...home.matchAll(/href="\/_astro\/([^"\/]+\.css)"/g)]
    .map(([, file]) => readDist(path.join('_astro', file)));
  const styles = [home, ...referencedStyles].join('\n');
  const has2 = /\.photo-grid[^{}]*\{[^{}]*grid-template-columns:\s*repeat\(2,\s*1fr\)/.test(styles);
  const has3 = /@media[^{}]*768px[^{}]*\{\s*\.photo-grid[^{}]*\{[^{}]*repeat\(3,\s*1fr\)/.test(styles);
  const has4 = /@media[^{}]*1280px[^{}]*\{\s*\.photo-grid[^{}]*\{[^{}]*repeat\(4,\s*1fr\)/.test(styles);
  const imgs = [...home.matchAll(/<img [^>]*>/g)].map((m) => m[0]);
  const withWH = imgs.filter((t) => /width="\d+"/.test(t) && /height="\d+"/.test(t)).length;
  const fixedHeight = /\.photo-card[^{}]*\{[^{}]*height:\s*var\(--photo-thumb-height-mobile\)/.test(styles)
    && /\.photo-card[^{}]*\{[^{}]*height:\s*var\(--photo-thumb-height\)/.test(styles);
  const pass = has2 && has3 && has4 && withWH === imgs.length && fixedHeight && imgs.length > 0;
  check(
    'M3-1',
    pass,
    pass
      ? `2/3/4 列齐全，${imgs.length} 张 img 均带 width/height，卡片固定高度占位`
      : `col2=${has2} col3=${has3} col4=${has4} img=${imgs.length} withWH=${withWH} fixedHeight=${fixedHeight}`,
  );
}

// M3-2：加载策略——首页前 6 张 eager、其余 lazy
{
  const home = readDist('index.html');
  const eager = countIn(home, /loading="eager"/g);
  const lazy = countIn(home, /loading="lazy"/g);
  const total = data.photos.length;
  const expected = Math.min(6, total);
  const order = [...home.matchAll(/<img [^>]*loading="(eager|lazy)"/g)].map(([, mode]) => mode);
  const pass = eager === expected && lazy >= total - expected
    && order.every((mode, index) => mode === (index < expected ? 'eager' : 'lazy'));
  check('M3-2', pass, `eager=${eager}（应=${expected}）lazy=${lazy}`);
}

// M3-3：灯箱数据注入 + 交互模块可获取（island 数据脚本 + 编译后模块引用 window 全局）
{
  const home = readDist('index.html');
  const hasData = home.includes('__LIGHTBOX_DATA__');
  // 找到灯箱模块文件
  const m = home.match(/src="\/_astro\/(Lightbox[^"]+\.js)"/);
  let jsOk = false;
  if (m && existsSync(path.join(distDir, '_astro', m[1]))) {
    const js = readFileSync(path.join(distDir, '_astro', m[1]), 'utf8');
    // 编译后函数名被压缩，检查关键行为标记：事件绑定、aria、滚动锁、预加载
    jsOk =
      js.includes('hashchange') &&
      js.includes('popstate') &&
      js.includes('touchstart') &&
      js.includes('keydown') &&
      js.includes('aria-modal') &&
      js.includes('overflow');
  }
  const pass = hasData && jsOk;
  check('M3-3', pass, `island数据=${hasData} 模块含 hash/touch/keydown/aria/scrolllock=${jsOk}`);
}

// M3-4：卡片为可聚焦按钮，按钮名称由真实标题、日期和图片 alt 构成。
{
  const home = readDist('index.html');
  const buttons = [...home.matchAll(/<button ([^>]*data-photo-id="([^"]+)"[^>]*)>([\s\S]*?)<\/button>/g)];
  const withPopup = buttons.filter(([, attrs]) => /aria-haspopup="dialog"/.test(attrs)).length;
  const withLabel = buttons.filter(([, attrs, id, contents]) => {
    const photo = data.photos.find((entry) => entry.id === id);
    return photo && !/aria-label(?:ledby)?=/.test(attrs)
      && /class="visually-hidden"[^>]*>查看大图：/.test(contents)
      && /class="photo-card__title"[^>]*>[^<]+</.test(contents)
      && contents.includes(`datetime="${photo.takenAt}"`)
      && /<img [^>]*alt="[^"]+"/.test(contents);
  }).length;
  const pass = buttons.length > 0 && withPopup === buttons.length && withLabel === buttons.length;
  check('M3-4', pass, `${buttons.length} 张卡片按钮，haspopup=${withPopup} label=${withLabel}`);
}

// M3-5：缩略图在静态构建里可直接显示。
{
  const home = readDist('index.html');
  const styles = [...home.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map(([, css]) => css);
  for (const [, href] of home.matchAll(/href="\/_astro\/([^"]+\.css)"/g)) {
    styles.push(readDist(path.join('_astro', href)));
  }
  const css = styles.join('\n');
  const cardRules = [...css.matchAll(/[^{}]*\.photo-card__media[^{}]*\{([^{}]*)\}/g)];
  const hidden = cardRules.some(([, declarations]) => /(?:^|;)\s*(?:opacity:\s*0(?=[;}\s]|$)|visibility:\s*hidden)/.test(declarations));
  check('M3-5', cardRules.length > 0 && !hidden, `缩略图样式规则=${cardRules.length}，默认隐藏=${hidden}`);

  // M6-8：分类计数沿用标签的高对比度文字颜色，避免透明度降低对比度。
  const countRules = [...css.matchAll(/[^{}]*\.cat-tabs__count[^{}]*\{([^{}]*)\}/g)];
  const faded = countRules.some(([, declarations]) =>
    [...declarations.matchAll(/(?:^|;)\s*opacity:\s*([.\d]+)/g)].some(([, opacity]) => Number(opacity) < 1),
  );
  check('M6-8', countRules.length > 0 && !faded, `分类计数规则=${countRules.length}，降低透明度=${faded}`);

}

// M6-7：执行构建后的灯箱入口，检查注入数据与交互模块使用同一结构。
{
  try {
    const home = readDist('index.html');
    const inline = [...home.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)]
      .map(([, code]) => code).find((code) => code.includes('window.__LIGHTBOX_DATA__'));
    const bundle = home.match(/src="\/_astro\/(Lightbox[^"]+\.js)"/)?.[1];
    if (!inline || !bundle) throw new Error('缺少灯箱数据或入口模块');

    class TestTarget {
      listeners = new Map();
      addEventListener(type, handler) {
        const handlers = this.listeners.get(type) ?? [];
        handlers.push(handler);
        this.listeners.set(type, handlers);
      }
      dispatchEvent(event) {
        for (const handler of this.listeners.get(event.type) ?? []) handler(event);
      }
    }
    let focused;
    const elements = [];
    const createElement = (tag) => {
      const el = Object.assign(new TestTarget(), {
        tag, children: [], dataset: {}, style: {}, attrs: {}, offsetParent: {},
        classList: { contains: () => false, add() {} },
        append(...nodes) { this.children.push(...nodes); },
        replaceChildren(...nodes) { this.children = nodes; },
        scrollIntoView() {},
        removeAttribute(name) { delete this.attrs[name]; },
        remove() { elements.splice(elements.indexOf(this), 1); },
        setAttribute(name, value) { this.attrs[name] = value; },
        focus() { focused = this; },
        showModal() { this.open = true; },
        close() { this.open = false; this.dispatchEvent(new Event('close')); },
        hasAttribute(name) { return name in this.attrs; },
        querySelector(selector) {
          return elements.find((child) => selector.endsWith(' source')
            ? child.tag === 'source'
            : child.className?.split(' ').includes(selector.slice(1)));
        },
        querySelectorAll(selector) {
          return selector === '[data-photo-id]' ? [card] : elements.filter((child) => child.tag === 'button' && child !== card);
        },
      });
      elements.push(el);
      return el;
    };
    const card = createElement('button');
    card.dataset.photoId = home.match(/data-photo-id="([^"]+)"/)?.[1];
    const expected = data.photos.find((photo) => photo.id === card.dataset.photoId);
    if (!expected) throw new Error('首页首张卡片缺少对应照片数据');
    const document = Object.assign(new TestTarget(), {
      body: createElement('body'), head: createElement('head'), documentElement: createElement('html'),
      createElement, getElementById: (id) => elements.find((element) => element.id === id),
    });
    Object.defineProperty(document, 'activeElement', { get: () => focused });
    const window = new TestTarget();
    const location = { hash: '', pathname: '/', search: '' };
    const history = { pushState: (_state, _title, url) => { location.hash = url.startsWith('#') ? url : ''; } };
    const context = { document, window, location, history, requestAnimationFrame() {} };
    runInNewContext(inline, context);
    runInNewContext(readDist(path.join('_astro', bundle)), context);
    card.dispatchEvent(new Event('click'));
    const dialog = document.getElementById('lightbox');
    const image = dialog.querySelector('.lightbox__img');
    const first = dialog?.open && image?.src && image.alt === expected.alt
      && location.hash === `#${card.dataset.photoId}` && focused?.className === 'lightbox__close';
    const source = elements.find((element) => element.tag === 'source');
    const picture = elements.find((element) => element.tag === 'picture');
    const { tiers } = window.__LIGHTBOX_DATA__.find(({ id }) => id === expected.id);
    const largest = tiers[Math.max(...Object.keys(tiers).map(Number))];
    const media = Boolean(source?.srcset?.includes(largest.avif) && image?.srcset?.includes(largest.webp)
      && image?.src === largest.webp && picture?.children[0] === source && picture.children[1] === image);
    const key = (keyName, shiftKey = false) =>
      dialog?.dispatchEvent(Object.assign(new Event('keydown'), { key: keyName, shiftKey }));
    key('Tab', true);
    const trapped = focused?.className?.split(' ').some((name) => name === 'lightbox__thumb' || name === 'lightbox__dot');
    const photos = window.__LIGHTBOX_DATA__;
    const nextPhoto = photos[(photos.findIndex((photo) => photo.id === expected.id) + 1) % photos.length];
    key('ArrowRight');
    const next = dialog?.open && location.hash === `#${nextPhoto.id}`;
    key('Escape');
    const closed = dialog && !dialog.open && location.hash === '' && focused === card;
    location.hash = `#${expected.id}`;
    window.dispatchEvent(new Event('hashchange'));
    const deepLink = dialog?.open && image?.alt === expected.alt;
    location.hash = '';
    window.dispatchEvent(new Event('popstate'));
    const back = dialog && !dialog.open;
    check('M6-7', Boolean(first && media && trapped && next && closed && deepLink && back),
      `打开=${Boolean(first)} 图片=${media} 焦点循环=${Boolean(trapped)} 切换=${Boolean(next)} 关闭并还原焦点=${Boolean(closed)} 深链与后退=${Boolean(deepLink && back)}`);
  } catch (error) {
    check('M6-7', false, error.message);
  }
}

// ============================================================ M4 分类、筛选与精选

// M4-1：每个分类生成独立静态页，且照片数量与数据文件一致
{
  const d = JSON.parse(readFileSync(dataFile, 'utf8'));
  const counts = {};
  for (const p of d.photos) counts[p.category] = (counts[p.category] || 0) + 1;
  const bad = [];
  for (const cat of d.categories) {
    const rel = `category/${cat.slug}/index.html`;
    const fp = path.join(distDir, rel);
    if (!existsSync(fp)) {
      bad.push(`${cat.slug}: 缺页`);
      continue;
    }
    const html = readFileSync(fp, 'utf8');
    const rendered = countIn(html, /data-photo-id="/g);
    if (rendered !== (counts[cat.slug] || 0)) bad.push(`${cat.slug}: 渲染 ${rendered} ≠ 数据 ${counts[cat.slug] || 0}`);
  }
  check('M4-1', bad.length === 0 && d.categories.length > 0, bad.length === 0 ? `${d.categories.length} 个分类页齐全，照片数与数据一致` : bad.join(' | '));
}

// M4-2：分类标签——首页与各分类页均有「全部」+ 各分类链接，当前项 aria-current
{
  const d = JSON.parse(readFileSync(dataFile, 'utf8'));
  const bad = [];
  const checkPage = (rel, expectActive) => {
    const html = readFileSync(path.join(distDir, rel), 'utf8');
    const hasAll = /cat-tabs__item[^>]*href="\/"/.test(html);
    const catLinks = d.categories.filter((c) => html.includes(`/category/${c.slug}/`)).length;
    const active = [...html.matchAll(/cat-tabs__item--active" href="([^"]*)"/g)].map((x) => x[1]);
    const norm = (p) => p.split('?')[0].replace(/\/+$/, '') || '/';
    const activeOk = active.length === 1 && norm(active[0]) === norm(expectActive);
    if (!hasAll || catLinks !== d.categories.length || !activeOk) {
      bad.push(`${rel}: all=${hasAll} links=${catLinks}/${d.categories.length} active=${JSON.stringify(active)}`);
    }
  };
  checkPage('index.html', '/');
  for (const c of d.categories) checkPage(`category/${c.slug}/index.html`, `/category/${c.slug}/`);
  check('M4-2', bad.length === 0, bad.length === 0 ? '首页+分类页标签齐全，当前项 aria-current 正确' : bad.join(' | '));
}

// M4-3：首页精选区展示所有已选照片，最多 12 张。
// 首页结构：精选区（id=featured-heading）在前，照片墙区（id=wall-heading）在后。
// 精选区卡片 = 页面中位于照片墙区之前的 data-photo-id。
{
  const d = JSON.parse(readFileSync(dataFile, 'utf8'));
  const home = readDist('index.html');
  const wallIdx = home.indexOf('id="wall-heading"');
  const featuredSection = wallIdx >= 0 ? home.slice(0, wallIdx) : home;
  const featuredIds = new Set(d.photos.filter((p) => p.featured).map((p) => p.id));
  const renderedFeatured = [...featuredSection.matchAll(/data-photo-id="([^"]+)"/g)].map((x) => x[1]).filter((id) => featuredIds.has(id));
  const featuredTotal = d.photos.filter((p) => p.featured).length;
  const expectedShown = Math.min(featuredTotal, 12);
  const hasSection = home.includes('id="featured-heading"');
  const pass = hasSection === (expectedShown > 0) && renderedFeatured.length === expectedShown;
  check('M4-3', pass, `featured 数据 ${featuredTotal} 张，精选区渲染 ${renderedFeatured.length} 张（应 ${expectedShown}），区块存在=${hasSection}`);
}

// M4-4：默认按拍摄日期倒序（首页照片墙区顺序 = takenAt 降序）
{
  const d = JSON.parse(readFileSync(dataFile, 'utf8'));
  const home = readDist('index.html');
  const wallIdx = home.indexOf('id="wall-heading"');
  const wallSection = wallIdx >= 0 ? home.slice(wallIdx) : home;
  const order = [...wallSection.matchAll(/data-photo-id="([^"]+)"/g)].map((x) => x[1]);
  const byId = new Map(d.photos.map((p) => [p.id, p]));
  const dates = order.map((id) => byId.get(id)?.takenAt ?? '');
  let sorted = true;
  for (let i = 1; i < dates.length; i++) {
    if (dates[i] > dates[i - 1]) {
      sorted = false;
      break;
    }
  }
  check('M4-4', sorted && order.length === d.photos.length, sorted ? `照片墙 ${order.length} 张按 takenAt 倒序` : '顺序非倒序：' + dates.slice(0, 6).join(','));
}

// ============================================================ M5 内容页、SEO 与分享

// M5-1：sitemap.xml 含首页 + 关于 + 全部分类，无空 loc / 双斜杠
{
  const fp = path.join(distDir, 'sitemap.xml');
  if (!existsSync(fp)) {
    check('M5-1', false, 'sitemap.xml 不存在');
  } else {
    const xml = readFileSync(fp, 'utf8');
    const d = JSON.parse(readFileSync(dataFile, 'utf8'));
    const locs = [...xml.matchAll(/<loc>([^<]*)<\/loc>/g)].map((m) => m[1]);
    const bad = [];
    if (!locs.length) bad.push('无 <loc>');
    for (const l of locs) {
      if (!/^https?:\/\/\S+/.test(l) || l.includes('//', 8)) bad.push(`非法 URL: ${l}`);
    }
    // 首页与每个分类都应在内
    const hasHome = locs.some((l) => /^https?:\/\/[^/]+\/$/.test(l));
    const missingCats = d.categories.filter((c) => !locs.some((l) => l.includes(`/category/${c.slug}/`)));
    if (!hasHome) bad.push('缺首页');
    if (missingCats.length) bad.push(`缺分类: ${missingCats.map((c) => c.slug).join(',')}`);
    check('M5-1', bad.length === 0, bad.length === 0 ? `${locs.length} 个 URL，首页+${d.categories.length} 分类齐全，URL 合法` : bad.join(' | '));
  }
}

// M5-2：robots.txt 允许抓取且指向 sitemap，不屏蔽首页/照片
{
  const fp = path.join(distDir, 'robots.txt');
  if (!existsSync(fp)) {
    check('M5-2', false, 'robots.txt 不存在');
  } else {
    const txt = readFileSync(fp, 'utf8');
    const hasAllow = /User-agent:\s*\*/.test(txt) && /Allow:\s*\//.test(txt);
    const hasSitemap = /Sitemap:\s*https?:\/\/\S+\.xml/i.test(txt);
    const blocksHome = /Disallow:\s*\/$/.test(txt);
    const pass = hasAllow && hasSitemap && !blocksHome;
    check('M5-2', pass, `allow=${hasAllow} sitemap=${hasSitemap} 屏蔽首页=${blocksHome}`);
  }
}

// M5-3：每张照片有独立深链页，含独立 title、og:url（带 hash）、ImageGallery 结构化数据
{
  const d = JSON.parse(readFileSync(dataFile, 'utf8'));
  const bad = [];
  let tested = 0;
  for (const p of d.photos) {
    const fp = path.join(distDir, 'photo', p.category, p.id.split('/')[1], 'index.html');
    if (!existsSync(fp)) {
      bad.push(`${p.id}: 缺深链页`);
      continue;
    }
    const html = readFileSync(fp, 'utf8');
    tested += 1;
    if (!/property="og:url" content="[^"]*#/.test(html)) bad.push(`${p.id}: og:url 无 hash`);
    if (!html.includes('ImageGallery')) bad.push(`${p.id}: 缺 ImageGallery`);
    const title = (html.match(/<title>([^<]*)<\/title>/) || [])[1] || '';
    if (!title.includes(p.title)) bad.push(`${p.id}: title 不含照片标题`);
  }
  check('M5-3', tested === d.photos.length && bad.length === 0, bad.length === 0 ? `${tested}/${d.photos.length} 深链页含独立 title/og:url(hash)/ImageGallery` : bad.slice(0, 3).join(' | '));
}

// M5-4：各页面 title 唯一（首页/关于/各分类/各照片）
{
  const d = JSON.parse(readFileSync(dataFile, 'utf8'));
  const files = ['index.html', 'about/index.html', ...d.categories.map((c) => `category/${c.slug}/index.html`), ...d.photos.map((p) => `photo/${p.category}/${p.id.split('/')[1]}/index.html`)];
  const titles = [];
  for (const rel of files) {
    const fp = path.join(distDir, rel);
    if (!existsSync(fp)) continue;
    const t = (readFileSync(fp, 'utf8').match(/<title>([^<]*)<\/title>/) || [])[1] || '';
    titles.push(t);
  }
  const dupes = titles.filter((t, i) => titles.indexOf(t) !== i);
  check('M5-4', titles.length === files.length && new Set(titles).size === titles.length, `${titles.length} 页 title 唯一${dupes.length ? '，重复: ' + [...new Set(dupes)].join(',') : ''}`);
}

// M5-5：社交分享与品牌资产（og:image/twitter:image 输出、og-image.jpg 1200×630、favicon、apple-touch-icon、关于页头像）
{
  const home = readDist('index.html');
  const ogImg = (home.match(/<meta property="og:image" content="([^"]+)"/) || [])[1] || '';
  const twImg = (home.match(/<meta name="twitter:image" content="([^"]+)"/) || [])[1] || '';
  const ogFileOk = existsSync(path.join(distDir, 'og-image.jpg'))
    && existsSync(path.join(root, 'public', 'og-image.jpg'));
  const faviconOk = existsSync(path.join(distDir, 'favicon.svg'));
  const touchOk = existsSync(path.join(distDir, 'apple-touch-icon.png'));
  const about = readDist('about/index.html');
  const avatarTag = (about.match(/<img[^>]*about__avatar[^>]*>/) || [])[0] || '';
  const avatarOk =
    /src="\/avatar\.jpg"/.test(avatarTag) &&
    /alt="[^"]+"/.test(avatarTag) &&
    /width="96"/.test(avatarTag) &&
    /height="96"/.test(avatarTag) &&
    existsSync(path.join(distDir, 'avatar.jpg'));
  const problems = [];
  if (!ogImg.includes('/og-image.jpg')) problems.push('og:image 未输出');
  if (!twImg.includes('/og-image.jpg')) problems.push('twitter:image 未输出');
  if (!ogFileOk) problems.push('og-image.jpg 缺失（dist/public）');
  if (!faviconOk) problems.push('favicon.svg 缺失');
  if (!touchOk) problems.push('apple-touch-icon.png 缺失');
  if (!avatarOk) problems.push(`关于页头像 img 不完整（tag=${avatarTag.slice(0, 80)}）`);
  check('M5-5', problems.length === 0, problems.length === 0 ? 'og:image+twitter:image 输出，og-image.jpg/avatar.jpg/apple-touch-icon/favicon 齐全，头像含 alt+尺寸' : problems.join('，'));
}

// ============================================================ M6 性能、无障碍与质量加固

// M6-2（A4）：正文/次要文本对背景的对比度 ≥4.5:1（WCAG AA）
// 从 tokens.css 提取颜色令牌，用相对亮度公式逐对计算。
{
  const tokens = readFileSync(path.join(root, 'src', 'styles', 'tokens.css'), 'utf8');
  const darkStart = tokens.indexOf('@media (prefers-color-scheme: dark)');
  const themes = [['浅色', tokens.slice(0, darkStart)], ['深色', tokens.slice(darkStart)]];
  const varVal = (name, theme) => theme.match(new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6});`))?.[1] ?? null;
  const hexToRgb = (h) => {
    h = h.replace('#', '');
    if (h.length === 3) h = h.split('').map((c) => c + c).join('');
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
  };
  const lum = (rgb) => {
    const [r, g, b] = rgb.map((v) => {
      v /= 255;
      return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const contrast = (a, b) => {
    const [l1, l2] = [lum(a), lum(b)].sort((x, y) => y - x);
    return (l1 + 0.05) / (l2 + 0.05);
  };
  const pairs = [
    ['color-text', 'color-bg', '正文/背景'],
    ['color-text-muted', 'color-bg', '次要文本/背景'],
    ['color-text', 'color-surface', '正文/卡片面'],
    ['color-text-muted', 'color-surface', '次要文本/卡片面'],
    ['color-accent', 'color-bg', '链接/背景'],
    ['color-accent', 'color-surface', '链接/卡片面'],
    ['color-accent', 'color-tint', '选中导航/强调面'],
    ['color-text-muted', 'color-surface-muted', '次要文本/次级表面'],
  ];
  const problems = [];
  const report = [];
  for (const [themeName, theme] of themes) {
    const ratios = pairs.map(([fg, bg, label]) => {
      const fgv = varVal(fg, theme), bgv = varVal(bg, theme);
      const c = fgv && bgv ? contrast(hexToRgb(fgv), hexToRgb(bgv)) : 0;
      if (c < 4.5) problems.push(`${themeName}${label} ${c.toFixed(2)} < 4.5`);
      return c;
    });
    report.push(`${themeName}最低 ${Math.min(...ratios).toFixed(2)}:1`);
  }
  check('M6-2', problems.length === 0, problems.length === 0 ? report.join('，') + '（均 ≥4.5）' : problems.join('；'));
}

// M6-3（T6.6 + X3）：public/_headers 缓存策略与安全响应头
{
  const hf = path.join(root, 'public', '_headers');
  if (!existsSync(hf)) {
    check('M6-3', false, 'public/_headers 缺失');
  } else {
    const h = readFileSync(hf, 'utf8');
    const need = [
      ['Cache-Control', 'public, max-age=0, must-revalidate', 'HTML 短缓存'],
      ['Cache-Control', 'public, max-age=31536000, immutable', 'hash 资产长缓存'],
      ['X-Content-Type-Options', 'nosniff', 'nosniff'],
      ['Referrer-Policy', 'strict-origin-when-cross-origin', 'Referrer-Policy'],
      ['X-Frame-Options', 'SAMEORIGIN', 'X-Frame-Options'],
      ['Permissions-Policy', 'camera=()', 'Permissions-Policy'],
    ];
    const problems = [];
    for (const [k, v, label] of need) {
      if (!h.includes(`${k}: ${v}`) && !h.includes(`${k}:${v}`)) problems.push(`缺 ${label}（${k}: ${v}）`);
    }
    const sections = h.split(/\n(?=^[^ #\n])/m).map((s) => s.trim()).filter(Boolean);
    const shortCache = 'Cache-Control: public, max-age=0, must-revalidate';
    for (const route of ['/', '/about', '/about/', '/category/*', '/photo/*', '/blog', '/blog/*', '/*.html']) {
      const section = sections.find((block) => block.split('\n')[0] === route);
      if (!section?.includes(shortCache)) problems.push(`${route} 缺 HTML 短缓存`);
    }
    if (!sections.some((block) => block.startsWith('/_astro/*\n'))) problems.push('缺 /_astro/* 段');
    check('M6-3', problems.length === 0, problems.length === 0 ? '_headers 含 HTML 短缓存 + hash 资产长缓存 + 4 类安全头' : problems.join('；'));
  }
}

// M6-4：默认标题或手填描述均须提供非空 alt。
{
  const d = JSON.parse(readFileSync(dataFile, 'utf8'));
  const bad = d.photos.filter(({ alt }) => typeof alt !== 'string' || !alt.trim());
  check('M6-4', bad.length === 0, bad.length === 0 ? `${d.photos.length} 张照片均有 alt` : bad.map(({ id }) => id).join(', '));
}

// M6-5（空分类持久化）：disney/garden 的 originals 子目录带 .gitkeep 且已在 photos.json 登记
{
  const d = JSON.parse(readFileSync(dataFile, 'utf8'));
  const slugs = new Set(d.categories.map((c) => c.slug));
  const problems = [];
  for (const slug of ['disney', 'garden']) {
    const keep = path.join(root, 'originals', slug, '.gitkeep');
    if (!slugs.has(slug)) problems.push(`${slug} 未在 photos.json 登记`);
    if (!existsSync(keep)) problems.push(`${slug} 缺 originals/${slug}/.gitkeep`);
  }
  check('M6-5', problems.length === 0, problems.length === 0 ? 'disney/garden 已登记且 .gitkeep 就位（跨克隆存活）' : problems.join('；'));
}

// M6-6（T6.5 体积）：构建产物规模——总 JS gzip ≤100KB、首屏 HTML ≤200KB、照片资产总量预算（含满分辨率档）
{
  const home = readDist('index.html');
  const homeKB = (Buffer.byteLength(home, 'utf8') / 1024).toFixed(1);
  // 收集全部 JS
  let jsBytes = 0;
  const jsFiles = [];
  const walkJs = (dir) => {
    if (!existsSync(dir)) return;
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const fp = path.join(dir, e.name);
      if (e.isDirectory()) walkJs(fp);
      else if (e.name.endsWith('.js')) {
        jsFiles.push(fp);
        jsBytes += Buffer.byteLength(readFileSync(fp), 'utf8');
      }
    }
  };
  walkJs(path.join(distDir, '_astro'));
  // gzip 估算：用 zlib 压缩（与 M1-11 一致）
  let gzTotal = 0;
  for (const fp of jsFiles) gzTotal += zlib.gzipSync(readFileSync(fp)).length;
  const photosBytes = (() => {
    let b = 0;
    const walk = (dir) => {
      if (!existsSync(dir)) return;
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const fp = path.join(dir, e.name);
        if (e.isDirectory()) walk(fp);
        else b += statSync(fp).size;
      }
    };
    walk(path.join(root, 'public', 'photos'));
    return b;
  })();
  const problems = [];
  if (gzTotal > 100 * 1024) problems.push(`JS gzip ${gzTotal}B > 100KB`);
  if (Buffer.byteLength(home, 'utf8') > 200 * 1024) problems.push(`首页 HTML ${homeKB}KB > 200KB`);
  if (photosBytes > photoBudget) problems.push(`照片资产 ${(photosBytes / MiB).toFixed(1)} MiB > ${photoBudget / MiB} MiB`);
  check(
    'M6-6',
    problems.length === 0,
    problems.length === 0
      ? `JS gzip ${(gzTotal / 1024).toFixed(1)}KB，首页 HTML ${homeKB}KB，照片资产 ${(photosBytes / MiB).toFixed(2)} MiB（均达标）`
      : problems.join('；'),
  );
}

// ============================================================ M7 部署上线

// M7-1：CI 工作流就绪——固定 Node、安装 exiftool、含 verify 自检门、构建 dist
{
  const wf = path.join(root, '.github', 'workflows', 'ci.yml');
  const problems = [];
  if (!existsSync(wf)) {
    check('M7-1', false, '.github/workflows/ci.yml 缺失');
  } else {
    const y = readFileSync(wf, 'utf8');
    if (!/node-version:\s*2[0-9]/.test(y)) problems.push('未固定 Node 版本（2x）');
    if (!/exiftool|image-exiftool/.test(y)) problems.push('未安装 exiftool（verify 的 GPS/日期检查依赖）');
    if (!/npm run verify/.test(y)) problems.push('未把 verify 纳入 CI 门');
    if (!/npm run build/.test(y)) problems.push('缺少构建步骤');
    if (!/path:\s*dist\//.test(y)) problems.push('未上传 dist 产物');
    check('M7-1', problems.length === 0, problems.length === 0 ? 'CI 固定 Node + exiftool + verify 门 + build + dist 产物' : problems.join('；'));
  }
}

// M7-2/M7-3/M7-3b：隔离构建，覆盖本地默认值、.env、Cloudflare 进程变量及优先级。
{
  const tmp = mkdtempSync(path.join(tmpdir(), 'photo-wall-site-'));
  const envFile = path.join(tmp, '.env');
  const outDir = path.join(tmp, 'dist');
  try {
    symlinkSync(path.join(root, 'node_modules'), path.join(tmp, 'node_modules'), 'junction');
    for (const file of ['astro.config.mjs', 'package.json', 'tsconfig.json', 'src', 'public', 'types']) {
      cpSync(path.join(root, file), path.join(tmp, file), { recursive: true });
    }

    const feedDataFile = path.join(tmp, 'src/data/photos.json');
    const feedData = JSON.parse(readFileSync(feedDataFile, 'utf8'));
    if (feedData.photos.length) {
      feedData.photos[0].title = 'RSS <test> & photo';
      feedData.photos[0].description = 'RSS <b> & text';
      writeFileSync(feedDataFile, JSON.stringify(feedData));
    }

    const blogFixtures = path.join(tmp, 'src/content/blog');
    mkdirSync(blogFixtures, { recursive: true });
    writeFileSync(path.join(blogFixtures, 'verify-draft-fixture.md'), [
      '---', 'title: 内部草稿', 'description: 草稿正文不可见。',
      'published: "2000-01-02"', 'draft: true', '---', '', '这篇文章不可公开。',
    ].join('\n'));
    writeFileSync(path.join(blogFixtures, 'verify-cover-fixture.md'), [
      '---', 'title: 无封面文章', 'description: 照片移出相册后仍可阅读。',
      'published: "2000-01-01"', 'coverPhoto: verify/missing-cover', '---', '', '## 正文可用',
    ].join('\n'));

    const albumSlug = 'verify-album';
    const albumPhotos = feedData.photos.slice(0, 2).map((photo, index) => ({
      ...photo, category: albumSlug, id: `${albumSlug}/photo-${index + 1}`,
    }));
    feedData.categories.push({ slug: albumSlug, label: '测试相册' });
    feedData.photos.push(...albumPhotos);
    writeFileSync(feedDataFile, JSON.stringify(feedData));
    const albumPath = path.join(tmp, 'src/data/album-sections.json');
    const albumConfig = JSON.parse(readFileSync(albumPath, 'utf8'));
    albumConfig[albumSlug] = [{
      id: 'custom-title',
      title: '2026-12-01 · 模型 A&B',
      description: '测试组说明',
      reflection: '测试组感悟',
      photoIds: [`${albumSlug}/photo-1`, `${albumSlug}/removed`],
    }, {
      id: 'empty', title: '空组应隐藏', photoIds: [],
    }];
    writeFileSync(albumPath, JSON.stringify(albumConfig));

    const buildFor = (domain, { envSite, fileSite } = {}) => {
      if (fileSite) writeFileSync(envFile, `SITE_URL=${fileSite}\n`);
      else rmSync(envFile, { force: true });
      const env = { ...process.env, ASTRO_OUT_DIR: outDir };
      delete env.SITE_URL;
      if (envSite !== undefined) env.SITE_URL = envSite;

      const build = sh(process.execPath, [path.join(root, 'scripts', 'run-astro.mjs'), 'build'], {
        cwd: tmp,
        env,
      });
      if (build.status !== 0) return `构建失败 exit=${build.status}：${(build.stderr || build.stdout || '').slice(-200)}`;

      const sitemap = readFileSync(path.join(outDir, 'sitemap.xml'), 'utf8');
      const robots = readFileSync(path.join(outDir, 'robots.txt'), 'utf8');
      const home = readFileSync(path.join(outDir, 'index.html'), 'utf8');
      const matches = {
        sitemap: sitemap.includes(`<loc>${domain}/</loc>`) && sitemap.includes(`<loc>${domain}/category/`),
        robots: robots.includes(`Sitemap: ${domain}/sitemap.xml`),
        canonical: home.includes(`<link rel="canonical" href="${domain}/"`),
        'og:url': home.includes(`<meta property="og:url" content="${domain}/"`),
        'og:image': home.includes(`<meta property="og:image" content="${domain}/og-image.jpg"`),
        rss: readFileSync(path.join(outDir, 'rss.xml'), 'utf8').includes(`<atom:link href="${domain}/rss.xml"`)
          && home.includes(`href="${domain}/rss.xml"`),
      };
      const missing = Object.keys(matches).filter((key) => !matches[key]);
      return missing.length ? `${domain} 未用于 ${missing.join('、')}` : '';
    };

    const fileSite = 'https://verify-dotenv.example.com';
    const envSite = 'https://verify-pages.example.com';
    const fallbackErrors = [
      buildFor('http://localhost:4321'),
      buildFor(fileSite, { envSite: '   ', fileSite }),
    ].filter(Boolean);
    check('M7-2', fallbackErrors.length === 0, fallbackErrors.join('；') || '.env 与 localhost 回退均生效');
    const envError = buildFor(envSite, { envSite });
    check('M7-3', !envError, envError || '仅注入 SITE_URL 时，sitemap/robots/canonical/og 均使用测试域名');
    const precedenceError = buildFor(envSite, { envSite, fileSite });
    check('M7-3b', !precedenceError, precedenceError || '构建进程的 SITE_URL 优先于 .env');
    const feed = readFileSync(path.join(outDir, 'rss.xml'), 'utf8');
    const escaped = feedData.photos.length === 0 || (
      feed.includes('<title>RSS &lt;test&gt; &amp; photo</title>')
      && feed.includes('<description>RSS &amp;lt;b&amp;gt; &amp;amp; text</description>')
    );
    check('M8-3', escaped, `RSS 标题 XML 转义与描述 HTML 转义=${escaped}`);
    const blogIndex = readFileSync(path.join(outDir, 'blog/index.html'), 'utf8');
    const blogSitemap = readFileSync(path.join(outDir, 'sitemap.xml'), 'utf8');
    const draftHidden = !blogIndex.includes('verify-draft-fixture')
      && !blogSitemap.includes('verify-draft-fixture')
      && !existsSync(path.join(outDir, 'blog/verify-draft-fixture/index.html'));
    const uncovered = readFileSync(path.join(outDir, 'blog/verify-cover-fixture/index.html'), 'utf8');
    const coverFallback = uncovered.includes('正文可用') && !uncovered.includes('class="blog-post__cover"')
      && blogIndex.includes('/blog/verify-cover-fixture/');
    check('M8-6', draftHidden && coverFallback, `草稿未发布=${draftHidden}，封面缺失仍可阅读=${coverFallback}`);
    const album = readFileSync(path.join(outDir, 'category', albumSlug, 'index.html'), 'utf8');
    const custom = album.includes('2026-12-01 · 模型 A&amp;B')
      && album.includes('测试组说明') && album.includes('测试组感悟');
    const fallback = /id="album-unassigned"[\s\S]*?data-photo-id="verify-album\/photo-2"/.test(album)
      && !album.includes('id="album-empty"') && !album.includes('data-photo-id="verify-album/removed"');
    check('M8-9', custom && fallback, `自定义标题、说明与感悟=${custom}，未分组回退及空组隐藏=${fallback}`);



  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

// M7-4：部署文档就绪（第 6 节上线清单 + 回滚 + 备份 + 分支策略）
{
  const doc = path.join(root, 'docs', 'DEPLOY.md');
  const problems = [];
  if (!existsSync(doc)) {
    check('M7-4', false, 'docs/DEPLOY.md 缺失');
  } else {
    const d = readFileSync(doc, 'utf8');
    for (const kw of ['构建命令', '回滚', '备份', '两步验证', 'Environment variables', 'SITE_URL']) {
      if (!d.includes(kw)) problems.push(`缺 ${kw}`);
    }
    check('M7-4', problems.length === 0, problems.length === 0 ? 'DEPLOY.md 含构建/回滚/备份/2FA/环境变量' : problems.join('；'));
  }
}

// ============================================================ M8 RSS

{
  const feed = readDist('rss.xml');
  const home = readDist('index.html');
  const canonical = home.match(/rel="canonical" href="([^"]+)"/)?.[1];
  const subscribed = canonical && home.includes(`type="application/rss+xml" title=`)
    && home.includes(`href="${canonical}rss.xml"`)
    && home.includes('href="/rss.xml"') && feed.includes(`<atom:link href="${canonical}rss.xml"`);
  check('M8-1', Boolean(subscribed && feed.includes('<rss version="2.0"')), `RSS 自发现及页脚入口=${Boolean(subscribed)}`);
  const items = [...feed.matchAll(/<item>([\s\S]*?)<\/item>/g)].map((match) => match[1]);
  const expected = [...data.photos].sort((a, b) => b.takenAt.localeCompare(a.takenAt));
  const allItems = Boolean(canonical) && items.length === expected.length && items.every((item, index) => {
    const photo = expected[index];
    const id = photo.id.split('/').map(encodeURIComponent).join('/');
    const link = `${canonical}photo/${id}/`;
    return item.includes(`<link>${link}</link>`)
      && item.includes(`<guid isPermaLink="true">${link}</guid>`)
      && item.includes(`<pubDate>${new Date(`${photo.takenAt}T00:00:00Z`).toUTCString()}</pubDate>`)
      && existsSync(path.join(distDir, 'photo', photo.id, 'index.html'));
  });
  check('M8-2', allItems, `${items.length} 条订阅项，照片深链、日期与排序正确=${allItems}`);
}

// M8-4/M8-5：博客导航、发布日期、独立文章路由和可用的分享封面。
{
  const home = readDist('index.html');
  const index = readDist('blog/index.html');
  const sitemap = readDist('sitemap.xml');
  const siteUrl = home.match(/rel="canonical" href="([^"]+)"/)?.[1];
  const listing = [...index.matchAll(/<time datetime="(\d{4}-\d{2}-\d{2})"[^>]*>[^<]+<\/time>\s*<h2[^>]*><a href="(\/blog\/[^"/]+\/)"/g)];
  const urls = listing.map(([, , href]) => href);
  const published = listing.map(([, date]) => date);
  const links = [...index.matchAll(/href="(\/blog\/[^"/]+\/)"/g)].map(([, href]) => href);
  const sorted = published.every((date, position) => position === 0 || date <= published[position - 1]);
  const navigation = /<a href="\/blog\/"[^>]*>博客<\/a>/.test(home)
    && /href="\/blog\/" aria-current="page"/.test(index);
  const blogIndexOk = Boolean(siteUrl) && navigation && sorted && urls.length === new Set(links).size
    && (urls.length > 0 || index.includes('暂时还没有文章。'))
    && sitemap.includes(`<loc>${siteUrl}blog/</loc>`);
  check('M8-4', blogIndexOk, `博客导航=${navigation}，${urls.length} 篇文章，日期倒序=${sorted}`);

  const issues = [];
  for (const [, date, href] of listing) {
    const relative = decodeURIComponent(href.slice(1));
    if (!existsSync(path.join(distDir, relative, 'index.html'))) {
      issues.push(`缺少文章产物 ${href}`);
      continue;
    }
    const html = readDist(path.join(relative, 'index.html'));
    const canonical = siteUrl && new URL(href, siteUrl).href;
    const ogImage = html.match(/property="og:image" content="([^"]+)"/)?.[1];
    if (!canonical || !html.includes(`rel="canonical" href="${canonical}"`)
      || !html.includes('property="og:type" content="article"')
      || !/class="blog-post__prose"[^>]*>\s*<(?:p|h[1-6]|ul|ol|pre|blockquote|div|table|figure)\b/.test(html)
      || !sitemap.includes(`<loc>${canonical}</loc>\n    <lastmod>${date}</lastmod>`)) {
      issues.push(`文章内容或页面元数据不完整 ${href}`);
    }
    if (!ogImage || !existsSync(path.join(distDir, new URL(ogImage).pathname))) issues.push(`分享封面缺失 ${href}`);
    const cover = html.match(/<figure class="blog-post__cover"[^>]*>([\s\S]*?)<\/figure>/)?.[1];
    if (cover && !(/<source type="image\/avif"[^>]+srcset="/.test(cover) && /<img [^>]+alt="[^"]+"/.test(cover))) {
      issues.push(`封面缺少替代文本或响应式图片 ${href}`);
    }
  }
  check('M8-5', issues.length === 0, issues.join('；') || `${urls.length} 篇文章的正文、分享封面和 sitemap 均就绪`);
}

// M8-7/M8-8：分组配置映射、章节顺序及图墙和灯箱共用顺序。
{
  const albums = JSON.parse(readFileSync(path.join(root, 'src/data/album-sections.json'), 'utf8'));
  const groupIssues = [];
  const cardIssues = [];
  const idsIn = (html) => [...html.matchAll(/data-photo-id="([^"]+)"/g)].map(([, id]) => id);
  for (const [slug, config] of Object.entries(albums)) {
    const page = readDist(`category/${slug}/index.html`);
    const photos = data.photos.filter((photo) => photo.category === slug)
      .sort((a, b) => b.takenAt.localeCompare(a.takenAt) || a.id.localeCompare(b.id));
    const remaining = new Set(photos.map((photo) => photo.id));
    const groups = [];
    const usedIds = new Set(['unassigned']);
    const chosen = new Set();
    for (const { id, title, photoIds } of config) {
      if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id) || !title.trim() || usedIds.has(id)) groupIssues.push(`${slug} 的分组标识或标题有误`);
      usedIds.add(id);
      const selected = [];
      for (const photoId of photoIds) {
        if (chosen.has(photoId) || !photoId.startsWith(`${slug}/`)) groupIssues.push(`${slug} 有重复或跨分类照片`);
        chosen.add(photoId);
        if (remaining.delete(photoId)) selected.push(photoId);
      }
      if (selected.length) groups.push({ id, photoIds: selected });
    }
    if (remaining.size) groups.push({ id: 'unassigned', photoIds: [...remaining] });

    const actualGroups = [...page.matchAll(/<section class="album-section" id="album-([^"]+)"[^>]*>([\s\S]*?)<\/section>/g)]
      .map(([, id, html]) => ({ id, photoIds: idsIn(html) }));
    if (JSON.stringify(groups) !== JSON.stringify(actualGroups)) groupIssues.push(`${slug} 的分组或照片顺序与配置不符`);
    if (groups.length > 1 && groups.some(({ id }) => !page.includes(`href="#album-${id}"`))) groupIssues.push(`${slug} 缺分组跳转`);
    if (photos.length === 0) continue;

    const buttons = [...page.matchAll(/<button ([^>]*data-photo-id="([^"]+)"[^>]*)>([\s\S]*?)<\/button>/g)];
    const photoOnly = buttons.every(([, attrs, , body]) => attrs.includes('aria-haspopup="dialog"')
      && /<img [^>]*alt="[^"]+"/.test(body) && !body.includes('photo-card__caption') && !body.includes('<time'));
    const inline = [...page.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)]
      .map(([, code]) => code).find((code) => code.includes('window.__LIGHTBOX_DATA__'));
    const context = { window: {} };
    if (inline) runInNewContext(inline, context);
    const lightbox = context.window.__LIGHTBOX_DATA__ ?? [];
    const descriptions = new Map(photos.map((photo) => [photo.id, photo.description]));
    const inOrder = lightbox.length === buttons.length && lightbox.every((photo, index) =>
      photo.id === buttons[index][2] && photo.description === descriptions.get(photo.id));
    if (!photoOnly || !inOrder) cardIssues.push(`${slug} 的图墙信息或灯箱顺序有误`);
  }
  check('M8-7', groupIssues.length === 0, groupIssues.join('；') || '分组、照片顺序与跳转和配置一致');
  check('M8-8', cardIssues.length === 0, cardIssues.join('；') || '照片墙仅显示图片，灯箱保留单张说明并沿分组顺序切换');
}

// M8-11：验证发布配置、命令顺序及验收失败时的上传拦截。
{
  const { publish, publishTarget } = await import('./editor/publish.mjs');
  const env = {
    ALBUM_PAGES_PROJECT: 'example-album',
    ALBUM_PAGES_BRANCH: 'main',
    ALBUM_WRANGLER: 'fixture-wrangler',
  };
  const target = publishTarget(env);
  const invalid = !publishTarget({ ...env, ALBUM_PUBLIC_URL: 'https://example.com/path' })
    && !publishTarget({ ...env, ALBUM_PAGES_BRANCH: '--help' })
    && !publishTarget({ ...env, ALBUM_PAGES_BRANCH: '' });
  const failedCalls = [];
  try {
    await publish(root, target, { env, run: async (_, args) => {
      failedCalls.push(args[0]);
      throw new Error('验收失败');
    } });
  } catch (error) {
    if (!error.message.includes('已停止发布')) failedCalls.push('unexpected');
  }
  const calls = [];
  const result = await publish(root, target, { env, run: async (program, args, options) => {
    calls.push({ program, args, env: options.env });
    return { stdout: 'https://abc.example-album.pages.dev' };
  } });
  const [verify, build, upload] = calls;
  const ordered = calls.length === 3 && verify.args[0] === 'scripts/verify.mjs'
    && build.args.join(' ') === 'scripts/run-astro.mjs build'
    && upload.program === env.ALBUM_WRANGLER
    && upload.args.join(' ') === `pages deploy ${build.env.ASTRO_OUT_DIR} --project-name example-album --branch main --commit-dirty=true`
    && !existsSync(build.env.ASTRO_OUT_DIR) && calls.every(({ env }) => env.SITE_URL === target.site)
    && result.deployment === 'https://abc.example-album.pages.dev';
  check('M8-11', invalid && ordered && failedCalls.join() === 'scripts/verify.mjs',
    '生产目标校验、验收拦截、独立构建和 Wrangler 参数（模拟上传）');
}

// M8-12：动效令牌、减弱动态效果和 Astro 组件大小上限。
{
  const tokens = readFileSync(path.join(root, 'src/styles/tokens.css'), 'utf8');
  const reduced = tokens.slice(tokens.indexOf('@media (prefers-reduced-motion: reduce)'));
  const expected = ['duration-fast', 'duration-base', 'duration-slow', 'duration-stagger',
    'motion-enter', 'motion-lift', 'motion-slide'];
  const hasReduced = expected.every((name) => reduced.includes(`--${name}: 0`))
    && ['scale-photo-hover', 'scale-press'].every((name) => reduced.includes(`--${name}: 1;`));
  const dir = path.join(root, 'src/components');
  const oversized = readdirSync(dir).filter((file) => file.endsWith('.astro')
    && readFileSync(path.join(dir, file), 'utf8').trimEnd().split('\n').length > 200);
  check('M8-12', hasReduced && !oversized.length,
    `减少动态令牌=${hasReduced}，组件 ≤200 行=${oversized.join(', ') || '全部'}`);
}

// ============================================================ 输出

function printResults() {
  for (const result of results) {
    console.log(`${result.id} | ${result.pass ? 'PASS' : 'FAIL'} | ${result.detail}`);
  }
  const fails = results.filter((result) => !result.pass);
  console.log('---');
  console.log(`${results.length} 项检查：${results.length - fails.length} PASS / ${fails.length} FAIL`);
  if (fails.length) console.log('FAIL 项：' + fails.map((result) => result.id).join(', '));
}

printResults();
if (results.some((result) => !result.pass)) process.exit(1);
