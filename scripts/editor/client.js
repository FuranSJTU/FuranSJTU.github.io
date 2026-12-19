// 内容工作台前端（原生 JS，无依赖）
const $ = (id) => document.getElementById(id);
const category = $('category');
let library;
let selected = new Set();
let lastSelectedId = null;
let editingPhoto;
let editingPost;
let editingGroup;
let postDirty = false;
let dragMode = false;
let page = 0;
let queue = [];
let busy = false;
let uploadingPhotos = false;
let scanningLive = false;
const objectURLs = new Map();

const groups = () => library.groups[category.value] ?? [];
const photosIn = (slug) => library.photos.filter((p) => p.category === slug);
const groupName = (id) => groups().find((g) => g.id === id)?.title ?? '';
const groupOf = (photo) => groups().find((g) => g.photoIds.includes(photo.id))?.id ?? '';
const postRefs = (id) => library.refs?.[id] ?? [];

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else if (v !== false && v !== null && v !== undefined) node.setAttribute(k, v === true ? '' : v);
  }
  for (const child of children) if (child !== null && child !== undefined) node.append(child);
  return node;
}
const button = (label, onClick, cls = '') => el('button', { type: 'button', class: cls, text: label, onclick: onClick });

function notice(text) { $('notice').textContent = text; }

const confirmDialog = $('confirm-dialog');
let confirmResolver = null;
function askConfirm(message, { title = '确认操作', confirmText = '确定', danger = true } = {}) {
  $('confirm-title').textContent = title;
  $('confirm-message').textContent = message;
  const ok = $('confirm-ok');
  ok.textContent = confirmText;
  ok.className = danger ? 'danger' : 'primary';
  confirmDialog.showModal();
  $('confirm-cancel').focus();
  return new Promise((resolve) => { confirmResolver = resolve; });
}
function finishConfirm(result) {
  confirmDialog.close();
  confirmResolver?.(result);
  confirmResolver = null;
}
$('confirm-ok').addEventListener('click', () => finishConfirm(true));
$('confirm-cancel').addEventListener('click', () => finishConfirm(false));
confirmDialog.addEventListener('cancel', (event) => { event.preventDefault(); finishConfirm(false); });

function options(select, items, placeholder) {
  select.replaceChildren(new Option(placeholder, ''), ...items.map(([value, label]) => new Option(label, value)));
}

// ---------------------------------------------------------------- API
async function api(path, body) {
  const res = await fetch(path, body === undefined ? {} : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || '请求失败。');
  return data;
}

async function refresh() {
  library = await api('/api/library');
}

async function submit(request, done) {
  if (busy) return;
  busy = true;
  notice('正在保存…');
  document.querySelectorAll('button').forEach((b) => { b.disabled = true; });
  try {
    const result = await api('/api/library', request);
    await refresh();
    done?.(result);
    renderAll();
    notice(result?.warning ? result.warning : '已保存到本地。');
  } catch (error) {
    notice(error.message);
    throw error;
  } finally {
    busy = false;
    document.querySelectorAll('button').forEach((b) => { b.disabled = false; });
    syncControls();
  }
}

// ---------------------------------------------------------------- 标签页
const tabs = [...document.querySelectorAll('#tabs [role=tab]')];
async function showTab(name) {
  if (name !== 'posts' && postDirty && !$('post-editor').hidden) {
    if (!await askConfirm('当前文章有尚未保存的修改，确定离开文章编辑页吗？', { title: '未保存的文章', confirmText: '离开', danger: true })) return;
    postDirty = false;
  }
  tabs.forEach((t) => t.setAttribute('aria-selected', String(t.dataset.tab === name)));
  for (const section of document.querySelectorAll('[role=tabpanel]')) section.hidden = section.id !== `tab-${name}`;
  $('header-controls').dataset.scope = (name === 'photos' || name === 'albums') ? 'active' : 'inactive';
  if (name === 'trash') renderTrash();
  if (name === 'posts') renderPosts();
  if (name === 'albums') renderAlbums();
  if (name === 'shares') loadShares();
}
tabs.forEach((t) => t.addEventListener('click', () => showTab(t.dataset.tab)));

// ---------------------------------------------------------------- 照片网格
function filteredPhotos() {
  const q = $('search').value.trim().toLowerCase();
  const g = $('filter-group').value;
  const sort = $('sort').value;
  let list = photosIn(category.value);
  if (q) list = list.filter((p) => [p.title, p.location, p.description, ...(p.tags ?? [])].some((v) => (v ?? '').toLowerCase().includes(q)));
  if (g === '__none') list = list.filter((p) => !groupOf(p));
  else if (g) list = list.filter((p) => groupOf(p) === g);
  const byOrder = (a, b) => (a.order ?? 1e9) - (b.order ?? 1e9);
  const byTaken = (a, b) => b.takenAt.localeCompare(a.takenAt) || a.id.localeCompare(b.id);
  const cmp = {
    default: (a, b) => (a.order !== undefined || b.order !== undefined ? byOrder(a, b) || byTaken(a, b) : byTaken(a, b)),
    takenAt: byTaken,
    addedAt: (a, b) => (b.addedAt ?? '').localeCompare(a.addedAt ?? ''),
    title: (a, b) => a.title.localeCompare(b.title, 'zh'),
  }[sort];
  return [...list].sort(cmp);
}

function renderPhotos() {
  const list = filteredPhotos();
  const size = Number($('page-size').value);
  const pages = Math.max(1, Math.ceil(list.length / size));
  page = Math.min(page, pages - 1);
  const slice = list.slice(page * size, page * size + size);
  const grid = $('photos');
  grid.replaceChildren();
  if (!slice.length) grid.append(el('p', { class: 'status', text: list.length ? '没有更多照片。' : '这个相册还没有照片。' }));
  for (const photo of slice) {
    const refs = postRefs(photo.id);
    const checkbox = el('input', { type: 'checkbox', checked: selected.has(photo.id), 'aria-label': `选择照片 ${photo.title}` });
    const badges = el('div', { class: 'photo-badges' },
      refs.length ? el('span', { class: 'badge ref', text: `文章 ×${refs.length}` }) : null,
      photo.featured ? el('span', { class: 'badge feat', text: '精选' }) : null,
      photo.live ? el('span', { class: 'badge', text: '实况' }) : null,
    );
    const card = el('article', {
      class: `card photo-card${selected.has(photo.id) ? ' selected' : ''}${dragMode ? ' drag' : ''}`,
      draggable: dragMode ? 'true' : null,
      dataset: {},
    },
      el('div', { class: 'photo-thumb-wrap' },
        el('img', { src: photo.src[400].webp, alt: photo.alt, loading: 'lazy' }),
        badges.childNodes.length ? badges : null,
      ),
      el('label', { class: 'photo-select', hidden: dragMode, onclick: (e) => e.stopPropagation() }, checkbox),
      el('strong', { text: photo.title }),
      el('small', { text: [photo.location, ...(photo.tags ?? []), photo.takenAt, groupName(groupOf(photo))].filter(Boolean).join(' · ') }),
    );
    card.dataset.id = photo.id;
    const selectCard = (shift = false) => {
      const nextChecked = !selected.has(photo.id);
      if (shift && lastSelectedId) {
        const order = list.map((p) => p.id);
        const from = order.indexOf(lastSelectedId);
        const to = order.indexOf(photo.id);
        if (from >= 0 && to >= 0) {
          const [start, end] = from < to ? [from, to] : [to, from];
          for (let i = start; i <= end; i++) {
            if (nextChecked) selected.add(order[i]);
            else selected.delete(order[i]);
          }
          lastSelectedId = photo.id;
          renderPhotos();
          return;
        }
      }
      toggleSelect(photo.id);
      lastSelectedId = photo.id;
      checkbox.checked = selected.has(photo.id);
      card.classList.toggle('selected', checkbox.checked);
      syncControls();
    };
    checkbox.addEventListener('click', (e) => {
      e.preventDefault();
      selectCard(e.shiftKey);
    });
    card.addEventListener('click', (e) => {
      if (dragMode) return;
      if (e.shiftKey || e.metaKey || e.ctrlKey) selectCard(e.shiftKey);
      else openPhoto(photo);
    });
    card.addEventListener('dragstart', (e) => { e.dataTransfer.setData('text/plain', photo.id); card.classList.add('dragging'); });
    card.addEventListener('dragend', () => card.classList.remove('dragging'));
    card.addEventListener('dragover', (e) => { if (dragMode) e.preventDefault(); });
    card.addEventListener('drop', async (e) => {
      if (!dragMode) return;
      e.preventDefault();
      const from = e.dataTransfer.getData('text/plain');
      if (from === photo.id) return;
      const ordered = filteredPhotos().map((p) => p.id);
      ordered.splice(ordered.indexOf(photo.id), 0, ...ordered.splice(ordered.indexOf(from), 1));
      try { await submit({ action: 'photo-reorder', category: category.value, order: ordered }); } catch {}
    });
    grid.append(card);
  }
  $('page-info').textContent = `${list.length} 张 · 第 ${page + 1}/${pages} 页`;
  $('prev-page').disabled = page === 0;
  $('next-page').disabled = page >= pages - 1;
  syncControls();
}

