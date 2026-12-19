import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

async function inventory(root) {
  const files = [];
  // Bound concurrent disk reads on external volumes.
  const albums = await fs.readdir(root, { withFileTypes: true }).catch(error => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  for (const album of albums) {
    if (!album.isDirectory()) continue;
    const base = path.join(root, album.name);
    const entries = await fs.readdir(base, { recursive: true, withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile() || !/\.(avif|webp|mp4)$/.test(entry.name)) continue;
      const file = path.join(entry.parentPath, entry.name);
      files.push({ file, album: album.name, name: entry.name });
    }
  }
  for (let i = 0; i < files.length; i += 32) {
    await Promise.all(files.slice(i, i + 32).map(async (item) => {
      item.bytes = (await fs.stat(item.file)).size;
    }));
  }
  return files;
}

export async function storageStats(root) {
  const stats = { images: 0, large: 0, videos: 0, liveCount: 0, albums: {} };
  for (const { album, name, bytes } of await inventory(root)) {
    stats.albums[album] = (stats.albums[album] ?? 0) + bytes;
    if (name.endsWith('.mp4')) {
      stats.videos += bytes;
      stats.liveCount++;
    } else {
      stats.images += bytes;
      if (Number(/^w(\d+)/.exec(name)?.[1]) > 2400) stats.large += bytes;
    }
  }
  return stats;
}

// Only merge identical build outputs. Editor records and per-photo live clips stay independent.
export async function shareImages(directory) {
  const dist = fileURLToPath(directory);
  if (path.resolve(dist) === path.resolve('public')) throw new Error('构建目录不能使用 public');
  const root = path.join(dist, 'photos');
  const groups = new Map();
  for (const image of await inventory(root)) {
    if (!/^w\d+\.(webp|avif)$/.test(image.name)) continue;
    const key = image.name + ':' + image.bytes;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(image);
  }
  const aliases = new Map();
  let saved = 0;
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const seen = new Map();
    for (const { file, bytes } of group.sort((a, b) => a.file.localeCompare(b.file))) {
      const digest = createHash('sha256').update(await fs.readFile(file)).digest('hex');
      const url = '/photos/' + path.relative(root, file).split(path.sep).join('/');
      if (!/^\/photos\/[a-z0-9-]+\/[a-zA-Z0-9._-]+\//.test(url)) continue;
      if (seen.has(digest)) {
        aliases.set(url, seen.get(digest));
        saved += bytes;
      } else seen.set(digest, url);
    }
  }
  if (!aliases.size) return;
  for (const file of await fs.readdir(dist, { recursive: true })) {
    if (!/\.(html|xml|js|json|css)$/.test(file)) continue;
    const target = path.join(dist, file);
    const content = await fs.readFile(target, 'utf8');
    const updated = content.replace(/\/photos\/[^/"'\s]+\/[^/"'\s]+\/w\d+\.(?:avif|webp)/g, url => aliases.get(url) ?? url);
    if (updated !== content) await fs.writeFile(target, updated);
  }
  for (const url of aliases.keys()) await fs.unlink(path.join(dist, url));
  console.log(`[photos] 复用 ${aliases.size} 个相同图片文件，节省 ${(saved / 1e6).toFixed(1)} MB`);
}
