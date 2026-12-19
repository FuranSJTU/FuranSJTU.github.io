// 本地相册 / 博客编辑器服务（仅监听 127.0.0.1）
import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { parseEnv, promisify } from 'node:util';
import { publish, publishTarget } from './publish.mjs';
import { active as ossActive, sync as syncOss } from '../oss.mjs';
import { gitInfo, gitSync } from './git.mjs';
import { assets, dataPath, groupsPath, homepagePath, now, originals, readJson, root, transaction } from './lib.mjs';
import { albumAction, groupAction, homepageAction, load, photoAction, trashList, trashPurge, trashRestore } from './actions.mjs';
import { deletePost, listPosts, photoReferences, readPost, savePost } from './posts.mjs';
import { changeShares, listShares, maxShareBodyBytes, shareTarget } from './shares.mjs';
import { pair, scan } from './pair.mjs';
import { storageStats } from './media.mjs';
import { maxLiveBytes, renderLiveVideo, withUploadScratch } from './live.mjs';

const run = promisify(execFile);
const port = Number(process.env.ALBUM_EDITOR_PORT || 4324);
const host = `127.0.0.1:${port}`;
const origin = `http://${host}`;
let queue = Promise.resolve();
let publishEnv = process.env;
let target;
let publishing = false;
let pushing = false;
const maxPhotoBytes = 40 * 1024 * 1024;
const maxUploadBodyBytes = 4 * (Math.ceil(maxPhotoBytes / 3) + Math.ceil(maxLiveBytes / 3)) + 1024 * 1024;

export async function ingest(request, category, data, groups) {
  const ext = path.extname(String(request.filename)).toLowerCase();
  const heic = ext === '.heic' || ext === '.heif';
  if (![...['.jpg', '.jpeg', '.png', '.webp', '.tiff', '.tif'], '.heic', '.heif'].includes(ext)) throw new Error('请选择 JPG、PNG、WebP、TIFF 或 HEIC 图片。');
  const bytes = Buffer.from(String(request.image ?? ''), 'base64');
  if (!bytes.length || bytes.length > maxPhotoBytes) throw new Error('单张照片必须小于 40 MB。');
  const stem = randomUUID();
  // HEIC 统一转成 JPEG 落库：sharp 的 libvips 不带 HEIC 解码，靠 macOS sips 转码
  const filename = stem + (heic ? '.jpeg' : ext === '.tif' ? '.tiff' : ext);
  return withUploadScratch(async (scratch) => {
    const source = path.join(scratch, 'originals', category, filename);
    await fs.mkdir(path.dirname(source), { recursive: true });
    await fs.mkdir(path.join(scratch, 'src/data'), { recursive: true });
    await fs.mkdir(path.join(scratch, 'src/content/blog'), { recursive: true });
    await fs.mkdir(path.join(scratch, 'scripts'));
    await fs.symlink(path.join(root, 'node_modules'), path.join(scratch, 'node_modules'), 'dir');
    for (const script of ['process-photos.mjs', 'validate-photos.mjs', 'validate-content.mjs']) {
      await fs.copyFile(path.join(root, 'scripts', script), path.join(scratch, 'scripts', script));
    }
    // 暂存图库只包含正在导入的照片。真实相册分组和文章引用在写入后统一校验。
    const { label } = data.categories.find(({ slug }) => slug === category);
    await fs.writeFile(path.join(scratch, 'src/data/photos.json'), JSON.stringify({ categories: [{ slug: category, label }], photos: [] }));
    await fs.writeFile(path.join(scratch, 'src/data/album-sections.json'), '{}');
    if (heic) {
      // 先落到临时文件再用 sips 转 JPEG：无损保留原始像素尺寸，EXIF 由后续 exiftool 步骤挑字段保留
      const raw = path.join(scratch, `incoming${ext}`);
      await fs.writeFile(raw, bytes, { mode: 0o600 });
      await run('sips', ['-s', 'format', 'jpeg', '-s', 'formatOptions', 'best', raw, '--out', source]);
      await fs.rm(raw, { force: true });
    } else {
      await fs.writeFile(source, bytes, { mode: 0o600 });
    }
    await run('exiftool', ['-overwrite_original', '-all=', '-tagsFromFile', '@', '-DateTimeOriginal', '-CreateDate', '-Orientation', '-ICC_Profile', source]);
    await run(process.execPath, [path.join(scratch, 'scripts/process-photos.mjs'), '--editor-upload', ...(request.fullQuality === true ? ['--full-quality'] : [])], { timeout: 120000 });
    const generated = await readJson(path.join(scratch, 'src/data/photos.json'));
    if (generated.photos.length !== 1) throw new Error('无法读取这张图片。');
    const photo = generated.photos[0];
    applyPhoto(photo, request, groups);
    photo.addedAt = now();
    const variants = path.join(scratch, 'public/photos', category, stem);
    let liveStatus = "manual";
    if (request.live !== undefined) {
      await renderLiveVideo(request.live, scratch, path.join(variants, 'live.mp4'), path.join(variants, 'w400.webp'), photo.fullQuality);
      photo.live = true;
    } else if (process.platform === 'darwin' && request.autoLive !== false) {
      try {
        [liveStatus] = await pair([{photo, image:source, name:path.parse(request.filename).name}], async (_, live) => {
          const out = path.join(scratch, 'auto.mp4');
          await renderLiveVideo(live, scratch, out, path.join(variants, 'w400.webp'), photo.fullQuality);
          await fs.rename(out, path.join(variants, 'live.mp4'));
          photo.live = true;
        });
      } catch (error) {
        console.warn('自动实况配对未完成', error.message);
        liveStatus = 'unavailable';
      }
    } else liveStatus = 'disabled';
    data.photos.push(photo);
    // 低分辨率护栏：最高派生档位不足 1600px 时给出提示，避免在大屏 / Retina 上发虚
    const maxTier = Math.max(...Object.keys(photo.src).map(Number));
    const warning = maxTier < 1600
      ? `这张照片最高仅 ${maxTier}px，大屏与 Retina 屏会偏软，建议用原始大图重新导入。`
      : undefined;
    await transaction(async (tx) => {
      await tx.move(source, path.join(originals, category, filename));
      await tx.move(variants, path.join(assets, category, stem));
      await tx.write(dataPath, data);
      await tx.write(groupsPath, groups);
      await validateLibrary();
    });
    return { id: photo.id, title: photo.title, liveStatus, live: !!photo.live, ...(warning ? { warning } : {}) };
  });
}

