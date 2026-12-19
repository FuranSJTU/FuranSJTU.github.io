// 相册 / 分组 / 照片 / 回收站 的数据操作（被 server.mjs 调用）
import { promises as fs } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import {
  assets, dataPath, groupsPath, homepagePath, now, originals, readJson, required, SLUG_RE, slugify, text, trash, transaction, writeJson,
} from './lib.mjs';

import { renderLiveVideo } from './live.mjs';
import { setFeatured, withQualityUpdate } from './quality.mjs';

export const load = async () => Promise.all([readJson(dataPath), readJson(groupsPath)]);

/** 照片在相册内的展示顺序：自定义 order 优先，其次拍摄日期倒序 */
export function sortPhotos(list) {
  return [...list].sort((a, b) => {
    if (a.order !== undefined || b.order !== undefined) {
      if (a.order === undefined) return 1;
      if (b.order === undefined) return -1;
      if (a.order !== b.order) return a.order - b.order;
    }
    return b.takenAt.localeCompare(a.takenAt) || a.id.localeCompare(b.id);
  });
}

async function touchKeep(slug) {
  await fs.mkdir(path.join(originals, slug), { recursive: true });
  await fs.writeFile(path.join(originals, slug, '.gitkeep'), '');
}

// ---------------------------------------------------------------- 相册

export async function albumAction(request, data, groups) {
  const albums = data.categories;
  const current = albums.find((c) => c.slug === request.slug);
  const description = String(request.description ?? '').replace(/\r\n?/g, '\n').slice(0, 300);

  if (request.action === 'album-create') {
    const label = required(request.label, '相册名称');
    let slug = request.slug ? String(request.slug).trim() : slugify(label);
    if (!SLUG_RE.test(slug)) throw new Error('相册标识只能用小写字母、数字和连字符。');
    if (albums.some((c) => c.slug === slug)) throw new Error(`标识「${slug}」已被使用，请换一个。`);
    albums.push({ slug, label, ...(description.trim() ? { description } : {}) });
    await transaction(async (tx) => {
      await tx.write(dataPath, data);
      await touchKeep(slug);
    });
    return { slug };
  }

  if (request.action === 'album-update') {
    if (!current) throw new Error('相册不存在。');
    current.label = required(request.label, '相册名称');
    if (description.trim()) current.description = description;
    else delete current.description;
    if (request.coverPhoto) {
      const photo = data.photos.find((p) => p.id === request.coverPhoto);
      if (!photo || photo.category !== current.slug) throw new Error('封面照片必须属于这个相册。');
      current.coverPhoto = request.coverPhoto;
    } else delete current.coverPhoto;
    return transaction((tx) => tx.write(dataPath, data));
  }

  if (request.action === 'album-reorder') {
    const order = Array.isArray(request.order) ? request.order : [];
    const set = new Set(albums.map((c) => c.slug));
    if (order.length !== albums.length || order.some((s) => !set.has(s))) throw new Error('排序列表与现有相册不一致，请刷新后重试。');
    data.categories = order.map((slug) => albums.find((c) => c.slug === slug));
    return transaction((tx) => tx.write(dataPath, data));
  }

  if (request.action === 'album-delete') {
    if (!current) throw new Error('相册不存在。');
    const count = data.photos.filter((p) => p.category === current.slug).length;
    if (count) throw new Error(`相册里还有 ${count} 张照片，请先把它们移到其他相册。`);
    data.categories = albums.filter((c) => c !== current);
    delete groups[current.slug];
    const keep = path.join(originals, current.slug, '.gitkeep');
    const hadKeep = await fs.stat(keep).then(() => true, () => false);
    return transaction(async (tx) => {
      await tx.write(dataPath, data);
      await tx.write(groupsPath, groups);
      if (hadKeep) await tx.move(keep, path.join(trash, 'keeps', `${current.slug}.gitkeep`));
    });
  }

  throw new Error('未知的相册操作。');
}

export async function homepageAction(request, data) {
  if (!Number.isSafeInteger(request.albumPreviewCount) || request.albumPreviewCount < 0) {
    throw new Error('每个相册的目标照片数请输入 0 或更大的整数。');
  }
  const settings = await readJson(homepagePath);
  settings.albumPreviewCount = request.albumPreviewCount;
  const { featuredOrder } = request;
  if (featuredOrder === undefined) return transaction((tx) => tx.write(homepagePath, settings));

  const knownIds = new Set(data.photos.map((photo) => photo.id));
  if (!Array.isArray(featuredOrder) || new Set(featuredOrder).size !== featuredOrder.length
      || featuredOrder.some((id) => !knownIds.has(id))) {
    throw new Error('精选列表包含重复或已移除的照片，请重新打开窗口。');
  }
  settings.featuredOrder = featuredOrder;
  const chosen = new Set(featuredOrder);
  return withQualityUpdate(async (tx, scratch) => {
    for (const photo of data.photos) {
      await setFeatured(tx, scratch, photo, chosen.has(photo.id));
    }
    await tx.write(dataPath, data);
    await tx.write(homepagePath, settings);
  });
}

