import { test } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { sync, paths, active, origin } from './oss.mjs';

test('only indexed renditions, anonymous verification, atomic activation and incremental updates', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'furan-oss-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const data = path.join(root, 'src/data');
  const dir = path.join(root, 'public/photos/album/test');
  await fs.mkdir(data, { recursive: true });
  await fs.mkdir(dir, { recursive: true });
  const pair = { webp: '/photos/album/test/w400.webp', avif: '/photos/album/test/w400.avif' };
  const photo = { id: 'album/test', live: true, src: { 400: pair } };
  assert.throws(() => paths([{ ...photo, id: '../secret' }]));
  assert.throws(() => paths([{ ...photo, src: { 400: { ...pair, avif: '/originals/x.avif' } } }]));
  await fs.writeFile(path.join(data, 'photos.json'), JSON.stringify({photos:[photo]}));
  await fs.writeFile(path.join(data, 'oss.json'), '{"origin":"","files":{}}');
  for (const file of ['w400.webp', 'w400.avif', 'live.mp4', '.meta.json', 'raw.mov']) {
    await fs.writeFile(path.join(dir,file), file.repeat(20));
  }
  const auth = { id: 'test', secret: 'test' };
  const uploaded = new Map();
  let broken = true;
  const send = async (url, options) => {
    assert.ok(url.startsWith(origin + '/photos/'));
    if (options.method === 'PUT') {
      assert.match(options.headers.authorization, /^OSS4-HMAC-SHA256 Credential=test\//);
      assert.equal(options.headers['x-oss-forbid-overwrite'], 'true');
      const { body, headers } = options;
      uploaded.set(url, { body, type:headers['content-type'] });
      return new Response(null, {status:200});
    }
    assert.equal(options.headers?.authorization, undefined);
    const { body, type } = uploaded.get(url);
    if (options.method === 'HEAD') return new Response(null, {status:broken ? 403 : 200, headers:{
      'content-type':type, 'content-length':String(body.length), etag:createHash('md5').update(body).digest('hex'),
    }});
    if (type !== 'video/mp4') return new Response(body);
    assert.equal(options.headers.Range, 'bytes=0-63');
    return new Response(body.subarray(0,64), {status:206, headers:{'content-range':'bytes 0-63/'+body.length}});
  };
  await assert.rejects(sync(root,{auth,send}), /403/);
  assert.equal(await active(root), false);
  broken = false;
  assert.equal((await sync(root,{auth,send,sample:true})).checked, 3);
  assert.equal(await active(root), false);
  assert.equal((await sync(root,{auth,send})).checked, 3);
  assert.equal(uploaded.size, 3);
  assert.equal(await active(root), true);
  assert.equal((await sync(root,{auth,send})).checked, 0);
  await fs.appendFile(path.join(dir,'live.mp4'), 'updated');
  assert.equal((await sync(root,{auth,send})).checked, 1);
  await fs.rename(path.join(dir,'w400.webp'), path.join(dir,'old.webp'));
  await fs.symlink(path.join(dir,'old.webp'),path.join(dir,'w400.webp'));
  await assert.rejects(sync(root,{auth,send}), /符号链接/);
});
