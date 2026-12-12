import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import sharp from 'sharp';
import { assets, dataPath, readJson, SLUG_RE } from './lib.mjs';

const run = promisify(execFile);
const maxPhotos = 12;
const maxSourceBytes = 40 * 1024 * 1024;
const maxOutputBytes = 12 * 1024 * 1024;
const maxPhotoOutputBytes = 4 * 1024 * 1024;
const formats = new Set(['.jpg', '.jpeg', '.png', '.webp', '.tif', '.tiff', '.heic', '.heif']);
const tokenFormat = /^[A-Za-z0-9_-]{32,}$/;
export const maxShareBodyBytes = 4 * Math.ceil(maxSourceBytes / 3) + 1024 * 1024;

export function shareTarget(env) {
  const site = env.ALBUM_SHARE_URL?.trim() || '';
  const token = env.ALBUM_SHARE_ADMIN_TOKEN?.trim() || '';
  const url = URL.canParse(site) ? new URL(site) : null;
  if (!url || url.protocol !== 'https:' || site.replace(/\/$/, '') !== url.origin || !tokenFormat.test(token)) return null;
  return { site: url.origin, token };
}

async function requestShareService(target, route, method, payload) {
  if (!target) throw new Error('请先配置照片分享服务并重启工作台。');
  let response;
  try {
    response = await fetch(new URL(route, target.site), {
      method,
      headers: {
        Authorization: `Bearer ${target.token}`,
        ...(payload && { 'Content-Type': 'application/json' }),
      },
      ...(payload && { body: JSON.stringify(payload) }),
      redirect: 'error',
      signal: AbortSignal.timeout(120_000),
    });
  } catch {
    throw new Error('连接照片分享服务失败。若刚刚提交了创建或撤销，请先刷新分享列表确认结果。');
  }
  if (response.status === 401 || response.status === 403) {
    throw new Error('照片分享服务拒绝了管理请求，请检查本机令牌与 Worker 的密钥是否一致。');
  }
  if (!response.ok) {
    throw new Error('照片分享服务未能完成请求，请刷新分享列表确认结果，并检查 Worker 和私有存储的配置。');
  }
  if (method === 'DELETE') return { ok: true };
  try {
    return await response.json();
  } catch {
    throw new Error('照片分享服务返回了无法读取的响应，请检查 Worker 地址。');
  }
}

export async function listShares(target) {
  if (!target) return { configured: false, shares: [] };
  const { shares } = await requestShareService(target, '/api/shares', 'GET');
  if (!Array.isArray(shares)) throw new Error('照片分享服务返回了无法读取的列表，请检查 Worker 地址。');
  return { configured: true, shares };
}

function readUpload(file) {
  if (typeof file?.name !== 'string' || typeof file.image !== 'string') throw new Error('请选择有效的照片文件。');
  const ext = path.extname(file.name).toLowerCase();
  if (!formats.has(ext)) throw new Error('请使用 JPG、PNG、WebP、TIFF 或 HEIC 照片。');
  const bytes = Buffer.from(file.image, 'base64');
  if (!bytes.length || bytes.toString('base64') !== file.image) throw new Error('无法读取已选照片，请重新选择。');
  return { ext, bytes };
}

async function convertHeic(bytes, ext) {
  const scratch = await mkdtemp(path.join(tmpdir(), 'album-share-'));
  try {
    const source = path.join(scratch, `original${ext}`);
    const output = path.join(scratch, 'photo.jpg');
    await writeFile(source, bytes, { mode: 0o600 });
    await run('sips', ['-s', 'format', 'jpeg', '-Z', '1600', source, '--out', output], { timeout: 30_000 });
    return await readFile(output);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

async function normalize(bytes, ext) {
  const input = ext === '.heic' || ext === '.heif' ? await convertHeic(bytes, ext) : bytes;
  return sharp(input, { limitInputPixels: 64_000_000 })
    .rotate()
    .resize({ width: 1600, height: 1600, fit: 'inside', withoutEnlargement: true })
    .webp({ quality: 80 })
    .toBuffer();
}

async function libraryImage(photo) {
  const { category, filename, src } = photo;
  const stem = typeof filename === 'string' ? path.parse(filename).name : '';
  if (!SLUG_RE.test(category) || !stem || stem === '.' || stem === '..') throw new Error('图库中有无效的照片路径。');
  const tier = [1600, 1200, 800, 400, 2400, 4200].find((size) => src?.[size]?.webp);
  if (!tier) throw new Error('图库中有尚未处理的照片，请先重新生成图片。');
  return readFile(path.join(assets, category, stem, `w${tier}.webp`));
}

const clip = (value, max) => Array.from(String(value ?? '').trim()).slice(0, max).join('');

export async function changeShares(target, request) {
  if (!target) throw new Error('请先配置照片分享服务并重启工作台。');
  if (request?.action === 'revoke' && /^[a-f0-9]{64}$/.test(request.id ?? '')) {
    return requestShareService(target, `/api/shares/${request.id}`, 'DELETE');
  }
  if (request?.action !== 'create') throw new Error('请选择有效的分享操作。');
  const { title = '', expiresIn, ids = [], files = [] } = request;
  if (typeof title !== 'string' || Array.from(title.trim()).length > 100) throw new Error('分享标题最多 100 个字。');
  if (expiresIn !== '7d' && expiresIn !== 'never') throw new Error('请选择链接有效期。');
  if (!Array.isArray(ids) || !ids.every((id) => typeof id === 'string') || new Set(ids).size !== ids.length || !Array.isArray(files)) {
    throw new Error('请重新选择要分享的照片。');
  }
  if (ids.length + files.length < 1 || ids.length + files.length > maxPhotos) throw new Error('每条链接可分享 1–12 张照片。');
  const uploads = files.map(readUpload);
  if (uploads.reduce((total, { bytes }) => total + bytes.length, 0) > maxSourceBytes) {
    throw new Error('本机照片合计不能超过 40 MB。');
  }
  const library = ids.length ? (await readJson(dataPath)).photos : [];
  const selected = ids.map((id) => library.find((photo) => photo.id === id));
  if (selected.includes(undefined)) throw new Error('部分照片已不在图库，请刷新后重新选择。');

  const photos = [];
  let outputBytes = 0;
  for (const [index, source] of [...selected, ...uploads].entries()) {
    const title = clip(source.title, 250) || `照片 ${index + 1}`;
    const alt = clip(source.alt, 2000) || title;
    let image;
    try {
      const bytes = index < selected.length ? await libraryImage(source) : source.bytes;
      image = await normalize(bytes, source.ext);
    } catch {
      throw new Error(`第 ${index + 1} 张照片处理失败，请确认文件可正常打开后重新选择。`);
    }
    outputBytes += image.length;
    if (image.length > maxPhotoOutputBytes || outputBytes > maxOutputBytes) {
      throw new Error('处理后的照片体积超过分享上限，请减少这条链接中的照片数量。');
    }
    photos.push({ title, alt, image: image.toString('base64') });
  }
  return requestShareService(target, '/api/shares', 'POST', { title: title.trim(), expiresIn, photos });
}