function applyPhoto(photo, request, groups) {
  photo.title = required(request.title, '标题');
  const location = String(request.location ?? '').trim();
  if (location.length > 80) throw new Error('地点不能超过 80 个字。');
  if (location) photo.location = location;
  else delete photo.location;
  if (request.tags !== undefined) {
    const raw = Array.isArray(request.tags) ? request.tags : String(request.tags ?? '').split(/[,，、\n]+/);
    const tags = [...new Set(raw.map((t) => String(t ?? '').trim()).filter(Boolean))].slice(0, 12);
    if (tags.length) photo.tags = tags;
    else delete photo.tags;
  }
  photo.alt = String(request.alt ?? '').trim() || photo.title;
  photo.description = String(request.description ?? '').trim();
  const options = groups[photo.category] ?? [];
  const group = options.find(({ id }) => id === request.group);
  if (request.group && !group) throw new Error('这个分组已不存在。');
  for (const section of options) {
    if (section !== group) section.photoIds = section.photoIds.filter((id) => id !== photo.id);
  }
  if (group && !group.photoIds.includes(photo.id)) group.photoIds.push(photo.id);
}

function required(value, label, min = 1) {
  const text = String(value ?? '').trim();
  if (text.length < min || text.length > 120) throw new Error(`${label}需要 ${min}–120 个字。`);
  return text;
}

