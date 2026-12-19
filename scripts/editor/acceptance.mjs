// 编辑器服务端自动验收（在临时副本上执行，不触碰真实数据）
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';

const repo = process.argv[2] ?? process.cwd();
const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'editor-test-'));
const dataDir = path.join(tmp, 'src/data');
const blogDir = path.join(tmp, 'src/content/blog');
await fs.mkdir(dataDir, { recursive: true });
await fs.mkdir(blogDir, { recursive: true });
await fs.mkdir(path.join(tmp, 'scripts/editor'), { recursive: true });
await fs.mkdir(path.join(tmp, 'originals'), { recursive: true });
await fs.mkdir(path.join(tmp, 'public/photos'), { recursive: true });
for (const f of ['lib.mjs', 'actions.mjs', 'posts.mjs', 'live.mjs', 'quality.mjs']) await fs.copyFile(path.join(repo, 'scripts/editor', f), path.join(tmp, 'scripts/editor', f));

const base = JSON.parse(await fs.readFile(path.join(repo, 'src/data/photos.json'), 'utf8'));
const groups = JSON.parse(await fs.readFile(path.join(repo, 'src/data/album-sections.json'), 'utf8'));
const keep = ['first', 'second'].map((stem, index) => ({
  id: 'disney/' + stem, category: 'disney', filename: stem + '.jpg',
  title: '测试照片 ' + index, alt: '测试照片画面', order: index,
}));
for (const section of groups.disney ?? []) section.photoIds = [];
// 为每张测试照片准备占位产物目录和原图
for (const p of keep) {
  const stem = p.id.split('/')[1];
  await fs.mkdir(path.join(tmp, 'public/photos', p.category, stem), { recursive: true });
  await fs.mkdir(path.join(tmp, 'originals', p.category), { recursive: true });
  await fs.writeFile(path.join(tmp, 'originals', p.category, p.filename), 'x');
}
await fs.writeFile(path.join(dataDir, 'photos.json'), JSON.stringify({ categories: base.categories, photos: keep }, null, 2));
await fs.writeFile(path.join(dataDir, 'album-sections.json'), JSON.stringify(groups, null, 2));
await fs.copyFile(path.join(repo, 'src/data/homepage.json'), path.join(dataDir, 'homepage.json'));

const { albumAction, groupAction, homepageAction, photoAction, trashList, trashRestore, trashPurge, load } = await import(path.join(tmp, 'scripts/editor/actions.mjs'));
const { savePost, listPosts, readPost, deletePost, photoReferences } = await import(path.join(tmp, 'scripts/editor/posts.mjs'));

let pass = 0, fail = 0;
async function check(name, fn) {
  try { await fn(); pass++; console.log(`✓ ${name}`); } catch (e) { fail++; console.log(`✗ ${name}: ${e.message}`); }
}

await check('新建相册并持久化', async () => {
  let [d, g] = await load();
  await albumAction({ action: 'album-create', label: '城市漫步' }, d, g);
  const after = (await load())[0];
  assert.ok(after.categories.some((c) => c.label === '城市漫步'));
});

await check('相册改名与简介', async () => {
  let [d, g] = await load();
  const slug = d.categories.find((c) => c.label === '城市漫步').slug;
  await albumAction({ action: 'album-update', slug, label: '街头散步', description: '路边的光' }, d, g);
  const after = (await load())[0];
  const c = after.categories.find((x) => x.slug === slug);
  assert.equal(c.label, '街头散步');
  assert.equal(c.description, '路边的光');
});

await check('相册排序', async () => {
  let [d, g] = await load();
  const order = [...d.categories].reverse().map((c) => c.slug);
  await albumAction({ action: 'album-reorder', order }, d, g);
  assert.deepEqual((await load())[0].categories.map((c) => c.slug), order);
});

await check('非空相册禁止删除', async () => {
  let [d, g] = await load();
  await assert.rejects(() => albumAction({ action: 'album-delete', slug: 'disney' }, d, g), /还有/);
});

