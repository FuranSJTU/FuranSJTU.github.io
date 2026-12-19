import { createHash, createHmac, randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const bucket = 'furan-photos-sjtu';
const region = 'cn-hongkong';
export const origin = 'https://' + bucket + '.oss-' + region + '.aliyuncs.com';
const config = path.join(homedir(), '.config/furan-photo-blog/oss.json');
const manifest = 'src/data/oss.json';
const mime = { avif: 'image/avif', webp: 'image/webp', mp4: 'video/mp4' };
const hash = (data, algorithm = 'sha256') => createHash(algorithm).update(data).digest();
const hmac = (key, data) => createHmac('sha256', key).update(data).digest();
const json = async file => JSON.parse(await fs.readFile(file, 'utf8'));

export async function active(root) {
  const data = await json(path.join(root, manifest));
  if (data.origin && data.origin !== origin) throw Error('OSS 地址与项目不符。');
  return data.origin === origin;
}

async function credentials() {
  const stat = await fs.lstat(config).catch(() => null);
  if (!stat?.isFile() || stat.mode & 0o077) throw Error('请检查本机 OSS 凭证及其文件权限（600）。');
  const { id, secret } = await json(config).catch(() => ({}));
  if (!id || !secret) throw Error('缺少本机 OSS 上传凭证。');
  return { id, secret };
}

// Only the indexed public renditions are eligible. No directory walks or original files.
export function paths(photos) {
  const result = new Set();
  for (const p of photos) {
    if (!/^[a-z0-9-]+\/[a-zA-Z0-9_-]+$/.test(p.id) || !p.src?.[400]) throw Error('照片路径或尺寸无效');
    const dir = '/photos/' + p.id + '/';
    for (const [w, pair] of Object.entries(p.src)) {
      for (const ext of ['avif', 'webp']) {
        const url = dir + 'w' + w + '.' + ext;
        if (!/^\d+$/.test(w) || pair[ext] !== url) throw Error('照片索引路径不匹配：' + p.id);
        result.add(url);
      }
    }
    if (p.live === true) result.add(dir + 'live.mp4');
  }
  return result;
}

async function readMedia(root, url) {
  const file = path.join(root, 'public', url);
  if (await fs.realpath(file) !== file) throw Error('禁止上传符号链接：' + url);
  const body = await fs.readFile(file);
  if (!body.length) throw Error('空媒体文件：' + url);
  return body;
}

export async function plan(root) {
  root = await fs.realpath(root);
  const { photos } = await json(path.join(root, 'src/data/photos.json'));
  const files = {};
  const unique = new Map();
  const urls = [...paths(photos)];
  for (let i = 0; i < urls.length; i += 12) {
    const group = await Promise.all(urls.slice(i, i+12).map(async url => {
      const body = await readMedia(root, url);
      const ext = url.split('.').pop();
      const key = 'photos/' + hash(body).toString('hex') + '.' + ext;
      return { key, url, ext, size: body.length };
    }));
    for (const item of group) {
      files[item.url] = item.key;
      unique.set(item.key, item);
    }
  }
  return { files, items: [...unique.values()] };
}

// OSS V4 header signing. Keys contain only a fixed prefix, hex digest and extension.
function headers({ id, secret }, key, body, ext) {
  const time = new Date().toISOString().replace(/[-:]|\.\d{3}/g, '');
  const date = time.slice(0, 8);
  const scope = [date, region, 'oss', 'aliyun_v4_request'];
  const signed = {
    'content-md5': hash(body, 'md5').toString('base64'),
    'content-type': mime[ext],
    'x-oss-content-sha256': 'UNSIGNED-PAYLOAD',
    'x-oss-date': time,
    'x-oss-forbid-overwrite': 'true',
  };
  const canonical = Object.entries(signed).map(([k,v]) => k + ':' + v + '\n').join('');
  const request = ['PUT', '/' + bucket + '/' + key, '', canonical, '', 'UNSIGNED-PAYLOAD'].join('\n');
  const algorithm = 'OSS4-HMAC-SHA256';
  const toSign = [algorithm, time, scope.join('/'), hash(request).toString('hex')].join('\n');
  const signature = hmac(scope.reduce(hmac, 'aliyun_v4' + secret), toSign).toString('hex');
  return { ...signed, 'cache-control': 'public, max-age=31536000, immutable',
    authorization: algorithm + ' Credential=' + id + '/' + scope.join('/') + ',Signature=' + signature };
}

async function transfer(root, item, auth, sample, send) {
  const { key, ext, size, url } = item;
  const endpoint = origin + '/' + key;
  const body = await readMedia(root, url);
  if (!key.includes(hash(body).toString('hex'))) throw Error('媒体已改变，请重新同步。');
  const request = opts => send(endpoint, { ...opts, redirect: 'error', signal: AbortSignal.timeout(90000) });
  const put = await request({ method: 'PUT', body, headers: headers(auth, key, body, ext) });
  if (!put.ok && put.status !== 409) {
    const code = (await put.text()).match(/<Code>([\w-]+)<\/Code>/)?.[1] ?? '';
    throw Error('OSS 上传失败 ' + put.status + ' ' + code);
  }
  await put.body?.cancel();
  const head = await request({ method: 'HEAD' });
  if (head.status !== 200 || Number(head.headers.get('content-length')) !== size ||
      head.headers.get('content-type')?.split(';')[0] !== mime[ext] ||
      head.headers.get('etag')?.replaceAll('"', '').toLowerCase() !== hash(body, 'md5').toString('hex')) {
    throw Error('OSS 公开读取或完整性检查失败 ' + head.status + ' ' + url);
  }
  if (sample || ext === 'mp4') {
    const range = ext === 'mp4';
    const get = await request(range ? { headers: { Range: 'bytes=0-63' } } : {});
    if (get.status !== (range ? 206 : 200) ||
        (range && get.headers.get('content-range') !== 'bytes 0-63/' + size) ||
        !Buffer.from(await get.arrayBuffer()).equals(range ? body.subarray(0, 64) : body)) {
      throw Error('OSS 公开下载或实况分段读取失败 ' + url);
    }
  }
}

export async function sync(root, { sample = false, send = fetch, auth, progress = () => {} } = {}) {
  root = await fs.realpath(root);
  const target = path.join(root, manifest);
  const before = await json(target);
  if (before.origin && before.origin !== origin) throw Error('OSS 地址与项目不符。');
  const { files, items } = await plan(root);
  const known = new Set(before.origin ? Object.values(before.files) : []);
  const pending = sample ? Object.keys(mime).map(ext => items.find(i => i.ext === ext)).filter(Boolean)
    : items.filter(i => !known.has(i.key));
  if (!items.length) throw Error('没有可同步的公开照片。');
  if (pending.length) auth ??= await credentials();
  let done = 0;
  let next = 0;
  let failure;
  async function worker() {
    while (!failure && next < pending.length) {
      const item = pending[next++];
      for (let attempt = 0; ; attempt++) {
        try { await transfer(root, item, auth, sample, send); break; }
        catch (e) {
          if (attempt >= 4 || /失败 4(?!08|29)\d\d/.test(e.message)) {
            failure ??= e;
            return;
          }
          await delay(800 * 2 ** attempt);
        }
      }
      progress(++done, pending.length);
    }
  }
  await Promise.all(Array.from({ length: Math.min(12, pending.length) }, worker));
  if (failure) throw failure;
  if (!sample && JSON.stringify(before.files) !== JSON.stringify(files)) {
    const latest = await plan(root);
    if (JSON.stringify(latest.files) !== JSON.stringify(files)) throw Error('同步期间图库改变，请重试。');
    const tmp = target + '.' + randomUUID() + '.tmp';
    await fs.writeFile(tmp, JSON.stringify({ origin, files }, null, 2) + '\n', { flag: 'wx' });
    await fs.rename(tmp, target);
  }
  return { checked: done, objects: items.length, references: Object.keys(files).length,
    bytes: items.reduce((sum, f) => sum + f.size, 0),
    ...(sample ? { samples: pending.map(i => origin + '/' + i.key) } : {}) };
}

if (fileURLToPath(import.meta.url) === process.argv[1]) {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const mode = process.argv[2];
  if (mode === '--check-manifest') {
    const data = await json(path.join(root, manifest));
    if (!data.origin) process.exit(3);
    if (data.origin !== origin) throw Error('OSS 站点地址有误');
    const refs = paths((await json(path.join(root, 'src/data/photos.json'))).photos);
    for (const url of refs) {
      const key = data.files[url];
      if (!/^photos\/[a-f0-9]{64}\.(avif|webp|mp4)$/.test(key) || path.extname(key) !== path.extname(url)) {
        throw Error('缺少有效的 OSS 对象：' + url);
      }
    }
    if (process.argv.includes('--dist')) {
      const dist = path.join(root, 'dist');
      let count = 0;
      for (const file of await fs.readdir(dist, { recursive: true })) {
        if (!/\.(html|xml)$/.test(file)) continue;
        const output = await fs.readFile(path.join(dist, file), 'utf8');
        if (/(?:^|["'\s(])\/photos\//.test(output)) throw Error('仍有本地照片链接：' + file);
        if (output.includes(origin + '/photos/')) count++;
      }
      if (refs.size && !count) throw Error('未找到 OSS 媒体链接。');
      console.log('含 OSS 媒体的页面', count);
    }
    console.log('已核对 OSS 媒体清单', refs.size);
  } else if (mode === '--sample' || mode === '--sync') {
    console.log(await sync(root, { sample: mode === '--sample', progress(n,total) {
      if (n % 100 === 0 || n === total) console.log(n + '/' + total);
    } }));
  } else {
    const { items, files } = await plan(root);
    console.log({ objects: items.length, references: Object.keys(files).length, bytes: items.reduce((s,i) => s+i.size, 0) });
  }
}
