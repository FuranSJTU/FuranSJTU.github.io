import assert from 'node:assert/strict';
import test from 'node:test';
import worker from './worker.mjs';

const ORIGIN = 'https://photos.example.test';
const SECRET = 'test-only-admin-token-with-32-chars';
const EXAMPLE_WEBP = 'UklGRjoAAABXRUJQVlA4IC4AAADQAQCdASoCAAIAAUAmJaACdLoB+AADsAD+3tY/8/M7txf1W/+ysfSsfSsfr0AA';

class MockR2 {
  data = new Map();

  async put(key, value, options = {}) {
    this.data.set(key, { key, bytes: Buffer.from(value), customMetadata: options.customMetadata });
  }

  async head(key) {
    const object = this.data.get(key);
    return object ? { size: object.bytes.byteLength } : null;
  }

  async get(key) {
    const object = this.data.get(key);
    return object ? {
      size: object.bytes.byteLength,
      body: object.bytes,
      json: () => JSON.parse(object.bytes.toString()),
    } : null;
  }

  async list({ prefix, cursor }) {
    const entries = [...this.data.values()].filter(({ key }) => key.startsWith(prefix));
    const offset = Number(cursor ?? '0');
    const next = offset + 1;
    return { objects: entries.slice(offset, next), truncated: next < entries.length, cursor: String(next) };
  }

  async delete(keys) {
    for (const key of [keys].flat()) this.data.delete(key);
  }
}

function fixture(bucket = new MockR2()) {
  const env = { SHARES: bucket, SHARE_ADMIN_TOKEN: SECRET };
  const request = (path, options) => worker.fetch(new Request(new URL(path, ORIGIN), options), env);
  const admin = (path = '/api/shares', method = 'GET', data) => request(path, {
    method,
    headers: { Authorization: `Bearer ${SECRET}`, 'Content-Type': 'application/json' },
    body: data === undefined ? undefined : JSON.stringify(data),
  });
  return { bucket, request, admin };
}

const input = (extras = {}) => ({
  title: '山景 <img src=x>',
  expiresIn: '7d',
  photos: [{ title: '第一张照片 <script>1</script>', alt: '风景 " onerror="x', image: EXAMPLE_WEBP }],
  ...extras,
});

test('requires the configured bearer credential to list, create, and revoke shares', async () => {
  const { request, bucket } = fixture();
  assert.equal((await request('/api/shares')).status, 401);
  assert.equal((await request('/api/shares', { method: 'POST', body: '{}' })).status, 401);
  assert.equal((await request(`/api/shares/${'a'.repeat(64)}`, { method: 'DELETE' })).status, 401);
  const headers = { Authorization: `Bearer ${SECRET.replace('test', 'fake')}` };
  assert.equal((await request('/api/shares', { headers })).status, 401);
  assert.equal(bucket.data.size, 0);
});