await check('删除空相册', async () => {
  let [d, g] = await load();
  const slug = d.categories.find((c) => c.label === '街头散步').slug;
  await albumAction({ action: 'album-delete', slug }, d, g);
  assert.ok(!(await load())[0].categories.some((c) => c.slug === slug));
});

await check('分组新建 / 改名 / 删除', async () => {
  let [d, g] = await load();
  await groupAction({ action: 'group-save', category: 'disney', title: '夜间巡游' }, d, g);
  let [d2, g2] = await load();
  const grp = g2.disney.find((s) => s.title === '夜间巡游');
  assert.ok(grp);
  await groupAction({ action: 'group-save', category: 'disney', id: grp.id, title: '夜间花车', description: '灯亮以后', reflection: '' }, d2, g2);
  const [d3, g3] = await load();
  assert.equal(g3.disney.find((s) => s.id === grp.id).title, '夜间花车');
  await groupAction({ action: 'group-delete', category: 'disney', id: grp.id }, d3, g3);
  assert.ok(!(await load())[1].disney.some((s) => s.id === grp.id));
});

await check('分组排序', async () => {
  let [d, g] = await load();
  const order = g.disney.map((s) => s.id).reverse();
  await groupAction({ action: 'group-reorder', category: 'disney', order }, d, g);
  assert.deepEqual((await load())[1].disney.map((s) => s.id), order);
});

await check('照片编辑 + 分组归属', async () => {
  let [d, g] = await load();
  const photo = d.photos[0];
  const grp = g.disney[0];
  await photoAction({ action: 'photo-edit', id: photo.id, title: '新标题', location: '奇幻城堡', tags: ['城堡', '建筑'], alt: '画面描述文字', description: '说明', group: grp.id, featured: true }, d, g);
  const [d2, g2] = await load();
  const updated = d2.photos.find((p) => p.id === photo.id);
  assert.equal(updated.title, '新标题');
  assert.equal(updated.location, '奇幻城堡');
  assert.deepEqual(updated.tags, ['城堡', '建筑']);
  assert.equal(updated.featured, true);
  assert.ok(g2.disney.find((s) => s.id === grp.id).photoIds.includes(photo.id));
});

await check('批量设置分组、精选与地点', async () => {
  let [d, g] = await load();
  const ids = d.photos.map((p) => p.id);
  const grp = g.disney[0];
  await photoAction({ action: 'photo-group', ids, group: grp.id }, d, g);
  await photoAction({ action: 'photo-featured', ids: [ids[0]], featured: true }, d, g);
  await photoAction({ action: 'photo-location', ids, location: '上海迪士尼' }, d, g);
  await photoAction({ action: 'photo-tags', ids, tags: ['旅行', '打卡'] }, d, g);
  const [d2, g2] = await load();
  assert.ok(ids.every((id) => g2.disney.find((s) => s.id === grp.id).photoIds.includes(id)));
  assert.equal(d2.photos.find((p) => p.id === ids[0]).featured, true);
  assert.ok(d2.photos.every((p) => p.location === '上海迪士尼'));
  assert.ok(d2.photos.every((p) => Array.isArray(p.tags) && p.tags.join(',') === '旅行,打卡'));
  await photoAction({ action: 'photo-location', ids: [ids[0]], location: '' }, d2, g2);
  await photoAction({ action: 'photo-tags', ids: [ids[0]], tags: [] }, d2, g2);
  const [d3] = await load();
  assert.equal('location' in d3.photos.find((p) => p.id === ids[0]), false);
  assert.equal('tags' in d3.photos.find((p) => p.id === ids[0]), false);
});

