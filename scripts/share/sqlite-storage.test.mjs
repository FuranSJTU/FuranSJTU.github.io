import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { SQLiteShareStorage } from './sqlite-storage.mjs';
import worker from './worker.mjs';

const MIB = 1024 * 1024;
const FIXTURE = 'UklGRjoAAABXRUJQVlA4IC4AAADQAQCdASoCAAIAAUAmJaACdLoB+AADsAD+3tY/8/M7txf1W/+ysfSsfSsfr0AA';

function sqlite(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const storage = {
    sql: {
      exec(query, ...parameters) {
        const bindings = parameters.map((value) => value instanceof ArrayBuffer ? new Uint8Array(value) : value);
        return db.prepare(query).all(...bindings);
      },
    },
    transactionSync(action) {
      db.exec('BEGIN');
      try {
        const result = action();
        db.exec('COMMIT');
        return result;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
  };
  return { db, storage, bucket: new SQLiteShareStorage(storage) };
}

test('persists and reassembles 4 MiB photos in 1 MiB chunks', async (t) => {
  const { db, storage, bucket } = sqlite(t);
  const key = `images/${'a'.repeat(64)}/0.webp`;
  const bytes = new Uint8Array(4 * MIB + 64).subarray(32, 4 * MIB + 32);
  for (let index = 0; index < bytes.length; index += 8191) bytes[index] = index % 251;
  await bucket.put(key, bytes);

  const result = db.prepare('SELECT position, length(bytes) AS size FROM share_chunks ORDER BY position').all();
  assert.deepEqual(result.map(({ position, size }) => [position, size]), [[0, MIB], [MIB, MIB], [2 * MIB, MIB], [3 * MIB, MIB]]);
  const reopened = new SQLiteShareStorage(storage);
  assert.equal((await reopened.head(key)).size, bytes.length);
  assert.deepEqual((await reopened.get(key)).body, bytes);

  db.exec(`CREATE TRIGGER reject_chunk BEFORE INSERT ON share_chunks
    WHEN NEW.position > 0 BEGIN SELECT RAISE(ABORT, 'forced failure'); END`);
  await assert.rejects(reopened.put(key, new Uint8Array(2 * MIB)), /forced failure/);
  assert.deepEqual((await reopened.get(key)).body, bytes);
  await reopened.put(key, new Uint8Array([4, 5]));
  assert.deepEqual((await reopened.get(key)).body, new Uint8Array([4, 5]));
  await reopened.delete(key);
  assert.equal(await reopened.get(key), null);
  assert.equal(db.prepare('SELECT count(*) AS total FROM share_chunks').get().total, 0);
});

test('lists key prefixes with stable cursors and does not mix share records with image bytes', async (t) => {
  const { bucket } = sqlite(t);
  for (let index = 0; index <= 102; index++) {
    const id = index.toString(16).padStart(64, '0');
    await bucket.put(`manifests/${id}.json`, '{}', { customMetadata: { summary: String(index) } });
  }
  const imagePrefix = `images/${'a'.repeat(64)}/`;
  const otherImage = `images/${'b'.repeat(64)}/0.webp`;
  await bucket.put(`${imagePrefix}0.webp`, new Uint8Array([1]));
  await bucket.put(otherImage, new Uint8Array([2]));
  const first = await bucket.list({ prefix: 'manifests/' });
  assert.equal(first.objects.length, 100);
  assert.equal(first.truncated, true);
  const rest = await bucket.list({ prefix: 'manifests/', cursor: first.cursor });
  assert.deepEqual(rest.objects.map((item) => item.customMetadata.summary), ['100', '101', '102']);
  assert.equal(rest.truncated, false);
  assert.deepEqual((await bucket.list({ prefix: imagePrefix })).objects.map(({ key }) => key), [`${imagePrefix}0.webp`]);
});

test('creates a share through the Worker and enforces expiry and revocation with SQLite storage', async (t) => {
  const { db, bucket } = sqlite(t);
  const env = { SHARES: bucket, SHARE_ADMIN_TOKEN: 'test-only-admin-token-with-32-chars' };
  const call = (path, options) => worker.fetch(new Request(new URL(path, 'https://photos.example.test'), options), env);
  const headers = { Authorization: `Bearer ${env.SHARE_ADMIN_TOKEN}`, 'Content-Type': 'application/json' };
  const created = await call('/api/shares', {
    method: 'POST',
    headers,
    body: JSON.stringify({ title: '照片分享', expiresIn: '7d', photos: [{ image: FIXTURE }] }),
  });
  assert.equal(created.status, 201);
  const share = await created.json();
  assert.deepEqual(await (await call('/api/shares', { headers })).json(), { shares: [share] });
  const image = `${share.url}/images/0.webp`;
  assert.equal((await call(share.url)).status, 200);
  assert.deepEqual(Buffer.from(await (await call(image)).arrayBuffer()), Buffer.from(FIXTURE, 'base64'));

  const key = `manifests/${share.id}.json`;
  const original = await (await bucket.get(key)).json();
  await bucket.put(key, JSON.stringify({ ...original, expiresAt: '2000-01-01T00:00:00Z' }));
  assert.equal((await call(share.url)).status, 404);
  assert.equal((await call(image)).status, 404);
  await bucket.put(key, JSON.stringify(original));
  assert.equal((await call(`/api/shares/${share.id}`, { method: 'DELETE', headers })).status, 204);
  assert.equal((await call(share.url)).status, 404);
  assert.equal((await call(image, { method: 'HEAD' })).status, 404);
  assert.equal(db.prepare('SELECT count(*) AS total FROM share_chunks').get().total, 0);
});