function toggleSelect(id) { if (selected.has(id)) selected.delete(id); else selected.add(id); }

function syncControls() {
  const n = selected.size;
  $('sel-count').textContent = n ? `已选 ${n} 张` : '';
  $('batch-bar').hidden = !n;
  $('photos').classList.toggle('has-selection', n > 0);
  for (const id of ['batch-share', 'batch-move', 'batch-group', 'batch-location', 'batch-tags', 'batch-feature', 'batch-unfeature', 'batch-remove']) $(id).disabled = !n || busy;
  const filtered = Boolean($('search').value.trim() || $('filter-group').value);
  if (filtered && dragMode) dragMode = false;
  $('drag-toggle').disabled = busy || filtered;
  $('drag-toggle').textContent = dragMode ? '结束拖拽排序' : '开启拖拽排序';
  $('drag-hint').textContent = filtered ? '搜索或筛选时不可拖拽排序' : dragMode ? '拖动照片卡片即可调整顺序' : '';
  $('auto-live').disabled = $('upload-quality').disabled = uploadingPhotos || scanningLive;
  $('scan-live').disabled = uploadingPhotos || scanningLive || busy;
  $('start-upload').disabled = scanningLive || !queue.some((q) => q.status === 'pending' || q.status === 'failed') || busy || uploadingPhotos;
  $('git-push').disabled = busy;
  if ($('photo-dialog').open) syncPhotoNav();
}

function syncPhotoNav() {
  const list = filteredPhotos();
  const idx = list.findIndex((p) => p.id === editingPhoto);
  $('photo-prev').disabled = busy || idx <= 0;
  $('photo-next').disabled = busy || idx < 0 || idx >= list.length - 1;
  $('photo-save-next').disabled = busy || idx < 0 || idx >= list.length - 1;
}

function openPhoto(photo) {
  editingPhoto = photo.id;
  $('photo-notice').textContent = '';
  const form = $('photo-form');
  const albumLabel = library.categories.find((c) => c.slug === photo.category)?.label ?? photo.category;
  $('photo-preview').src = photo.src[400].webp;
  $('photo-preview').alt = photo.alt;
  $('photo-meta').textContent = [albumLabel, photo.location, photo.takenAt, `${photo.width} × ${photo.height} px`, photo.live ? '实况照片' : '静态照片', '最高 ' + Math.max(...Object.keys(photo.src)) + ' px'].filter(Boolean).join(' · ');
  form.elements.featured.checked = Boolean(photo.featured);
  options(form.elements.group, groups().map((g) => [g.id, g.title]), '其他照片');
  form.elements.group.value = groupOf(photo);
  for (const name of ['title', 'location', 'description', 'alt']) form.elements.namedItem(name).value = photo[name] ?? '';
  form.elements.namedItem('tags').value = (photo.tags ?? []).join(', ');
  $('photo-live-file').value = '';
  $('photo-live-status').textContent = photo.live ? '已有实况，可选择新的 MOV 替换。' : '选择这张照片对应的 MOV。';
  syncPhotoNav();
  if (!$('photo-dialog').open) $('photo-dialog').showModal();
}

async function saveCurrentPhoto(advanceAfterSave = false) {
  const form = $('photo-form');
  if (!form.reportValidity()) return;
  const save = form.querySelector('button[type="submit"]');
  if (save.disabled || busy) return;
  save.disabled = true;
  const listBefore = filteredPhotos();
  const currentIdx = listBefore.findIndex((p) => p.id === editingPhoto);
  const nextId = advanceAfterSave && currentIdx >= 0 ? listBefore[currentIdx + 1]?.id : undefined;
  try {
    const raw = Object.fromEntries(new FormData(form));
    const request = { action: 'photo-edit', id: editingPhoto, ...raw, featured: form.elements.featured.checked };
    const file = $('photo-live-file').files[0];
    if (file) request.live = await readLiveFile(file);
    await submit(request, () => {
      if (!nextId) $('photo-dialog').close();
    });
    if (nextId) {
      const nextPhoto = library.photos.find((p) => p.id === nextId);
      if (nextPhoto) openPhoto(nextPhoto);
      else $('photo-dialog').close();
    }
  } catch (error) { $('photo-notice').textContent = error.message; }
  finally { save.disabled = false; syncPhotoNav(); }
}

$('photo-form').addEventListener('submit', (e) => {
  e.preventDefault();
  saveCurrentPhoto(false);
});
$('photo-save-next').addEventListener('click', () => saveCurrentPhoto(true));
$('photo-prev').addEventListener('click', () => {
  const list = filteredPhotos();
  const idx = list.findIndex((p) => p.id === editingPhoto);
  if (idx > 0) openPhoto(list[idx - 1]);
});
$('photo-next').addEventListener('click', () => {
  const list = filteredPhotos();
  const idx = list.findIndex((p) => p.id === editingPhoto);
  if (idx >= 0 && idx < list.length - 1) openPhoto(list[idx + 1]);
});
$('photo-cancel').addEventListener('click', () => { if (!busy) $('photo-dialog').close(); });
$('photo-dialog').addEventListener('cancel', (e) => { if (busy) e.preventDefault(); });

// 批量操作
$('select-all').addEventListener('click', () => { filteredPhotos().forEach((p) => selected.add(p.id)); lastSelectedId = null; renderPhotos(); });
$('select-none').addEventListener('click', () => { selected.clear(); lastSelectedId = null; renderPhotos(); });
$('batch-clear').addEventListener('click', () => { selected.clear(); lastSelectedId = null; renderPhotos(); });
$('drag-toggle').addEventListener('click', () => { dragMode = !dragMode; notice(dragMode ? '拖动照片卡片即可调整顺序。' : ''); renderPhotos(); });
for (const id of ['search', 'filter-group', 'sort', 'page-size']) $(id).addEventListener(id === 'search' ? 'input' : 'change', () => { page = 0; lastSelectedId = null; renderPhotos(); });
$('prev-page').addEventListener('click', () => { page--; renderPhotos(); });
$('next-page').addEventListener('click', () => { page++; renderPhotos(); });

$('batch-feature').addEventListener('click', () => submit({ action: 'photo-featured', ids: [...selected], featured: true }).catch(() => {}));
$('batch-unfeature').addEventListener('click', () => submit({ action: 'photo-featured', ids: [...selected], featured: false }).catch(() => {}));
$('batch-share').addEventListener('click', () => openShare([...selected]));
$('batch-move').addEventListener('click', () => pickAlbum('移动到相册', async (slug) => {
  try { await submit({ action: 'photo-move', ids: [...selected], category: category.value, target: slug }, () => { selected.clear(); lastSelectedId = null; notice('已移动。'); }); } catch {}
}));
$('batch-group').addEventListener('click', () => pickOption('修改分组', [['', '其他照片（不分组）'], ...groups().map((g) => [g.id, g.title])], async (id) => {
  try { await submit({ action: 'photo-group', ids: [...selected], group: id }, () => { selected.clear(); lastSelectedId = null; }); } catch {}
}));
const tagsDialog = $('tags-dialog');
$('batch-tags').addEventListener('click', () => {
  const picked = library.photos.filter((p) => selected.has(p.id));
  const existing = [...new Set(picked.map((p) => (p.tags ?? []).join(', ')))];
  $('tags-input').value = existing.length === 1 ? existing[0] : '';
  $('tags-hint').textContent = `已选 ${picked.length} 张照片。留空并保存可清除标签，多个标签用逗号分隔。`;
  tagsDialog.showModal();
  $('tags-input').focus();
});
$('tags-cancel').addEventListener('click', () => { if (!busy) tagsDialog.close(); });
tagsDialog.addEventListener('cancel', (event) => { if (busy) event.preventDefault(); });
$('tags-form').addEventListener('submit', (e) => {
  e.preventDefault();
  submit({ action: 'photo-tags', ids: [...selected], tags: $('tags-input').value }, () => {
    tagsDialog.close();
  });
});