// ---------------------------------------------------------------- 分组

export async function groupAction(request, data, groups) {
  const category = request.category;
  if (!data.categories.some(({ slug }) => slug === category)) throw new Error('请选择有效的相册。');
  const sections = groups[category] ??= [];
  const group = sections.find(({ id }) => id === request.id);

  if (request.action === 'group-save') {
    const fields = {
      title: required(request.title, '分组标题'),
      description: text(request.description),
      reflection: text(request.reflection),
    };
    if (group) Object.assign(group, fields);
    else sections.push({ id: randomUUID(), ...fields, photoIds: [] });
    return transaction((tx) => tx.write(groupsPath, groups));
  }

  if (request.action === 'group-reorder') {
    const order = Array.isArray(request.order) ? request.order : [];
    if (order.length !== sections.length || order.some((id) => !sections.some((s) => s.id === id))) throw new Error('分组排序与现有分组不一致，请刷新后重试。');
    groups[category] = order.map((id) => sections.find((s) => s.id === id));
    return transaction((tx) => tx.write(groupsPath, groups));
  }

  if (request.action === 'group-delete') {
    if (!group) throw new Error('这个分组已不存在。');
    groups[category] = sections.filter((s) => s !== group);
    return transaction((tx) => tx.write(groupsPath, groups));
  }

  throw new Error('未知的分组操作。');
}

// ---------------------------------------------------------------- 照片

function setGroup(photo, groupId, groups) {
  const options = groups[photo.category] ?? [];
  const target = options.find(({ id }) => id === groupId);
  if (groupId && !target) throw new Error('这个分组已不存在。');
  for (const section of options) {
    if (section !== target) section.photoIds = section.photoIds.filter((id) => id !== photo.id);
  }
  if (target && !target.photoIds.includes(photo.id)) target.photoIds.push(photo.id);
}

function optionalTags(value) {
  const raw = Array.isArray(value) ? value : String(value ?? '').split(/[,，、\n]+/);
  const tags = [];
  const seen = new Set();
  for (const item of raw) {
    const tag = String(item ?? '').trim();
    if (!tag || seen.has(tag)) continue;
    if (tag.length > 20) throw new Error('单个标签不能超过 20 个字。');
    seen.add(tag);
    tags.push(tag);
    if (tags.length > 12) throw new Error('每张照片最多添加 12 个标签。');
  }
  return tags;
}

function optionalLocation(value) {
  const location = String(value ?? '').trim();
  if (location.length > 80) throw new Error('地点不能超过 80 个字。');
  return location;
}