export async function mutate(request) {
  const [data, groups] = await load();
  const { action } = request;
  if (action === 'scan-live') return scan(data, validateLibrary);
  if (action === 'homepage-settings') return homepageAction(request, data);
  if (action === 'upload') {
    const category = request.category;
    if (!/^[a-z0-9][a-z0-9-]*$/.test(category) || !data.categories.some(({ slug }) => slug === category)) throw new Error('请选择有效的相册。');
    await validateLibrary();
    return ingest(request, category, data, groups);
  }
  if (action === 'photo-remove' || action === 'photo-move') {
    const ids = Array.isArray(request.ids) ? request.ids : [request.id];
    const references = await photoReferences();
    const titles = new Set(ids.flatMap((id) => (references.get(id) ?? []).map(({ title }) => title)));
    if (titles.size) {
      throw new Error(`照片仍被文章引用：${[...titles].join('、')}。请先更新文章里的封面或正文引用。`);
    }
  }
  if (action.startsWith('album-')) return albumAction(request, data, groups);
  if (action.startsWith('group-')) return groupAction(request, data, groups);
  if (action.startsWith('photo-')) return photoAction(request, data, groups);
  if (action === 'trash-restore') {
    const count = await trashRestore(request.key, data, groups);
    return { count };
  }
  if (action === 'trash-purge') {
    await trashPurge(request.key);
    return {};
  }
  if (action === 'post-save') return savePost(request);
  if (action === 'post-delete') return deletePost(String(request.id));
  throw new Error('未知操作。');
}

async function validateLibrary() {
  try {
    await run(process.execPath, [path.join(root, 'scripts/validate-content.mjs')]);
  } catch (error) {
    const details = error.stderr?.trim();
    throw new Error(details ? `内容引用校验失败：
${details}` : '无法运行内容引用校验。', { cause: error });
  }
}

async function body(req, limit = 28 * 1024 * 1024) {
  let length = 0;
  const chunks = [];
  for await (const chunk of req) {
    length += chunk.length;
    if (length > limit) throw new Error('请求太大。');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString());
}