const locationDialog = $('location-dialog');
$('batch-location').addEventListener('click', () => {
  const picked = [...selected].map((id) => library.photos.find((p) => p.id === id)).filter(Boolean);
  const existing = [...new Set(picked.map((p) => p.location ?? ''))];
  $('location-input').value = existing.length === 1 ? existing[0] : '';
  $('location-hint').textContent = `已选 ${picked.length} 张照片。留空并保存可清除地点标记。`;
  locationDialog.showModal();
  $('location-input').focus();
});
$('location-cancel').addEventListener('click', () => { if (!busy) locationDialog.close(); });
locationDialog.addEventListener('cancel', (event) => { if (busy) event.preventDefault(); });
$('location-form').addEventListener('submit', (e) => {
  e.preventDefault();
  submit({ action: 'photo-location', ids: [...selected], location: $('location-input').value }, () => {
    locationDialog.close();
    selected.clear();
    lastSelectedId = null;
  }).catch(() => {});
});
$('batch-remove').addEventListener('click', async () => {
  const ids = [...selected];
  const refs = ids.flatMap((id) => postRefs(id));
  const warn = refs.length ? `\n\n注意：其中 ${refs.length} 处被文章引用：\n${[...new Set(refs.map((r) => r.title))].join('、')}\n请先更新引用，再移除照片。` : '';
  if (await askConfirm(`从相册移除 ${ids.length} 张照片？文件会进入回收站。${warn}`, { title: '移除照片', confirmText: '移除' })) {
    submit({ action: 'photo-remove', ids }, () => { selected.clear(); lastSelectedId = null; }).catch(() => {});
  }
});

// ---------------------------------------------------------------- 受限分享
const shareDialog = $('share-dialog');
const shareForm = $('share-form');
const shareStatus = $('share-dialog-status');
const maxSharePhotos = 12;
const maxShareUploadBytes = 40 * 1024 * 1024;
let sharePhotoIds = [];
let creatingShare = false;
let managingShares = false;

function openShare(ids) {
  sharePhotoIds = ids;
  shareForm.reset();
  shareForm.hidden = false;
  $('share-result').hidden = true;
  $('share-url').value = '';
  $('share-title').textContent = '创建受限分享';
  $('share-selection').textContent = ids.length
    ? `已选工作台照片 ${ids.length} 张。已在公开相册发布的照片仍可从公开站点访问。`
    : '请添加要分享的本地照片。';
  shareStatus.textContent = '任何持有链接的人都可以查看这次分享的照片。';
  shareDialog.showModal();
}

function shareUploadError(files) {
  const count = sharePhotoIds.length + files.length;
  if (!count) return '请至少选择一张照片。';
  if (count > maxSharePhotos) return `每个分享最多 ${maxSharePhotos} 张照片，当前选择了 ${count} 张。`;
  const unsupported = files.find((file) => !/\.(jpe?g|png|webp|tiff?|heic|heif)$/i.test(file.name));
  if (unsupported) return `不支持的照片格式：${unsupported.name}。`;
  if (files.reduce((total, file) => total + file.size, 0) > maxShareUploadBytes) return '选择的本地文件合计超过 40 MiB。';
  return '';
}

function readPhotoFile(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result.split(',')[1]);
    reader.onerror = reader.onabort = () => reject(new Error(`无法读取 ${file.name}。`));
    reader.readAsDataURL(file);
  });
}

async function copyShare(input, status) {
  try {
    await navigator.clipboard.writeText(input.value);
    status.textContent = '已复制链接。';
  } catch {
    input.focus();
    input.select();
    status.textContent = '已选中链接，请手动复制。';
  }
}

$('share-local').addEventListener('click', () => openShare([]));
$('share-cancel').addEventListener('click', () => shareDialog.close());
$('share-close').addEventListener('click', () => shareDialog.close());
$('share-copy').addEventListener('click', () => copyShare($('share-url'), shareStatus));
shareDialog.addEventListener('cancel', (event) => { if (creatingShare) event.preventDefault(); });
$('share-files').addEventListener('change', (event) => {
  const files = [...event.target.files];
  shareStatus.textContent = files.length ? shareUploadError(files) || `已选本地照片 ${files.length} 张。` : '';
});
shareForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (creatingShare) return;
  const files = [...$('share-files').files];
  const error = shareUploadError(files);
  if (error) { shareStatus.textContent = error; return; }
  const { title, expiresIn } = Object.fromEntries(new FormData(shareForm));
  const controls = [...shareForm.elements];
  creatingShare = true;
  controls.forEach((control) => { control.disabled = true; });
  shareStatus.textContent = '正在处理照片并创建分享…';
  try {
    const uploads = [];
    for (const file of files) uploads.push({ name: file.name, image: await readPhotoFile(file) });
    const share = await api('/api/shares', {
      action: 'create', ids: sharePhotoIds, title: title.trim(), expiresIn,
      ...(uploads.length ? { files: uploads } : {}),
    });
    $('share-title').textContent = '分享链接已生成';
    $('share-url').value = share.url;
    $('share-result').hidden = false;
    shareForm.hidden = true;
    shareStatus.textContent = `${share.photoCount} 张照片 · ${shareExpiry(share.expiresAt)}。可在「分享」中撤销链接。`;
    $('share-copy').focus();
    if (!$('tab-shares').hidden) loadShares();
  } catch (err) {
    shareStatus.textContent = err.message;
  } finally {
    creatingShare = false;
    controls.forEach((control) => { control.disabled = false; });
  }
});

function shareExpiry(value) {
  if (!value) return '永久有效';
  const date = new Date(value);
  if (date <= Date.now()) return '已过期';
  return `${date.toLocaleString('zh-CN', { dateStyle: 'medium', timeStyle: 'short' })}到期`;
}

function renderShare(share) {
  const item = el('article', { class: 'share-item' },
    el('h3', { text: share.title }),
    el('p', { class: 'status', text: `${share.photoCount} 张照片 · ${shareExpiry(share.expiresAt)}` }),
  );
  const actions = el('div', { class: 'actions' });
  if (!share.expiresAt || new Date(share.expiresAt) > Date.now()) {
    const input = el('input', { class: 'mono', value: share.url, readonly: true, 'aria-label': `${share.title}的链接` });
    item.append(input);
    actions.append(button('复制链接', () => copyShare(input, $('share-status'))));
  }
  actions.append(button('撤销', () => revokeShare(share), 'danger'));
  item.append(actions);
  return item;
}

async function loadShares(message = '') {
  if (managingShares) return;
  managingShares = true;
  const list = $('share-list');
  const status = $('share-status');
  list.inert = true;
  $('share-refresh').disabled = true;
  status.textContent = '正在读取分享…';
  try {
    const { configured, shares } = await api('/api/shares');
    list.replaceChildren(...shares.map(renderShare));
    const summary = configured ? (shares.length ? '' : '还没有分享链接。') : '分享服务尚未配置。';
    status.textContent = [message, summary].filter(Boolean).join(' ');
  } catch (err) {
    status.textContent = [message, err.message].filter(Boolean).join(' ');
  } finally {
    list.inert = false;
    $('share-refresh').disabled = false;
    managingShares = false;
  }
}

async function revokeShare(share) {
  if (managingShares || !await askConfirm(`撤销「${share.title}」的分享链接？撤销后，这个链接将立即失效。`, { title: '撤销分享链接', confirmText: '撤销' })) return;
  managingShares = true;
  const list = $('share-list');
  const status = $('share-status');
  list.inert = true;
  $('share-refresh').disabled = true;
  status.textContent = '正在撤销分享…';
  try {
    await api('/api/shares', { action: 'revoke', id: share.id });
    managingShares = false;
    await loadShares('已撤销链接。');
  } catch (err) {
    status.textContent = err.message;
  } finally {
    list.inert = false;
    $('share-refresh').disabled = false;
    managingShares = false;
  }
}
$('share-refresh').addEventListener('click', () => loadShares());

