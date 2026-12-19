import { promises as fs } from 'node:fs';
import path from 'node:path';
import { assets, originals, readJson, sha, transaction } from './lib.mjs';
import { withUploadScratch } from './live.mjs';

// Update the optional full-width pair in the same transaction as the selection.
// Verify the local master before discarding or recreating either format.
export async function setFeatured(tx, scratch, photo, featured) {
  if (Boolean(photo.featured) === featured) return;
  photo.featured = featured;
  const width = Math.floor(photo.width / 100) * 100;
  if (!photo.src || photo.fullQuality || !(width > 2400) || Boolean(photo.src[width]) === featured) return;
  const dir = path.join(assets, photo.id);
  const source = path.join(originals, photo.category, photo.filename);
  const master = await fs.readFile(source).catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (!master || (await readJson(path.join(dir, '.meta.json'))).fingerprint !== sha(master)) {
    if (featured) throw new Error(`「${photo.title}」缺少匹配的本地原图，请先恢复原图再生成超清档。`);
    return;
  }
  const temp = path.join(scratch, photo.id);
  const name = 'w' + width;
  if (!featured) {
    for (const format of ['avif', 'webp']) {
      const file = name + '.' + format;
      await tx.move(path.join(dir, file), path.join(temp, file));
    }
    delete photo.src[width];
    return;
  }
  const { default: sharp } = await import('sharp');
  await fs.mkdir(temp, { recursive: true });
  const image = sharp(master).autoOrient().resize({ width });
  const pair = {};
  for (const format of ['avif', 'webp']) {
    const file = name + '.' + format;
    const result = image.clone();
    if (format === 'avif') result.avif({ quality: 48, effort: 3 });
    else result.webp({ quality: 72, effort: 6 });
    await result.toFile(path.join(temp, file));
    await tx.move(path.join(temp, file), path.join(dir, file));
    pair[format] = '/photos/' + photo.id + '/' + file;
  }
  photo.src[width] = pair;
}

export function withQualityUpdate(save) {
  return withUploadScratch(scratch => transaction(tx => save(tx, scratch)));
}