export async function photoAction(request, data, groups) {
  const { action, category } = request;
  if (action === 'photo-reorder') {
    const order = Array.isArray(request.order) ? request.order : [];
    const albumPhotos = data.photos.filter((p) => p.category === category);
    if (!albumPhotos.length) throw new Error('这个相册还没有照片。');
    if (order.length !== albumPhotos.length) throw new Error('排序需要包含相册内的全部照片，请刷新后重试。');
    const index = new Map(order.map((id, i) => [id, i]));
    if (albumPhotos.some((p) => !index.has(p.id))) throw new Error('排序中包含不属于该相册的照片。');
    for (const photo of albumPhotos) photo.order = index.get(photo.id);
    return transaction((tx) => tx.write(dataPath, data));
  }
  const ids = Array.isArray(request.ids) ? request.ids : request.id ? [request.id] : [];
  const picked = ids.map((id) => data.photos.find((p) => p.id === id && (!category || p.category === category)));
  if (!ids.length || picked.some((p) => !p)) throw new Error('选择的照片已不存在，请刷新后重试。');

  if (action === 'photo-edit') {
    const photo = picked[0];
    photo.title = required(request.title, '标题');
    const location = optionalLocation(request.location);
    if (location) photo.location = location;
    else delete photo.location;
    if (request.tags !== undefined) {
      const tags = optionalTags(request.tags);
      if (tags.length) photo.tags = tags;
      else delete photo.tags;
    }
    photo.alt = String(request.alt ?? '').trim() || photo.title;
    photo.description = String(request.description ?? '').trim();
    setGroup(photo, request.group, groups);
    return withQualityUpdate(async (tx, scratch) => {
      if (typeof request.featured === 'boolean') await setFeatured(tx, scratch, photo, request.featured);
      if (request.live !== undefined) {
        await renderLiveVideo(request.live, scratch, path.join(scratch, 'live.mp4'), path.join(assets, photo.id, 'w400.webp'), photo.fullQuality);
        const destination = path.join(assets, photo.id, 'live.mp4');
        await tx.move(destination, path.join(scratch, 'previous.mp4'), true);
        await tx.move(path.join(scratch, 'live.mp4'), destination);
        photo.live = true;
      }
      await tx.write(dataPath, data);
      await tx.write(groupsPath, groups);
    });
  }

  if (action === 'photo-featured') {
    return withQualityUpdate(async (tx, scratch) => {
      for (const photo of picked) await setFeatured(tx, scratch, photo, request.featured !== false);
      await tx.write(dataPath, data);
    });
  }

  if (action === 'photo-tags') {
    const tags = optionalTags(request.tags);
    for (const photo of picked) {
      if (tags.length) photo.tags = [...tags];
      else delete photo.tags;
    }
    return transaction((tx) => tx.write(dataPath, data));
  }

  if (action === 'photo-location') {
    const location = optionalLocation(request.location);
    for (const photo of picked) {
      if (location) photo.location = location;
      else delete photo.location;
    }
    return transaction((tx) => tx.write(dataPath, data));
  }

  if (action === 'photo-group') {
    for (const photo of picked) setGroup(photo, request.group, groups);
    return transaction(async (tx) => {
      await tx.write(dataPath, data);
      await tx.write(groupsPath, groups);
    });
  }

  if (action === 'photo-move') {
    const target = request.target;
    if (!data.categories.some(({ slug }) => slug === target)) throw new Error('目标相册不存在。');
    if (target === category) throw new Error('照片已经在这个相册里。');
    if (picked.some((p) => p.category !== picked[0].category)) throw new Error('批量移动只能选择同一相册的照片。');
    const source = picked[0].category;
    return movePhotos(data, groups, source, target, picked.map((p) => p.id));
  }

  if (action === 'photo-remove') {
    return removePhotos(data, groups, picked);
  }

  throw new Error('未知的照片操作。');
}

/** 跨相册移动：产物目录、原图、ID、分组、封面一起迁移，旧 ID 不保留重定向（编辑器会提示引用） */
export async function movePhotos(data, groups, from, to, ids) {
  const photos = ids.map((id) => data.photos.find((p) => p.id === id && p.category === from));
  if (photos.some((p) => !p)) throw new Error('要移动的照片已不存在。');
  const remap = new Map();
  for (const photo of photos) {
    const stem = photo.id.slice(from.length + 1);
    remap.set(photo.id, `${to}/${stem}`);
    photo.id = `${to}/${stem}`;
    photo.category = to;
    for (const variants of Object.values(photo.src)) {
      variants.avif = `/photos/${photo.id}/${path.posix.basename(variants.avif)}`;
      variants.webp = `/photos/${photo.id}/${path.posix.basename(variants.webp)}`;
    }
    for (const section of groups[from] ?? []) section.photoIds = section.photoIds.filter((id) => !ids.includes(id));
  }
  // 原相册封面指向被移走的照片 → 清除
  const src = data.categories.find((c) => c.slug === from);
  if (src?.coverPhoto && ids.includes(src.coverPhoto)) delete src.coverPhoto;
  const homepage = await readJson(homepagePath).catch(() => null);
  const featuredChanged = Array.isArray(homepage?.featuredOrder)
    && homepage.featuredOrder.some((id) => remap.has(id));
  if (featuredChanged) {
    homepage.featuredOrder = homepage.featuredOrder.map((id) => remap.get(id) ?? id);
  }
  return transaction(async (tx) => {
    for (const [oldId, newId] of remap) {
      const stem = oldId.slice(from.length + 1);
      await tx.move(path.join(assets, from, stem), path.join(assets, to, stem));
      await tx.move(path.join(originals, from, photoFilename(data, newId)), path.join(originals, to, photoFilename(data, newId)), true);
    }
    await tx.write(dataPath, data);
    await tx.write(groupsPath, groups);
    if (featuredChanged) await tx.write(homepagePath, homepage);
    await fs.mkdir(path.join(originals, to), { recursive: true });
  });
}

const photoFilename = (data, id) => data.photos.find((p) => p.id === id)?.filename ?? '';