// 选择器对话框
let picker;
let confirmPhotoSelection = null;
function openPicker(title, body, onPick) {
  picker = onPick;
  $('pick-title').textContent = title;
  $('pick-body').replaceChildren(...body);
  $('pick-dialog').showModal();
}
$('pick-cancel').addEventListener('click', () => $('pick-dialog').close());
function openPhotoPicker({ title, onPick, initialCategory = '', initialGroup = '', multi = false }) {
  $('pick-title').textContent = title;
  const body = $('pick-body');
  const selected = new Set();
  confirmPhotoSelection = multi ? () => {
    if (!selected.size) return;
    const photos = [...selected].map(id => library.photos.find(p => p.id === id)).filter(Boolean);
    onPick(photos);
    $('pick-dialog').close();
  } : null;
  $('pick-confirm').hidden = !multi;
  $('pick-confirm').textContent = '插入已选照片（0）';
  const category = el('select', { 'aria-label': '选择相册' });
  category.add(new Option('选择相册…', ''));
  category.add(new Option('全部相册 · 最近一周', '__recent_week__'));
  for (const c of library.categories) category.add(new Option(c.label + '（' + photosIn(c.slug).length + ' 张）', c.slug));
  category.value = initialCategory;
  const group = el('select', { 'aria-label': '选择分组' });
  const month = el('select', { 'aria-label': '按月份筛选' });
  const search = el('input', { type: 'search', placeholder: '搜索照片标题', 'aria-label': '搜索照片标题' });
  const tools = el('div', { class: 'photo-picker-tools' }, category, group, month, search);
  const results = el('div', { class: 'grid photo-picker-grid' });
  function render() {
    const slug = category.value;
    const allAlbumsRecent = slug === '__recent_week__';
    const sections = allAlbumsRecent ? [] : library.groups[slug] ?? [];
    group.replaceChildren(new Option('全部照片', '*'), new Option('其他照片', ''));
    for (const g of sections) group.add(new Option(g.title + '（' + g.photoIds.length + ' 张）', g.id));
    group.disabled = allAlbumsRecent;
    month.disabled = allAlbumsRecent;
    if (initialGroup && [...group.options].some(o => o.value === initialGroup)) group.value = initialGroup;
    initialGroup = '';
    const albumPhotos = allAlbumsRecent ? library.photos : slug ? photosIn(slug) : [];
    const selectedMonth = month.value;
    const months = [...new Set(albumPhotos.map(p=>p.takenAt.slice(0,7)).filter(Boolean))].sort().reverse();
    month.replaceChildren(new Option('全部月份', '*'), ...months.map(m=>new Option(m.slice(0,4)+' 年 '+Number(m.slice(5,7))+' 月',m)));
    if (months.includes(selectedMonth)) month.value=selectedMonth;
    const ids = group.value === '*' ? null : new Set(sections.find(g => g.id === group.value)?.photoIds ?? []);
    const query = search.value.trim().toLocaleLowerCase();
    const cutoff=new Date();cutoff.setDate(cutoff.getDate()-6);
    const recentFrom=[cutoff.getFullYear(),String(cutoff.getMonth()+1).padStart(2,'0'),String(cutoff.getDate()).padStart(2,'0')].join('-');
    const photos = albumPhotos.filter(p => (!allAlbumsRecent || p.takenAt >= recentFrom) && (allAlbumsRecent || !ids || ids.has(p.id)) && (allAlbumsRecent || month.value==='*'||p.takenAt.startsWith(month.value)) && (!query || [p.title, p.location, p.description, p.alt].join(' ').toLocaleLowerCase().includes(query)));
    results.replaceChildren(...photos.map(p => el('button', {
      type:'button', class:'card' + (selected.has(p.id) ? ' photo-picker-selected' : ''),
      'aria-pressed':String(selected.has(p.id)),
      onclick:()=>{
        if (!multi) { onPick(p); $('pick-dialog').close(); return; }
        if (selected.has(p.id)) selected.delete(p.id); else selected.add(p.id);
        $('pick-confirm').textContent='插入已选照片（'+selected.size+'）';
        render();
      },
    }, el('img',{src:p.src[400].webp,alt:p.alt,loading:'lazy'}), el('strong',{text:p.title}), ...(selected.has(p.id)?[el('small',{text:'已选择'})]:[]))));
    if (!photos.length) results.append(el('p',{class:'status',text:allAlbumsRecent?'最近 7 天没有拍摄的照片。':slug?'这个分组没有匹配的照片。':'请先选择相册。'}));
  }
  category.addEventListener('change',()=>{group.value='*';render()});
  for(const select of [group,month]) select.addEventListener('change',render);
  search.addEventListener('input',render);
  body.replaceChildren(tools,results);
  render();
  $('pick-dialog').showModal();
}
function syncPostCover() {
  const id = $('post-form').elements.coverPhoto.value;
  const photo = library.photos.find(p=>p.id===id);
  $('post-cover-label').textContent = photo ? library.categories.find(c=>c.slug===photo.category)?.label + ' / ' + photo.title : '不设置封面';
}
$('post-cover-pick').addEventListener('click',()=>openPhotoPicker({
  title:'选择文章封面', initialCategory:library.photos.find(p=>p.id===$('post-form').elements.coverPhoto.value)?.category ?? '',
  onPick:p=>{$('post-form').elements.coverPhoto.value=p.id;syncPostCover()},
}));
$('pick-confirm').addEventListener('click',()=>{
  confirmPhotoSelection?.();
});
function pickAlbum(title, onPick) {
  const items = library.categories.map((c) => el('button', { type: 'button', class: 'card', onclick: () => { $('pick-dialog').close(); onPick(c.slug); } },
    el('strong', { text: c.label }), el('small', { text: `${photosIn(c.slug).length} 张照片 · /${c.slug}` })));
  openPicker(title, items, onPick);
}
function pickOption(title, list, onPick) {
  openPicker(title, list.map(([v, l]) => button(l, () => { $('pick-dialog').close(); onPick(v); })), onPick);
}

// ---------------------------------------------------------------- 批量上传
const fileInput = $('file-input');
const uploadPanel = $('upload-panel');
function handleDroppedFiles(dataTransfer) {
  const { files, items } = dataTransfer;
  const dropped = files.length ? files : Array.from(items ?? [], (item) => item.getAsFile()).filter(Boolean);
  if (!dropped.length) {
    notice('拖入的内容没有提供图片文件。可以先从照片相册导出原图，再选取文件。');
    return;
  }
  addFiles(dropped);
}
uploadPanel.addEventListener('dragover', (e) => {
  if (!e.dataTransfer?.types?.includes('Files')) return;
  e.preventDefault();
  uploadPanel.open = true;
  uploadPanel.classList.add('drag-over');
});
uploadPanel.addEventListener('dragleave', (e) => {
  if (!uploadPanel.contains(e.relatedTarget)) uploadPanel.classList.remove('drag-over');
});
uploadPanel.addEventListener('drop', (e) => {
  uploadPanel.classList.remove('drag-over');
  if (e.target instanceof Element && e.target.closest('#drop')) return;
  if (!e.dataTransfer?.files?.length && !e.dataTransfer?.items?.length) return;
  e.preventDefault();
  uploadPanel.open = true;
  handleDroppedFiles(e.dataTransfer);
});
$('drop').addEventListener('dragover', (e) => { e.preventDefault(); $('drop').classList.add('over'); });
$('drop').addEventListener('dragleave', () => $('drop').classList.remove('over'));
$('drop').addEventListener('drop', (e) => {
  e.preventDefault();
  e.stopPropagation();
  $('drop').classList.remove('over');
  uploadPanel.classList.remove('drag-over');
  handleDroppedFiles(e.dataTransfer);
});
fileInput.addEventListener('change', () => { addFiles(fileInput.files); fileInput.value = ''; });

const fileStem = (file) => file.name.replace(/\.[^.]+$/, '');
$('auto-live').addEventListener('change', () => renderQueue());
$('scan-live').addEventListener('click', async () => {
  if (scanningLive || uploadingPhotos || busy) return;
  const status = $('scan-result');
  scanningLive = true; syncControls();
  status.textContent = '正在逐张比对，已有实况会保留。扫描期间其他保存操作将排队。';
  try {
    const r = await api('/api/library', {action:'scan-live'});
    status.textContent = `扫描 ${r.scanned} 张，补齐 ${r.added} 张，多个候选 ${r.ambiguous} 张，处理失败 ${r.failed} 张，其余未找到匹配。`;
    await refresh(); renderAll();
  } catch (error) { status.textContent = error.message; }
  finally { scanningLive = false; syncControls(); }
});

const isLiveMovie = (file) => /\.mov$/i.test(file.name);

async function readLiveFile(file) {
  if (!isLiveMovie(file) || !file.size || file.size > 40 * 1024 * 1024) {
    throw new Error('请选择有效的配套 MOV，文件不能超过 40 MB。');
  }
  return { filename: file.name, video: await readPhotoFile(file) };
}

function addFiles(list) {
  if (uploadingPhotos) return;
  const files = Array.from(list);
  for (const file of files.filter((file) => !isLiveMovie(file))) {
    const item = { file, title: fileStem(file), location: '', alt: '', description: '', group: $('upload-group').value, status: 'pending', error: '' };
    if (!/\.(jpe?g|png|webp|tiff?|heic|heif)$/i.test(file.name)) { item.status = 'failed'; item.error = '不支持的格式（可用 JPG / PNG / WebP / TIFF / HEIC）'; }
    if (file.size > 40 * 1024 * 1024) { item.status = 'failed'; item.error = '超过 40 MB'; }
    objectURLs.set(item, URL.createObjectURL(file));
    queue.push(item);
  }
  const movies = new Map();
  for (const movie of files.filter(isLiveMovie)) {
    const stem = fileStem(movie).toLowerCase();
    const candidates = movies.get(stem) ?? [];
    candidates.push(movie);
    movies.set(stem, candidates);
  }
  const unmatched = [];
  for (const [stem, candidates] of movies) {
    const matches = queue.filter((item) =>
      ['pending', 'failed'].includes(item.status) && fileStem(item.file).toLowerCase() === stem);
    if (candidates.length !== 1 || matches.length !== 1 || matches[0].live) {
      unmatched.push(...candidates.map((movie) => movie.name));
    } else {
      matches[0].live = candidates[0];
    }
  }
  if (unmatched.length) notice(`无法唯一配对的 MOV：${unmatched.join('、')}。请选取同名原图，或在已有照片中单独补加。`);
  renderQueue();
}
function releaseUploadPreview(item) {
  const url = objectURLs.get(item);
  if (url) URL.revokeObjectURL(url);
  objectURLs.delete(item);
}