async function start() {
  let sharing = shareTarget(process.env);
  try {
    const local = parseEnv(await fs.readFile(path.join(root, '.env'), 'utf8'));
    sharing = shareTarget({ ...local, ...process.env });
    const keys = ['ALBUM_PAGES_PROJECT', 'ALBUM_PAGES_BRANCH', 'ALBUM_PUBLIC_URL', 'ALBUM_WRANGLER'];
    publishEnv = { ...Object.fromEntries(keys.map((key) => [key, local[key]])), ...process.env };
    for (const key of keys) if (publishEnv[key] === undefined) delete publishEnv[key];
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  target = publishTarget(publishEnv);
  createServer(async (req, res) => {
    const send = (status, type, content) => {
      res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'self'; style-src 'unsafe-inline'; img-src 'self' blob:; frame-ancestors 'none'" });
      res.end(content);
    };
    const json = (status, value) => send(status, 'application/json; charset=utf-8', JSON.stringify(value));
    if (req.headers.host !== host) return json(403, { error: '请通过本机编辑器打开。' });
    try {
      if (req.method === 'GET') {
        if (req.url === '/') return send(200, 'text/html; charset=utf-8', await fs.readFile(new URL('./index.html', import.meta.url)));
        if (req.url === '/client.js') return send(200, 'text/javascript; charset=utf-8', await fs.readFile(new URL('./client.js', import.meta.url)));
        if (req.url === '/api/shares') return json(200, await listShares(sharing));
        if (req.url === '/api/publish') return json(200, { target, publishing });
        if (req.url === '/api/git') {
          await queue;
          return json(200, { ...(await gitInfo(root)), pushing });
        }
        if (req.url === '/api/library') {
          await queue;
          const [data, groups] = await load();
          const [posts, refs, homepage, trashItems, storage] = await Promise.all([
            listPosts(data), photoReferences(), readJson(homepagePath), trashList(), storageStats(assets),
          ]);
          return json(200, { ...data, groups, homepage, posts, storage, oss: await ossActive(root), refs: Object.fromEntries(refs), trashCount: trashItems.length });
        }
        if (req.url === '/api/trash') {
          await queue;
          return json(200, { items: await trashList() });
        }
        if (req.url.startsWith('/api/post?')) {
          await queue;
          const id = new URL(req.url, origin).searchParams.get('id') ?? '';
          return json(200, await readPost(id));
        }
        const image = /^\/photos\/([a-z0-9-]+)\/([^/]+)\/(w\d+\.(avif|webp))$/.exec(req.url);
        if (image) {
          const [, category, part, file, format] = image;
          const stem = decodeURIComponent(part);
          if (stem !== '.' && stem !== '..' && path.basename(stem) === stem) {
            return send(200, `image/${format}`, await fs.readFile(path.join(assets, category, stem, file)));
          }
        }
      }
      if (req.method === 'POST' && req.url === '/api/publish') {
        if (req.headers.origin !== origin || req.headers['content-type'] !== 'application/json') return json(403, { error: '请从编辑器页面提交。' });
        const request = await body(req);
        if (!target || request?.confirm !== target.project) return json(400, { error: '请确认已配置的 Pages 项目。' });
        if (publishing) return json(409, { error: '已有发布任务正在执行。' });
        publishing = true;
        const work = queue.then(() => publish(root, target, { env: publishEnv }));
        queue = work.catch(() => {});
        try {
          return json(200, await work);
        } finally {
          publishing = false;
        }
      }
      if (req.method === 'POST' && req.url === '/api/git') {
        if (req.headers.origin !== origin || req.headers['content-type'] !== 'application/json') return json(403, { error: '请从编辑器页面提交。' });
        const request = await body(req);
        if (publishing) return json(409, { error: '正在发布，请等发布结束后再推送。' });
        if (pushing) return json(409, { error: '已有推送任务正在执行。' });
        pushing = true;
        const work = queue.then(async () => {
          if (await ossActive(root)) {
            const info = await gitInfo(root);
            if (info.branch !== 'main' || info.remote !== 'https://github.com/FuranSJTU/FuranSJTU.github.io.git' || info.behind) {
              throw Error('请核对光隙正式仓库、main 分支和远端进度，再同步 OSS。');
            }
            await syncOss(root);
          }
          return gitSync(root, { message: request?.message, env: publishEnv });
        });
        queue = work.catch(() => {});
        try {
          return json(200, await work);
        } finally {
          pushing = false;
        }
      }
      if (req.method === 'POST' && req.url === '/api/check') {
        if (req.headers.origin !== origin || req.headers['content-type'] !== 'application/json') return json(403, { error: '请从编辑器页面提交。' });
        await body(req);
        await queue;
        const output = [];
        let ok = true;
        for (const [label, args] of [
          ['照片数据', ['scripts/validate-photos.mjs']],
          ['内容引用', ['scripts/validate-content.mjs']],
          ['类型检查', ['scripts/run-astro.mjs', 'check']],
          ['生产构建', ['scripts/run-astro.mjs', 'build']],
        ]) {
          output.push(`▸ ${label}`);
          try {
            // 本机检查可以预览未推送的照片，不将草稿发往 OSS。
            const { stdout, stderr } = await run(process.execPath, args, {
              cwd: root, timeout: 180000, maxBuffer: 20 * 1024 * 1024,
              env: { ...process.env, PUBLIC_EDITOR_PREVIEW: '1' },
            });
            output.push((stdout + stderr).trim().split('\n').slice(-6).join('\n'));
          } catch (error) {
            ok = false;
            output.push(((error.stdout ?? '') + (error.stderr ?? '')).trim().split('\n').slice(-12).join('\n') || error.message);
            break;
          }
        }
        return json(200, { ok, output: output.join('\n') });
      }
      if (req.method === 'POST' && req.url === '/api/shares') {
        if (req.headers.origin !== origin || req.headers['content-type'] !== 'application/json') return json(403, { error: '请从编辑器页面提交。' });
        const request = await body(req, maxShareBodyBytes);
        const work = queue.then(() => changeShares(sharing, request));
        queue = work.catch(() => {});
        return json(200, await work);
      }
      if (req.method === 'POST' && req.url === '/api/library') {
        if (req.headers.origin !== origin || req.headers['content-type'] !== 'application/json') return json(403, { error: '请从编辑器页面提交。' });
        const request = await body(req, maxUploadBodyBytes);
        if (publishing) return json(409, { error: '正在发布，请等发布结束后再保存。' });
        const work = queue.then(() => mutate(request));
        queue = work.catch(() => {});
        const result = await work;
        return json(200, { ok: true, ...(result ?? {}) });
      }
      return json(404, { error: '页面不存在。' });
    } catch (error) {
      const message = error.stderr ? '照片处理失败，请确认图片格式和本机 ExifTool。' : error.message;
      return json(400, { error: message });
    }
  }).listen(port, '127.0.0.1', () => {
    console.log(`相册编辑器：${origin}/`);
    if (process.platform === 'darwin' && process.env.ALBUM_EDITOR_OPEN === '1') execFile('open', [`${origin}/`], () => {});
  });
}

if (path.resolve(process.argv[1] ?? '') === new URL(import.meta.url).pathname) await start();
