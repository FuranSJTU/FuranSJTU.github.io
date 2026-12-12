import { renderShare, renderUnavailable } from './gallery.mjs';
import { decodeWebp, readShareRequest, ShareError } from './share-validation.mjs';

const WEEK = 7 * 24 * 60 * 60 * 1000;
const MANIFESTS = 'manifests/';
const ADMIN_PATH = '/api/shares';
const SHARE_ID = '[a-f0-9]{64}';
const ADMIN_ITEM_PATH = new RegExp(`^${ADMIN_PATH}/(${SHARE_ID})$`);
const VISITOR_PATH = new RegExp(`^/s/(${SHARE_ID})(?:/images/(0|[1-9][0-9]?)\\.webp)?$`);
const ADMIN_TOKEN = /^[A-Za-z0-9._~+/-]{32,256}={0,2}$/;
const utf8 = new TextEncoder();
const authContext = utf8.encode('furan-photo-blog:share-admin');
const headers = {
  'Cache-Control': 'no-store, max-age=0',
  'CDN-Cache-Control': 'no-store',
  'Content-Security-Policy': "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'X-Robots-Tag': 'noindex, nofollow',
};

const manifestKey = (id) => `${MANIFESTS}${id}.json`;
const imagePrefix = (id) => `images/${id}/`;
const imageKey = (id, index) => `${imagePrefix(id)}${index}.webp`;
const shareUrl = (origin, id) => `${origin}/s/${id}`;

function reply(body, status, contentType, extra = {}) {
  return new Response(body, { status, headers: { ...headers, 'Content-Type': contentType, ...extra } });
}

function json(value, status = 200, extra) {
  return reply(JSON.stringify(value), status, 'application/json; charset=utf-8', extra);
}

function unavailable(method, kind) {
  const body = kind === 'gallery' ? renderUnavailable() : '分享不可用';
  const type = kind === 'gallery' ? 'text/html; charset=utf-8' : 'text/plain; charset=utf-8';
  return reply(method === 'HEAD' ? null : body, 404, type);
}

async function isAdmin(request, secret) {
  const token = request.headers.get('Authorization')?.match(/^Bearer ([^ ]+)$/i)?.[1];
  if (!ADMIN_TOKEN.test(secret ?? '') || !ADMIN_TOKEN.test(token ?? '')) return false;
  const algorithm = { name: 'HMAC', hash: 'SHA-256' };
  const expectedKey = await crypto.subtle.importKey('raw', utf8.encode(secret), algorithm, false, ['sign']);
  const candidateKey = await crypto.subtle.importKey('raw', utf8.encode(token), algorithm, false, ['verify']);
  const signature = await crypto.subtle.sign('HMAC', expectedKey, authContext);
  return crypto.subtle.verify('HMAC', candidateKey, signature, authContext);
}

async function createShare(request, bucket, origin) {
  const { title, expiresIn, photos } = await readShareRequest(request);
  const id = Array.from(crypto.getRandomValues(new Uint8Array(32)), (byte) => byte.toString(16).padStart(2, '0')).join('');
  const staged = [];
  const entries = [];

  try {
    for (const { title, alt, image } of photos) {
      const bytes = decodeWebp(image);
      const key = imageKey(id, entries.length);
      staged.push(key);
      await bucket.put(key, bytes);
      entries.push({ title, alt });
    }

    const now = Date.now();
    const summary = {
      id,
      title,
      photoCount: entries.length,
      createdAt: new Date(now).toISOString(),
      expiresAt: expiresIn === '7d' ? new Date(now + WEEK).toISOString() : null,
    };
    // The manifest publishes all staged images together and is written last.
    await bucket.put(manifestKey(id), JSON.stringify({ ...summary, photos: entries }), {
      customMetadata: { summary: encodeURIComponent(JSON.stringify(summary)) },
    });
    return json({ ...summary, url: shareUrl(origin, id) }, 201);
  } catch (error) {
    await bucket.delete([manifestKey(id), ...staged]).catch(() => {});
    throw error;
  }
}

async function listShares(bucket, origin) {
  const shares = [];
  let cursor;
  do {
    const page = await bucket.list({ prefix: MANIFESTS, include: ['customMetadata'], cursor });
    for (const { customMetadata } of page.objects) {
      if (!customMetadata?.summary) continue;
      const summary = JSON.parse(decodeURIComponent(customMetadata.summary));
      shares.push({ ...summary, url: shareUrl(origin, summary.id) });
    }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  shares.sort((left, right) => right.createdAt.localeCompare(left.createdAt));
  return json({ shares });
}

async function revokeShare(bucket, id) {
  // Delete the access gate before removing bytes. Repeating the request retries any failed cleanup.
  await bucket.delete(manifestKey(id));
  const keys = [];
  let cursor;
  do {
    const page = await bucket.list({ prefix: imagePrefix(id), cursor });
    keys.push(...page.objects.map(({ key }) => key));
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  if (keys.length) await bucket.delete(keys);
  return new Response(null, { status: 204, headers });
}

function isActive(manifest) {
  return manifest.expiresAt === null || Date.parse(manifest.expiresAt) > Date.now();
}

async function visitShare(request, bucket, id, index) {
  const { method } = request;
  const kind = index === undefined ? 'gallery' : 'image';
  const record = await bucket.get(manifestKey(id));
  if (!record) return unavailable(method, kind);
  const manifest = await record.json();
  if (!isActive(manifest)) return unavailable(method, kind);

  if (kind === 'gallery') {
    return reply(method === 'HEAD' ? null : renderShare(id, manifest), 200, 'text/html; charset=utf-8');
  }
  if (Number(index) >= manifest.photos.length) return unavailable(method, kind);
  const object = method === 'HEAD' ? await bucket.head(imageKey(id, index)) : await bucket.get(imageKey(id, index));
  if (!object || !isActive(manifest)) return unavailable(method, kind);
  return reply(method === 'HEAD' ? null : object.body, 200, 'image/webp', { 'Content-Length': String(object.size) });
}

async function fetch(request, env) {
  const { pathname, origin } = new URL(request.url);
  const { method } = request;
  const id = pathname.match(ADMIN_ITEM_PATH)?.[1];
  const admin = pathname === ADMIN_PATH || id;

  try {
    if (admin) {
      if (!await isAdmin(request, env.SHARE_ADMIN_TOKEN)) {
        return json({ error: '未授权管理分享。' }, 401, { 'WWW-Authenticate': 'Bearer' });
      }
      if (!env.SHARES) return json({ error: '分享存储未配置。' }, 503);
      if (!id && method === 'POST') return await createShare(request, env.SHARES, origin);
      if (!id && method === 'GET') return await listShares(env.SHARES, origin);
      if (id && method === 'DELETE') return await revokeShare(env.SHARES, id);
      return json({ error: '请求方法不支持。' }, 405, { Allow: id ? 'DELETE' : 'GET, POST' });
    }

    const share = pathname.match(VISITOR_PATH);
    if (share && (method === 'GET' || method === 'HEAD') && env.SHARES) {
      return await visitShare(request, env.SHARES, share[1], share[2]);
    }
    return unavailable(method, 'gallery');
  } catch (error) {
    if (admin && error instanceof ShareError) return json({ error: error.message }, error.status);
    return admin ? json({ error: '分享服务暂时不可用。' }, 500) : unavailable(method, 'gallery');
  }
}

export default { fetch };