const mb = bytes => (bytes / 1e6).toFixed(1) + ' MB';

function renderCapacity() {
  const { images, large, videos, liveCount, albums } = library.storage;
  const total = images + videos;
  const count = library.photos.length;
  const full = $('upload-quality').value === 'full';
  const automatic = $('auto-live').checked;
  const pending = queue.filter(item => ['pending', 'failed', 'uploading'].includes(item.status));
  const clips = pending.filter(item => item.live || automatic).length;
  // Per-item averages exclude optional full-width pairs. Allow for a live clip on every auto-match.
  const averageImage = count ? (images - large) / count : 1_400_000;
  const averageClip = liveCount ? videos / liveCount : 1_500_000;
  const extra = full ? 1_600_000 : 0;
  const estimate = pending.length * (averageImage + extra) + clips * (full ? 2_900_000 : averageClip);
  const projected = total + estimate;
  $('capacity-meter').value = total;
  $('capacity-meter').hidden = Boolean(library.oss);
  $('capacity-total').textContent = mb(total) + (library.oss ? ' · 本地媒体' : ' / 1 GB');
  $('capacity-detail').textContent = [
    '静态图 ' + count + ' 张 · ' + mb(images),
    '实况 ' + liveCount + ' 段 · ' + mb(videos),
    '当前相册 ' + mb(albums[category.value] ?? 0),
    library.oss ? '发布时同步至香港 OSS，按本地文件统计' : '按发布前媒体文件统计，另需预留网页空间',
  ].join('　');
  $('queue-estimate').textContent = pending.length
    ? '预计新增 ' + mb(estimate) + '，合计约 ' + mb(projected) +
      (automatic ? '。按全部匹配实况估算。' : '。按图库均值估算。')
    : '';
  let warning = '';
  if (projected >= 950e6) warning = '媒体预计接近或超过 Pages 上限，建议减小本批体积，发布前请检查构建大小。';
  else if (projected >= 800e6) warning = '媒体预计已占 Pages 容量的 80% 以上，建议使用智能画质。';
  $('capacity-note').textContent = library.oss ? '' : warning;
}

$('upload-quality').addEventListener('change', renderCapacity);

function renderQueue() {
  renderCapacity();
  const box = $('queue');
  box.replaceChildren();
  if (queue.length) uploadPanel.open = true;
  const pendingCount = queue.filter((q) => q.status === 'pending' || q.status === 'failed').length;
  $('upload-summary-hint').textContent = queue.length
    ? `队列 ${queue.length} 张（待添加 ${pendingCount} 张）`
    : '点击展开或直接拖入照片与同名 MOV';
  for (const [index, item] of queue.entries()) {
    const photo = item.photoId && library.photos.find(({ id }) => id === item.photoId);
    const dimensions = el('small', {
      text: photo ? `${photo.width} × ${photo.height} px` : '',
    });
    const preview = el('img', {
      src: item.thumbnail ?? objectURLs.get(item), alt: item.title,
      onload: (event) => {
        if (item.photoId) return;
        const { naturalWidth, naturalHeight } = event.currentTarget;
        dimensions.textContent = `${naturalWidth} × ${naturalHeight} px`;
      },
      onerror: () => {
        if (!item.photoId) dimensions.textContent = '浏览器无法预览此格式，导入后可查看尺寸。';
      },
    });
    const size = item.file.size < 1024 * 1024
      ? `${Math.max(1, Math.round(item.file.size / 1024))} KB`
      : `${(item.file.size / 1024 / 1024).toFixed(1)} MB`;
    const card = el('article', { class: 'card', style: 'cursor:default' },
      preview, dimensions,
      el('small', { text: item.live ? `实况 · ${item.live.name}` : item.liveLabel || ($('auto-live').checked ? '添加时自动匹配实况' : '静态照片') }),
      el('input', { value: item.title, placeholder: '标题', 'aria-label': '标题', oninput: (e) => { item.title = e.target.value; } }),
      el('input', { value: item.location, placeholder: '地点（可选）', 'aria-label': '地点', list: 'location-suggestions', oninput: (e) => { item.location = e.target.value; } }),
      el('textarea', { value: item.alt, placeholder: '画面描述（可选）', 'aria-label': '画面描述', oninput: (e) => { item.alt = e.target.value; } }),
      el('textarea', { value: item.description, placeholder: '说明（可选）', 'aria-label': '说明', oninput: (e) => { item.description = e.target.value; } }),
      el('select', { 'aria-label': '分组', onchange: (e) => { item.group = e.target.value; } }, new Option('其他照片', ''), ...groups().map((g) => new Option(g.title, g.id))),
      el('small', { class: item.status === 'failed' ? 'status' : 'status', text: item.status === 'pending' ? `${size} · 等待` : item.status === 'done' ? '已添加' : item.status === 'uploading' ? '处理中…' : `失败：${item.error}` }),
      button('移除', () => { releaseUploadPreview(item); queue.splice(index, 1); renderQueue(); }, 'danger'),
    );
    card.querySelector('select').value = item.group;
    if (uploadingPhotos || (item.status !== 'pending' && item.status !== 'failed')) card.querySelectorAll('input,textarea,select,button').forEach((n) => { n.disabled = true; });
    box.append(card);
  }
  syncControls();
}

$('start-upload').addEventListener('click', async () => {
  if (uploadingPhotos || busy) return;
  const pending = queue.filter((q) => q.status === 'pending' || q.status === 'failed');
  const target = category.value;
  uploadingPhotos = true;
  let ok = 0, fail = 0;
  const warnings = [];
  for (const item of pending) {
    item.status = 'uploading'; renderQueue();
    try {
      const image = await readPhotoFile(item.file);
      const live = item.live ? await readLiveFile(item.live) : undefined;
      const result = await api('/api/library', { action: 'upload', fullQuality: $('upload-quality').value === 'full', category: target, filename: item.file.name, image, title: item.title, location: item.location, alt: item.alt, description: item.description, group: item.group, live, autoLive: $('auto-live').checked });
      item.liveLabel = result.live ? '实况 · 自动匹配成功' : '静态照片';
      if (['ambiguous','unavailable','error'].includes(result.liveStatus)) {
        warnings.push(item.file.name + (result.liveStatus === 'ambiguous' ? '：多个候选，已保留静态照片。' : '：自动配对未完成，已保存静态照片，可稍后重新扫描。'));
      }
      item.photoId = result.id;
      item.thumbnail = `/photos/${result.id}/w400.webp`;
      item.status = 'done'; ok++;
      if (result.warning) warnings.push(item.file.name + '：' + result.warning);
      releaseUploadPreview(item);
    } catch (error) { item.status = 'failed'; item.error = error.message; fail++; }
    renderQueue();
  }
  uploadingPhotos = false;
  renderQueue();
  await refresh(); renderAll();
  $('upload-status').textContent = [`完成：成功 ${ok} 张，失败 ${fail} 张。`, ...warnings].join(' ');
});

// ---------------------------------------------------------------- 相册页
function renderAlbums() {
  const list = $('albums');
  list.replaceChildren();
  library.categories.forEach((c, index) => {
    const row = el('div', { class: 'album-item drag', draggable: 'true' },
      el('img', { src: coverOf(c)?.src[400].webp ?? '', alt: '' }),
      el('div', { class: 'grow' }, el('strong', { text: c.label }), el('small', { text: `/${c.slug} · ${photosIn(c.slug).length} 张 · ${(library.groups[c.slug] ?? []).length} 个分组` })),
      button('↑', () => moveAlbum(index, -1)), button('↓', () => moveAlbum(index, 1)),
      button('编辑', () => { category.value = c.slug; category.dispatchEvent(new Event('change')); showTab('albums'); }),
    );
    row.addEventListener('dragstart', (e) => e.dataTransfer.setData('text/plain', c.slug));
    row.addEventListener('dragover', (e) => e.preventDefault());
    row.addEventListener('drop', async (e) => {
      e.preventDefault();
      const from = library.categories.findIndex((x) => x.slug === e.dataTransfer.getData('text/plain'));
      const to = index;
      if (from < 0 || from === to) return;
      const order = library.categories.map((x) => x.slug);
      order.splice(to, 0, order.splice(from, 1)[0]);
      submit({ action: 'album-reorder', order }).catch(() => {});
    });
    list.append(row);
  });
  // 当前相册表单
  const current = library.categories.find((c) => c.slug === category.value);
  if (current) {
    const form = $('album-form');
    form.elements.label.value = current.label;
    form.elements.description.value = current.description ?? '';
    options(form.elements.coverPhoto, photosIn(current.slug).map((p) => [p.id, p.title]), '不设置（使用最新照片）');
    form.elements.coverPhoto.value = current.coverPhoto ?? '';
    $('album-delete').hidden = false;
  }
  renderGroups();
}
const homepageDialog = $('homepage-dialog');
document.body.append(homepageDialog);
let homepageIds = [];
let homepagePage = 0;