await check('首页设置与精选排序持久化', async () => {
  let [d] = await load();
  const order = d.photos.map((p) => p.id).reverse();
  await homepageAction({ action: 'homepage-settings', albumPreviewCount: 8, featuredOrder: order }, d);
  const [d2] = await load();
  const hp = JSON.parse(await fs.readFile(path.join(dataDir, 'homepage.json'), 'utf8'));
  assert.equal(hp.albumPreviewCount, 8);
  assert.deepEqual(hp.featuredOrder, order);
  assert.ok(d2.photos.every((p) => p.featured === true));
  await homepageAction({ action: 'homepage-settings', albumPreviewCount: 16, featuredOrder: [order[1]] }, d2);
  const [d3] = await load();
  assert.equal(d3.photos.find((p) => p.id === order[1]).featured, true);
  assert.equal(d3.photos.find((p) => p.id === order[0]).featured, false);
});

await check('照片自定义排序', async () => {
  let [d, g] = await load();
  const order = d.photos.map((p) => p.id).reverse();
  await photoAction({ action: 'photo-reorder', category: 'disney', order }, d, g);
  const after = (await load())[0];
  assert.deepEqual(after.photos.filter((p) => p.category === 'disney').sort((a, b) => a.order - b.order).map((p) => p.id), order);
});

await check('移除照片进入回收站并可恢复', async () => {
  let [d, g] = await load();
  const target = d.photos[0];
  await photoAction({ action: 'photo-remove', ids: [target.id] }, d, g);
  assert.ok(!(await load())[0].photos.some((p) => p.id === target.id));
  const items = await trashList();
  const entry = items.find((i) => i.id === target.id);
  assert.ok(entry, '回收站应有记录');
  let [d2, g2] = await load();
  await trashRestore(entry.key, d2, g2);
  const restored = (await load())[0];
  assert.ok(restored.photos.some((p) => p.id === target.id));
  assert.equal((await trashList()).some((i) => i.id === target.id), false);
});

await check('博客新建 / 读取 / 引用扫描', async () => {
  let [d] = await load();
  await savePost({ title: '测试文章', description: '摘要', published: '2026-12-03', coverPhoto: d.photos[0].id, body: '正文\n\n![[photo:x]]\n[[photo:' + d.photos[1].id + ']]' });
  const posts = await listPosts(d);
  assert.ok(posts.some((p) => p.title === '测试文章'));
  const refs = await photoReferences();
  assert.ok(refs.get(d.photos[0].id)?.some((r) => r.title === '测试文章'));
  assert.ok(refs.get(d.photos[1].id)?.some((r) => r.title === '测试文章'));
});

await check('博客草稿标记', async () => {
  const saved = await savePost({ title: '草稿', description: '摘要', published: '2026-12-03', draft: true, body: 'x' });
  const post = await readPost(saved.id);
  assert.equal(post.meta.draft, 'true');
});

await check('博客删除进回收站并可恢复', async () => {
  const saved = await savePost({ title: '待删', description: '摘要', published: '2026-12-03', body: 'x' });
  await deletePost(saved.id);
  assert.equal(await fs.stat(path.join(blogDir, `${saved.id}.md`)).then(() => true, () => false), false);
  const items = await trashList();
  const entry = items.find((i) => i.type === 'post' && i.id === saved.id);
  assert.ok(entry);
  let [d, g] = await load();
  await trashRestore(entry.key, d, g);
  assert.equal(await fs.stat(path.join(blogDir, `${saved.id}.md`)).then(() => true, () => false), true);
});

await check('彻底删除回收站条目', async () => {
  const saved = await savePost({ title: '彻底删', description: '摘要', published: '2026-12-03', body: 'x' });
  await deletePost(saved.id);
  const entry = (await trashList()).find((i) => i.type === 'post' && i.id === saved.id);
  await trashPurge(entry.key);
  assert.equal((await trashList()).some((i) => i.key === entry.key), false);
});

console.log(`\n结果：${pass} 通过，${fail} 失败`);
await fs.rm(tmp, { recursive: true, force: true });
process.exit(fail ? 1 : 0);