test('creates isolated galleries and provides direct access only to their included images', async () => {
  const { request, admin } = fixture();
  const created = await admin(undefined, 'POST', input());
  assert.equal(created.status, 201);
  const share = await created.json();
  assert.match(share.id, /^[0-9a-f]{64}$/);
  assert.equal(share.photoCount, 1);
  assert.equal(share.url, `${ORIGIN}/s/${share.id}`);
  assert.equal(Date.parse(share.expiresAt) - Date.parse(share.createdAt), 7 * 24 * 60 * 60 * 1000);

  const other = await (await admin(undefined, 'POST', input({ title: '另一个分享', expiresIn: 'never' }))).json();
  assert.equal(other.expiresAt, null);
  assert.notEqual(other.id, share.id);
  const { shares } = await (await admin()).json();
  assert.equal(shares.length, 2);
  assert.deepEqual(shares.find(({ id }) => id === share.id), share);

  const page = await request(share.url);
  assert.equal(page.status, 200);
  assert.match(page.headers.get('cache-control'), /no-store/);
  assert.equal(page.headers.get('referrer-policy'), 'no-referrer');
  assert.match(page.headers.get('x-robots-tag'), /noindex/);
  assert.match(page.headers.get('content-security-policy'), /default-src 'none'/);
  const html = await page.text();
  assert.match(html, /山景 &lt;img src=x&gt;/);
  assert.match(html, /第一张照片 &lt;script&gt;1&lt;\/script&gt;/);
  assert.match(html, /风景 &quot; onerror=&quot;x/);
  assert.doesNotMatch(html, new RegExp(other.id));

  const imageUrl = `${share.url}/images/0.webp`;
  const image = await request(imageUrl);
  assert.equal(image.status, 200);
  assert.equal(image.headers.get('content-type'), 'image/webp');
  assert.match(image.headers.get('cache-control'), /no-store/);
  assert.deepEqual(Buffer.from(await image.arrayBuffer()), Buffer.from(EXAMPLE_WEBP, 'base64'));
  const head = await request(imageUrl, { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(await head.text(), '');
  assert.equal((await request(`${share.url}/images/00.webp`)).status, 404);
  assert.equal((await request(`${share.url}/images/1.webp`)).status, 404);
  assert.equal((await request(`/s/${'a'.repeat(64)}/images/0.webp`)).status, 404);
  assert.equal((await request('/images/0.webp')).status, 404);
});

test('checks expiry on each visit and revokes a gallery and image together', async () => {
  const { request, admin, bucket } = fixture();
  const share = await (await admin(undefined, 'POST', input())).json();
  const key = `manifests/${share.id}.json`;
  const record = bucket.data.get(key);
  const manifest = JSON.parse(record.bytes.toString());
  await bucket.put(key, JSON.stringify({ ...manifest, expiresAt: '2000-01-01T00:00:00.000Z' }));
  assert.equal((await request(share.url)).status, 404);
  assert.equal((await request(`${share.url}/images/0.webp`)).status, 404);
  await bucket.put(key, JSON.stringify(manifest));
  assert.equal((await request(`${share.url}/images/0.webp`)).status, 200);

  assert.equal((await admin(`/api/shares/${share.id}`, 'DELETE')).status, 204);
  assert.equal((await request(share.url)).status, 404);
  assert.equal((await request(`${share.url}/images/0.webp`)).status, 404);
  assert.equal((await request(`${share.url}/images/0.webp`, { method: 'HEAD' })).status, 404);
  assert.equal(bucket.data.size, 0);
  assert.equal((await admin(`/api/shares/${share.id}`, 'DELETE')).status, 204);
});

test('keeps staged files inaccessible until the complete share becomes visible', async () => {
  let start;
  let resume;
  const hasStaged = new Promise((resolve) => { start = resolve; });
  const wait = new Promise((resolve) => { resume = resolve; });
  const bucket = new MockR2();
  const put = bucket.put.bind(bucket);
  bucket.put = async (key, ...args) => {
    await put(key, ...args);
    if (key.startsWith('images/')) {
      start(key.split('/')[1]);
      await wait;
    }
  };
  const { request, admin } = fixture(bucket);
  const creation = admin(undefined, 'POST', input());
  const id = await hasStaged;
  try {
    assert.equal((await request(`/s/${id}`)).status, 404);
    assert.equal((await request(`/s/${id}/images/0.webp`)).status, 404);
    assert.deepEqual(await (await admin()).json(), { shares: [] });
  } finally {
    resume();
  }
  assert.equal((await creation).status, 201);
  assert.equal((await request(`/s/${id}/images/0.webp`)).status, 200);
});

test('rejects invalid or metadata-bearing photos and removes previously staged bytes', async () => {
  const { admin, bucket } = fixture();
  const file = Buffer.concat([Buffer.from(EXAMPLE_WEBP, 'base64'), Buffer.from('EXIF\0\0\0\0')]);
  file.writeUInt32LE(file.length - 8, 4);
  const failed = await admin(undefined, 'POST', input({
    photos: [{ image: EXAMPLE_WEBP }, { image: file.toString('base64') }],
  }));
  assert.equal(failed.status, 400);
  assert.equal(bucket.data.size, 0);
  assert.equal((await admin(undefined, 'POST', input({ photos: [{ image: 'invalid' }] }))).status, 400);
  assert.equal((await admin(undefined, 'POST', input({ photos: [] }))).status, 400);
});