function renderHomepageEditor() {
  const photos = new Map(library.photos.map((photo) => [photo.id, photo]));
  const selectedIds = new Set(homepageIds);
  const labels = new Map(library.categories.map((album) => [album.slug, album.label]));
  const search = $('homepage-search').value.trim().toLowerCase();
  const albumFilter = $('homepage-album').value;
  function row(photo, prefix, draggable, ...controls) {
    return el('div', { class: `album-item${draggable ? ' drag' : ''}`, draggable: draggable ? 'true' : null },
      prefix,
      el('img', { src: photo.src[400].webp, alt: photo.alt, loading: 'lazy' }),
      el('div', { class: 'grow' }, el('strong', { text: photo.title }),
        el('small', { text: [labels.get(photo.category), photo.location, photo.takenAt].filter(Boolean).join(' · ') })),
      ...controls);
  }
  $('homepage-count').textContent = `已选 ${homepageIds.length} 张 · 前 6 张首屏优先加载`;
  $('homepage-selected').replaceChildren(...homepageIds.flatMap((id, index) => {
    const photo = photos.get(id);
    if (!photo) return [];
    const move = (offset) => {
      const target = index + offset;
      if (target < 0 || target >= homepageIds.length) return;
      homepageIds.splice(target, 0, homepageIds.splice(index, 1)[0]);
      renderHomepageEditor();
    };
    const top = button('置顶', () => move(-index));
    const up = button('上移', () => move(-1));
    const down = button('下移', () => move(1));
    top.disabled = index === 0;
    up.disabled = index === 0;
    down.disabled = index === homepageIds.length - 1;
    const rank = el('span', {
      class: `homepage-rank${index < 6 ? ' eager' : ''}`,
      text: `#${index + 1}`,
      title: index < 6 ? '首屏优先加载' : '',
    });
    const item = row(photo, rank, true, top, up, down, button('移出', () => {
      homepageIds.splice(index, 1);
      renderHomepageEditor();
    }));
    item.addEventListener('dragstart', (e) => { e.dataTransfer.setData('text/plain', id); });
    item.addEventListener('dragover', (e) => { e.preventDefault(); item.classList.add('drag-over'); });
    item.addEventListener('dragleave', () => item.classList.remove('drag-over'));
    item.addEventListener('drop', (e) => {
      e.preventDefault();
      item.classList.remove('drag-over');
      const from = homepageIds.indexOf(e.dataTransfer.getData('text/plain'));
      if (from < 0 || from === index) return;
      homepageIds.splice(index, 0, homepageIds.splice(from, 1)[0]);
      renderHomepageEditor();
    });
    return [item];
  }));
  $('homepage-results').replaceChildren();
  const matches = library.photos.filter((photo) => !selectedIds.has(photo.id)
    && (!albumFilter || photo.category === albumFilter)
    && [photo.title, photo.location, ...(photo.tags ?? []), photo.takenAt, labels.get(photo.category)].join(' ').toLowerCase().includes(search))
    .sort((a, b) => b.takenAt.localeCompare(a.takenAt) || a.id.localeCompare(b.id));
  const pageSize = 6;
  const pages = Math.max(1, Math.ceil(matches.length / pageSize));
  homepagePage = Math.min(homepagePage, pages - 1);
  const start = homepagePage * pageSize;
  $('homepage-results').append(...matches.slice(start, start + pageSize).map((photo) => row(photo, null, false, button('加入精选', () => {
    homepageIds.push(photo.id);
    renderHomepageEditor();
  }))));
  const previous = button('上一页', () => { homepagePage--; renderHomepageEditor(); });
  const next = button('下一页', () => { homepagePage++; renderHomepageEditor(); });
  previous.disabled = homepagePage === 0;
  next.disabled = homepagePage === pages - 1;
  $('homepage-pages').replaceChildren(previous, el('span', { class: 'status', text:
    `${matches.length} 张可添加 · 第 ${homepagePage + 1} / ${pages} 页` }), next);
}

function openHomepageEditor() {
  if (!library) return;
  const featured = library.photos.filter((photo) => photo.featured)
    .sort((a, b) => b.takenAt.localeCompare(a.takenAt) || a.id.localeCompare(b.id));
  const activeIds = new Set(featured.map((photo) => photo.id));
  homepageIds = [...new Set([...(library.homepage.featuredOrder ?? []).filter((id) => activeIds.has(id)), ...activeIds])];
  $('homepage-form').elements.albumPreviewCount.value = library.homepage.albumPreviewCount;
  $('homepage-search').value = '';
  options($('homepage-album'), library.categories.map((c) => [c.slug, c.label]), '全部相册');
  $('homepage-album').value = '';
  homepagePage = 0;
  $('homepage-error').textContent = '';
  renderHomepageEditor();
  homepageDialog.showModal();
}
for (const trigger of document.querySelectorAll('[data-homepage-edit]')) {
  trigger.addEventListener('click', openHomepageEditor);
}
$('homepage-search').addEventListener('input', () => {
  homepagePage = 0;
  renderHomepageEditor();
});
$('homepage-album').addEventListener('change', () => {
  homepagePage = 0;
  renderHomepageEditor();
});
$('homepage-search').addEventListener('keydown', (event) => {
  if (event.key === 'Enter') event.preventDefault();
});
$('homepage-cancel').addEventListener('click', () => { if (!busy) homepageDialog.close(); });
homepageDialog.addEventListener('cancel', (event) => { if (busy) event.preventDefault(); });
$('homepage-form').addEventListener('submit', (e) => {
  e.preventDefault();
  if (document.activeElement === $('homepage-search')) return;
  $('homepage-error').textContent = '';
  const albumPreviewCount = Number(e.target.elements.albumPreviewCount.value);
  submit({ action: 'homepage-settings', albumPreviewCount, featuredOrder: homepageIds }, () => homepageDialog.close())
    .catch((error) => {
      $('homepage-error').textContent = error.message;
      if (homepageDialog.open) renderHomepageEditor();
    });
});
const coverOf = (c) => c.coverPhoto ? library.photos.find((p) => p.id === c.coverPhoto) : photosIn(c.slug)[0];
async function moveAlbum(index, delta) {
  const order = library.categories.map((c) => c.slug);
  const to = index + delta;
  if (to < 0 || to >= order.length) return;
  order.splice(to, 0, order.splice(index, 1)[0]);
  submit({ action: 'album-reorder', order }).catch(() => {});
}
for (const button of document.querySelectorAll('[data-album-line-break]')) {
  button.addEventListener('click', () => {
    const field = button.form.elements.namedItem('description');
    const start = field.selectionStart;
    const end = field.selectionEnd;
    field.focus();
    if (field.value.length - (end - start) < field.maxLength) {
      field.setRangeText('\n', start, end, 'end');
    }
  });
}
$('album-create').addEventListener('submit', (e) => {
  e.preventDefault();
  submit({ action: 'album-create', ...Object.fromEntries(new FormData(e.target)) }, (r) => { e.target.reset(); category.value = r.slug; category.dispatchEvent(new Event('change')); }).catch(() => {});
});
$('album-form').addEventListener('submit', (e) => {
  e.preventDefault();
  submit({ action: 'album-update', slug: category.value, ...Object.fromEntries(new FormData(e.target)) }).catch(() => {});
});
$('album-delete').addEventListener('click', async () => {
  const label = library.categories.find((c) => c.slug === category.value)?.label ?? '';
  if (await askConfirm(`删除相册「${label}」？只有空相册才能删除。`, { title: '删除相册', confirmText: '删除' })) {
    submit({ action: 'album-delete', slug: category.value }, async () => { await refresh(); category.value = library.categories[0]?.slug ?? ''; category.dispatchEvent(new Event('change')); }).catch(() => {});
  }
});

