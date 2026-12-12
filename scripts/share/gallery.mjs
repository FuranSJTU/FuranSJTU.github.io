const substitutions = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escape = (value) => value.replace(/[&<>"']/g, (character) => substitutions[character]);

function document(title, content) {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(title)}</title>
<style>
  :root { color-scheme: light; font-family: system-ui, sans-serif; background: #f7f5f0; color: #252521; }
  body { margin: 0; }
  main { max-width: 72rem; margin: auto; padding: clamp(1.5rem, 6vw, 4.5rem); }
  h1 { margin: 0; font-family: Georgia, "Songti SC", SimSun, serif; font-size: clamp(2rem, 5vw, 3.5rem); overflow-wrap: anywhere; }
  .count { color: #565650; margin: .75rem 0 2rem; }
  .photos { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(16rem, 100%), 1fr)); align-items: start; gap: 1.25rem; }
  figure { margin: 0; }
  figure a { display: block; border-radius: .5rem; overflow: hidden; background: #eeebe3; }
  figure a:focus-visible { outline: .2rem solid #3a5c53; outline-offset: .25rem; }
  img { display: block; width: 100%; aspect-ratio: 4 / 3; object-fit: contain; }
  figcaption { padding: .6rem .15rem 0; line-height: 1.55; overflow-wrap: anywhere; white-space: pre-line; }
</style>
</head>
<body><main>${content}</main></body>
</html>`;
}

export function renderShare(id, { title, photos }) {
  const figures = photos.map((photo, index) => {
    const imageUrl = `/s/${id}/images/${index}.webp`;
    const alt = escape(photo.alt || photo.title || `照片 ${index + 1}`);
    const caption = photo.title ? `<figcaption>${escape(photo.title)}</figcaption>` : '';
    return `<figure><a href="${imageUrl}"><img src="${imageUrl}" alt="${alt}" loading="${index < 4 ? 'eager' : 'lazy'}" decoding="async"></a>${caption}</figure>`;
  }).join('\n');
  return document(title, `<h1>${escape(title)}</h1><p class="count">${photos.length} 张照片</p><div class="photos">${figures}</div>`);
}

export function renderUnavailable() {
  return document('分享不可用', '<h1>分享不可用</h1><p>分享可能已过期或被撤销，请向分享者获取新链接。</p>');
}