export async function removePhotos(data, groups, picked) {
  const archive = path.join(trash, randomUUID());
  for (const photo of picked) {
    const stem = photo.id.slice(photo.category.length + 1);
    if (!stem || path.basename(stem) !== stem || !photo.filename || path.basename(photo.filename) !== photo.filename) throw new Error('照片的存储路径有误。');
  }
  const records = picked.map((photo) => ({ ...photo, removedAt: now() }));
  data.photos = data.photos.filter((p) => !picked.includes(p));
  for (const category of Object.keys(groups)) {
    for (const group of groups[category]) group.photoIds = group.photoIds.filter((id) => !picked.some((p) => p.id === id));
  }
  for (const album of data.categories) {
    if (album.coverPhoto && picked.some((p) => p.id === album.coverPhoto)) delete album.coverPhoto;
  }
  const removedIds = new Set(picked.map((p) => p.id));
  const homepage = await readJson(homepagePath).catch(() => null);
  const featuredChanged = Array.isArray(homepage?.featuredOrder)
    && homepage.featuredOrder.some((id) => removedIds.has(id));
  if (featuredChanged) {
    homepage.featuredOrder = homepage.featuredOrder.filter((id) => !removedIds.has(id));
  }
  return transaction(async (tx) => {
    for (const photo of picked) {
      const stem = photo.id.slice(photo.category.length + 1);
      await tx.move(path.join(originals, photo.category, photo.filename), path.join(archive, 'originals', photo.category, photo.filename), true);
      await tx.move(path.join(assets, photo.category, stem), path.join(archive, 'images', photo.category, stem), true);
    }
    await fs.writeFile(path.join(archive, 'records.json'), JSON.stringify(records, null, 2));
    await tx.write(dataPath, data);
    await tx.write(groupsPath, groups);
    if (featuredChanged) await tx.write(homepagePath, homepage);
  });
}

// ---------------------------------------------------------------- 回收站

export async function trashList() {
  await fs.mkdir(trash, { recursive: true });
  const items = [];
  for (const entry of await fs.readdir(trash, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const dir = path.join(trash, entry.name);
    const recordFile = path.join(dir, 'records.json');
    const recordRaw = await fs.readFile(recordFile, 'utf8').then(JSON.parse, () => null);
    if (recordRaw) {
      for (const r of recordRaw) items.push({ key: entry.name, type: 'photo', id: r.id, title: r.title, category: r.category, removedAt: r.removedAt });
      continue;
    }
    const meta = await fs.readFile(path.join(dir, 'post.json'), 'utf8').then(JSON.parse, () => null);
    if (meta) items.push({ key: entry.name, type: 'post', id: meta.id, title: meta.title, removedAt: meta.removedAt });
  }
  return items.sort((a, b) => b.removedAt.localeCompare(a.removedAt));
}

export async function trashRestore(key, data, _groups) {
  if (!/^[a-f0-9-]{36}$/.test(key)) throw new Error('回收站条目无效。');
  const dir = path.join(trash, key);
  const recordRaw = await fs.readFile(path.join(dir, 'records.json'), 'utf8').then(JSON.parse, () => null);
  if (recordRaw) {
    const restored = [];
    for (const r of recordRaw) {
      if (data.photos.some((p) => p.id === r.id)) throw new Error(`照片「${r.title}」已存在于相册中，无法恢复。`);
      const album = data.categories.find((c) => c.slug === r.category);
      if (!album) throw new Error(`原相册「${r.category}」已删除，请先重新创建同名相册。`);
      const stem = r.id.slice(r.category.length + 1);
      await fs.mkdir(path.join(assets, r.category), { recursive: true });
      await fs.rename(path.join(dir, 'images', r.category, stem), path.join(assets, r.category, stem));
      await fs.mkdir(path.join(originals, r.category), { recursive: true });
      await fs.rename(path.join(dir, 'originals', r.category, r.filename), path.join(originals, r.category, r.filename));
      data.photos.push(r);
      delete r.removedAt;
      restored.push(r);
    }
    await writeJson(dataPath, data);
    await fs.rm(dir, { recursive: true, force: true });
    return restored.length;
  }
  const meta = await fs.readFile(path.join(dir, 'post.json'), 'utf8').then(JSON.parse, () => null);
  if (meta) {
    const file = path.join(blogDirFor(), `${meta.id}.md`);
    if (await fs.stat(file).then(() => true, () => false)) throw new Error('已存在同名文章。');
    await fs.writeFile(file, await fs.readFile(path.join(dir, 'post.md')));
    await fs.rm(dir, { recursive: true, force: true });
    return 1;
  }
  throw new Error('回收站条目无法识别。');
}

const blogDirFor = () => path.join(path.dirname(dataPath), '..', 'content', 'blog');

export async function trashPurge(key) {
  if (!/^[a-f0-9-]{36}$/.test(key)) throw new Error('回收站条目无效。');
  await fs.rm(path.join(trash, key), { recursive: true, force: true });
}