function renderGroups() {
  const list = $('groups');
  list.replaceChildren();
  groups().forEach((g, index) => {
    const row = el('div', { class: 'album-item drag', draggable: 'true' },
      el('div', { class: 'grow' }, el('strong', { text: g.title }), el('small', { text: `${g.photoIds.length} 张照片` })),
      button('↑', () => moveGroup(index, -1)), button('↓', () => moveGroup(index, 1)),
      button('编辑', () => editGroup(g)), button('删除', async () => {
        if (await askConfirm(`删除分组「${g.title}」？组内照片会回到「其他照片」。`, { title: '删除分组', confirmText: '删除' })) {
          submit({ action: 'group-delete', category: category.value, id: g.id }).catch(() => {});
        }
      }, 'danger'),
    );
    row.addEventListener('dragstart', (e) => e.dataTransfer.setData('text/plain', g.id));
    row.addEventListener('dragover', (e) => e.preventDefault());
    row.addEventListener('drop', (e) => {
      e.preventDefault();
      const from = groups().findIndex((x) => x.id === e.dataTransfer.getData('text/plain'));
      if (from < 0 || from === index) return;
      const order = groups().map((x) => x.id);
      order.splice(index, 0, order.splice(from, 1)[0]);
      submit({ action: 'group-reorder', category: category.value, order }).catch(() => {});
    });
    list.append(row);
  });
}
async function moveGroup(index, delta) {
  const order = groups().map((g) => g.id);
  const to = index + delta;
  if (to < 0 || to >= order.length) return;
  order.splice(to, 0, order.splice(index, 1)[0]);
  submit({ action: 'group-reorder', category: category.value, order }).catch(() => {});
}
function editGroup(g) {
  editingGroup = g.id;
  const form = $('group-form');
  form.elements.title.value = g.title;
  form.elements.description.value = g.description ?? '';
  form.elements.reflection.value = g.reflection ?? '';
  $('group-form-title').textContent = '编辑分组';
  $('group-cancel').hidden = false;
}
$('group-cancel').addEventListener('click', () => { editingGroup = undefined; $('group-form').reset(); $('group-form-title').textContent = '新增分组'; $('group-cancel').hidden = true; });
$('group-form').addEventListener('submit', (e) => {
  e.preventDefault();
  submit({ action: 'group-save', category: category.value, id: editingGroup, ...Object.fromEntries(new FormData(e.target)) }, () => $('group-cancel').click()).catch(() => {});
});

// ---------------------------------------------------------------- 文章页
function renderPosts() {
  const list = $('posts');
  list.replaceChildren();
  if (!library.posts.length) list.append(el('p', { class: 'status', text: '还没有文章。' }));
  for (const post of library.posts) {
    const cover = library.photos.find((p) => p.id === post.coverPhoto);
    list.append(el('div', { class: 'album-item' },
      cover ? el('img', { src: cover.src[400].webp, alt: '' }) : null,
      el('div', { class: 'grow' }, el('strong', { text: post.title }), el('small', { text: `${post.published} · ${post.id}${post.draft ? ' · 草稿' : ''}${post.tags.length ? ' · ' + post.tags.join(' / ') : ''}` })),
      button('编辑', () => openPost(post.id)), button('删除', async () => {
        if (await askConfirm(`删除文章「${post.title}」？会进入回收站。`, { title: '删除文章', confirmText: '删除' })) {
          submit({ action: 'post-delete', id: post.id }, () => { if (editingPost === post.id) { postDirty = false; $('post-editor').hidden = true; } }).catch(() => {});
        }
      }, 'danger'),
    ));
  }
}
$('post-new').addEventListener('click', () => openPost(null));
let postOpenSeq = 0;
async function openPost(id) {
  if (postDirty && !$('post-editor').hidden) {
    if (!await askConfirm('当前文章有尚未保存的修改，确定放弃并打开另一篇吗？', { title: '未保存的文章', confirmText: '放弃修改' })) return;
  }
  const form = $('post-form');
  const seq = ++postOpenSeq;
  editingPost = id ?? '';
  postDirty = false;
  $('post-editor').hidden = false;
  $('post-editor-title').textContent = id ? '编辑文章' : '新建文章';
  form.elements.id.value = id ?? '';
  form.elements.id.readOnly = Boolean(id);
  form.elements.published.value = new Date().toISOString().slice(0, 10);
  form.elements.title.value = '';
  form.elements.description.value = '';
  form.elements.tags.value = '';
  form.elements.draft.checked = false;
  form.elements.body.value = '';
  form.elements.coverPhoto.value = '';
  $('post-status').textContent = '';
  syncPostCover();
  renderPreview();
  $('post-editor').scrollIntoView({ behavior: 'smooth' });
  if (id) {
    try {
      const post = await api(`/api/post?id=${encodeURIComponent(id)}`);
      if (seq !== postOpenSeq) return; // 期间又打开了别的文章，丢弃过期结果
      form.elements.title.value = post.meta.title ?? '';
      form.elements.description.value = post.meta.description ?? '';
      form.elements.published.value = post.meta.published ?? '';
      form.elements.coverPhoto.value = post.meta.coverPhoto ?? '';
      syncPostCover();
      form.elements.tags.value = (post.meta.tags ?? []).join(', ');
      form.elements.draft.checked = post.meta.draft === 'true';
      form.elements.body.value = post.body;
      postDirty = false;
    } catch (error) { notice(error.message); }
    renderPreview();
  }
}
const escapeHtml = (value) => String(value ?? '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;');

function renderPreview() {
  const body = escapeHtml($('post-form').elements.body.value);
  const figure = (p) => `<figure><img src="${escapeHtml((p.src[800] ?? p.src[400]).webp)}" alt="${escapeHtml(p.alt)}"><figcaption>${escapeHtml(p.title)}</figcaption></figure>`;
  const html = body
    .replace(/^### (.*)$/gm, '<h3>$1</h3>').replace(/^## (.*)$/gm, '<h2>$1</h2>').replace(/^# (.*)$/gm, '<h1>$1</h1>')
    .replace(/`([^`]+)`/g, '<code class="mono">$1</code>')
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>')
    .replace(/^&gt; (.*)$/gm, '<blockquote>$1</blockquote>').replace(/^- (.*)$/gm, '<li>$1</li>')
    .replace(/^---$/gm, '<hr>')
    .replace(/\[\[photo:([^\]]+)\]\]/g, (_, pid) => { const p = library.photos.find((x) => x.id === pid); return p ? figure(p) : `<p style="color:var(--red)">缺失照片：${pid}</p>`; })
    .replace(/\[\[group:([^\]]+)\/([^\]]+)\]\]/g, (_, slug, gid) => { const g = (library.groups[slug] ?? []).find((x) => x.id === gid); if (!g) return `<p style="color:var(--red)">缺失分组：${slug}/${gid}</p>`; return g.photoIds.map((pid) => library.photos.find((p) => p.id === pid)).filter(Boolean).map(figure).join(''); })
    .replace(/\n\n+/g, '</p><p>').replace(/\n/g, '<br>');
  $('post-preview').innerHTML = `<p>${html}</p>`;
}
$('post-form').addEventListener('input', () => { postDirty = true; });
$('post-form').addEventListener('change', () => { postDirty = true; });
$('post-form').elements.body.addEventListener('input', renderPreview);
addEventListener('beforeunload', (event) => {
  if (postDirty && !$('post-editor').hidden) event.preventDefault();
});
document.querySelectorAll('.toolbar [data-insert]').forEach((b) => b.addEventListener('click', () => {
  const ta = $('post-form').elements.body;
  const { selectionStart: s, selectionEnd: e, value } = ta;
  const marker = b.dataset.insert;
  if (b.hasAttribute('data-wrap')) ta.setRangeText(`${marker}${value.slice(s, e) || '文字'}${marker}`, s, e, 'end');
  else ta.setRangeText(marker + value.slice(s, e), s, e, 'end');
  ta.focus(); renderPreview();
}));
$('insert-photo').addEventListener('click', () => {
  openPhotoPicker({ title:'插入照片', multi:true, onPick:photos=>{
    $('post-form').elements.body.focus();
    insertAtCursor(photos.map(p=>'[[photo:'+p.id+']]').join('\n\n'));
  } });
});
$('insert-group').addEventListener('click', () => {
  const items = Object.entries(library.groups).flatMap(([slug, list]) => list.map((g) => button(`${library.categories.find((c) => c.slug === slug)?.label} / ${g.title}（${g.photoIds.length}）`, () => { insertAtCursor(`[[group:${slug}/${g.id}]]`); $('pick-dialog').close(); })));
  openPicker('插入分组', items, null);
});
function insertAtCursor(text) {
  const ta = $('post-form').elements.body;
  ta.setRangeText(`\n\n${text}\n\n`, ta.selectionStart, ta.selectionEnd, 'end');
  postDirty = true;
  ta.focus(); renderPreview();
}
$('post-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const data = Object.fromEntries(new FormData(e.target));
  try {
    await submit({ action: 'post-save', ...data, draft: data.draft === 'on' }, (r) => { if (!editingPost) { editingPost = r.id; e.target.elements.id.value = r.id; e.target.elements.id.readOnly = true; } });
    postDirty = false;
    $('post-status').textContent = '已保存。草稿不会出现在公开站点。';
  } catch (error) { $('post-status').textContent = error.message; }
});
$('post-duplicate').addEventListener('click', () => {
  const form = $('post-form');
  editingPost = '';
  form.elements.id.value = ''; form.elements.id.readOnly = false;
  form.elements.title.value += '（副本）';
  form.elements.draft.checked = true;
  postDirty = true;
  $('post-editor-title').textContent = '新建文章';
  notice('已复制内容为新文章，保存后生成新文件。');
});
$('post-delete').addEventListener('click', async () => {
  if (editingPost && await askConfirm('删除当前文章？会进入回收站。', { title: '删除文章', confirmText: '删除' })) {
    submit({ action: 'post-delete', id: editingPost }, () => { postDirty = false; $('post-editor').hidden = true; }).catch(() => {});
  }
});

// ---------------------------------------------------------------- 回收站
async function renderTrash() {
  const res = await fetch('/api/trash');
  const { items } = await res.json();
  const badge = $('trash-badge');
  badge.hidden = !items.length;
  badge.textContent = items.length ? String(items.length) : '';
  const list = $('trash-list');
  list.replaceChildren();
  if (!items.length) list.append(el('p', { class: 'status', text: '回收站是空的。' }));
  for (const item of items) {
    list.append(el('div', { class: 'album-item' },
      el('div', { class: 'grow' }, el('strong', { text: item.title }), el('small', { text: `${item.type === 'photo' ? '照片' : '文章'} · ${item.id ?? ''} · ${(item.removedAt ?? '').slice(0, 16).replace('T', ' ')}` })),
      button('恢复', () => submit({ action: 'trash-restore', key: item.key }, () => notice('已恢复。')).catch((e) => notice(e.message))),
      button('彻底删除', async () => {
        if (await askConfirm(`彻底删除「${item.title}」？不可恢复。`, { title: '彻底删除', confirmText: '彻底删除' })) {
          submit({ action: 'trash-purge', key: item.key }).catch(() => {});
        }
      }, 'danger'),
    ));
  }
}

// ---------------------------------------------------------------- 发布
$('run-check').addEventListener('click', async () => {
  $('check-summary').textContent = '正在检查…';
  $('check-output').textContent = '';
  try {
    const res = await fetch('/api/check', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    const data = await res.json();
    $('check-summary').textContent = data.ok ? '✓ 检查通过' : '✗ 检查发现问题';
    $('check-output').textContent = data.output;
  } catch (error) { $('check-summary').textContent = error.message; }
});

async function loadGit() {
  const response = await fetch('/api/git');
  const info = await response.json();
  const control = $('git-push');
  if (!response.ok || !info.ok) {
    $('git-summary').textContent = info.error || info.reason || '无法读取仓库状态。';
    $('publish-dot').hidden = true;
    control.disabled = true;
    return;
  }
  const state = [];
  if (info.changeCount) state.push(`${info.changeCount} 个文件待提交`);
  if (info.ahead) state.push(`${info.ahead} 个提交待推送`);
  if (info.behind) state.push(`落后远端 ${info.behind} 个提交`);
  $('git-summary').textContent = (library.oss ? '香港 OSS · 推送前自动同步照片和实况 · ' : '') + `分支 ${info.branch} · ${state.length ? state.join('，') : '已与 GitHub 同步'}${info.lastCommit ? ' · 最近提交 ' + info.lastCommit : ''}`;
  if (!$('git-message').value && info.changeCount) $('git-message').placeholder = `更新相册内容（${info.changeCount} 个文件）`;
  $('publish-dot').hidden = !info.changeCount && !info.ahead;
  control.disabled = Boolean(info.pushing) || (!info.changeCount && !info.ahead) || info.behind > 0;
}
$('git-push').addEventListener('click', async () => {
  const control = $('git-push');
  control.disabled = true;
  $('git-status').textContent = library.oss ? '正在同步香港 OSS 并校验媒体，通过后将推送到 GitHub…' : '正在提交并推送…';
  try {
    const data = await api('/api/git', { message: $('git-message').value });
    $('git-status').textContent = data.noop ? '没有需要推送的改动。' : `已推送到 ${data.branch}${data.commit ? '（' + data.commit + '）' : ''}，GitHub Actions 检查通过后将发布个人主页。`;
    $('git-message').value = '';
  } catch (error) { $('git-status').textContent = error.message; }
  finally { await loadGit().catch(() => {}); }
});

async function loadPublish() {
  const response = await fetch('/api/publish');
  const { target, publishing } = await response.json();
  $('publish-target').textContent = target ? `${target.project} · ${target.branch} · ${target.site}` : '未配置 Pages 项目（当前通过 GitHub 自动部署即可发布）。';
  if (!target) return;
  if (publishing) { $('publish-status').textContent = '已有发布任务正在执行。'; setTimeout(loadPublish, 3000); return; }
  $('publish').disabled = false;
  $('publish').onclick = async () => {
    if (!await askConfirm(`把当前已保存的整个站点发布到 ${target.site}？`, { title: '发布站点', confirmText: '发布', danger: false })) return;
    $('publish').disabled = true;
    $('publish-status').textContent = '正在验收、构建并上传，可能需要几分钟…';
    try {
      const result = await api('/api/publish', { confirm: target.project });
      $('publish-status').textContent = 'Cloudflare Pages 已接收部署。';
      $('published-link').href = result.deployment || result.site;
      $('published-link').hidden = false;
    } catch (error) { $('publish-status').textContent = error.message; }
    finally { $('publish').disabled = false; }
  };
}

// ---------------------------------------------------------------- 初始化
function renderAll() {
  const current = category.value;
  category.replaceChildren(...library.categories.map((c) => new Option(c.label, c.slug)));
  if (library.categories.some((c) => c.slug === current)) category.value = current;
  const groupItems = groups().map((g) => [g.id, g.title]);
  options($('upload-group'), groupItems, '其他照片');
  options($('filter-group'), [['__none', '未分组'], ...groupItems], '全部分组');
  const locations = [...new Set(library.photos.map((p) => p.location?.trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'zh'));
  $('location-suggestions').replaceChildren(...locations.map((loc) => el('option', { value: loc })));
  const trashCount = library.trashCount ?? 0;
  const trashBadge = $('trash-badge');
  trashBadge.hidden = !trashCount;
  trashBadge.textContent = trashCount ? String(trashCount) : '';
  renderPhotos();
  renderQueue();
  if (!$('tab-albums').hidden) renderAlbums();
  if (!$('tab-posts').hidden) renderPosts();
  if (!$('tab-trash').hidden) renderTrash();
  loadGit().catch(() => {});
}
category.addEventListener('change', () => { selected.clear(); lastSelectedId = null; page = 0; renderAll(); if (!$('tab-albums').hidden) renderAlbums(); });

document.addEventListener('keydown', (event) => {
  if (!(event.metaKey || event.ctrlKey) || event.key !== 'Enter') return;
  const dialog = document.querySelector('dialog[open]');
  const form = dialog?.querySelector('form');
  if (form && !busy) {
    event.preventDefault();
    form.requestSubmit();
  }
});

try {
  await refresh();
  if (library.categories.some((c) => c.slug === 'disney')) category.value = 'disney';
  renderAll();
  loadPublish().catch(() => {});
} catch (error) { notice(error.message); }

// ---------------------------------------------------------------- 分段控件滑块（纯视觉）
// CSP 禁止内联脚本，故放在外部模块中；只读取 DOM 状态定位白色选中块，不影响业务逻辑。
(() => {
  const track = document.getElementById('tabs');
  const thumb = track?.querySelector('.seg__thumb');
  if (!track || !thumb) return;
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) thumb.style.transition = 'none';
  const place = () => {
    const active = track.querySelector('button[aria-selected="true"]');
    if (!active) return;
    const r = active.getBoundingClientRect();
    const t = track.getBoundingClientRect();
    if (!r.width) return;
    thumb.style.width = `${r.width}px`;
    thumb.style.transform = `translateX(${r.left - t.left - 3 + track.scrollLeft}px)`;
  };
  new MutationObserver(() => requestAnimationFrame(place)).observe(track, {
    subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['aria-selected', 'hidden'],
  });
  addEventListener('resize', place);
  place();
})();
