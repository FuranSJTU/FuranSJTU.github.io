// 轻量 Markdown 渲染（供博客正文使用；不引入依赖）
// 支持：# 标题、**粗体**、*斜体*、`行内代码`、[链接](url)、> 引用、- 列表、--- 分隔线、![图](url)、
// 以及项目自定义占位符 [[photo:<id>]] / [[group:<slug>/<gid>]]（引用相册照片，保持稳定 ID）。
import { withBase } from '@/data/urls';
import photosData from '@/data/photos.json';
import sectionsData from '@/data/album-sections.json';
import { photoSrcset } from '@/data/photo-srcset';
import type { PhotoEntry } from '@/data/types';

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function inline(text: string): string {
  return esc(text)
    .replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (_match, alt, url) => `<img src="${withBase(url)}" alt="${alt}" loading="lazy">`)
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_match, label, url) => `<a href="${withBase(url)}">${label}</a>`)
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\*([^*]+)\*/g, '<em>$1</em>')
    .replace(/`([^`]+)`/g, '<code>$1</code>');
}

const slugOf = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '');

function photoFigure(photo: PhotoEntry, caption?: string): string {
  const fallback = photo.src[800] ?? photo.src[400];
  const sizes = '(min-width: 768px) 672px, 100vw';
  return `<figure class="post-photo"><picture><source type="image/avif" srcset="${photoSrcset(photo, 'avif')}" sizes="${sizes}"><img src="${withBase(fallback.webp)}" srcset="${photoSrcset(photo, 'webp')}" sizes="${sizes}" width="${photo.width}" height="${photo.height}" alt="${esc(photo.alt)}" loading="lazy" decoding="async"></picture><figcaption><a href="${withBase(`/photo/${photo.id}/`)}">${esc(caption ?? photo.title)}</a>${photo.description ? `<span>${esc(photo.description)}</span>` : ''}</figcaption></figure>`;
}

function expandEmbeds(text: string): string {
  return text
    .replace(/\[\[photo:([^\]]+)\]\]/g, (_, id) => {
      const p = photosData.photos.find((x) => x.id === id) as PhotoEntry | undefined;
      return p ? photoFigure(p) : `<p class="post-missing">缺失照片：${esc(id)}</p>`;
    })
    .replace(/\[\[group:([^\]]+)\/([^\]]+)\]\]/g, (_, slug, gid) => {
      const g = (sectionsData as Record<string, { id: string; title: string; photoIds: string[] }[]>)[slug]?.find((x) => x.id === gid);
      if (!g) return `<p class="post-missing">缺失分组：${esc(slug)}/${esc(gid)}</p>`;
      return g.photoIds.map((pid) => photosData.photos.find((x) => x.id === pid) as PhotoEntry | undefined).filter((p): p is PhotoEntry => Boolean(p)).map((p) => photoFigure(p, `${g.title} · ${p.title}`)).join('');
    });
}

export function renderMarkdown(src: string): string {
  const lines = expandEmbeds(src).split('\n');
  const out: string[] = [];
  let list: 'ul' | 'ol' | null = null;
  let para: string[] = [];
  const flushPara = () => { if (para.length) { out.push(`<p>${inline(para.join(' '))}</p>`); para = []; } };
  const closeList = () => { if (list) { out.push(`</${list}>`); list = null; } };
  const isHtml = (s: string) => /^<(figure|p class="post-missing")/.test(s.trim());

  for (const raw of lines) {
    const line = raw.replace(/\s+$/, '');
    if (isHtml(line)) { flushPara(); closeList(); out.push(line); continue; }
    const h = /^(#{1,6}) (.+)$/.exec(line);
    if (h) { flushPara(); closeList(); const level = h[1].length; const text = h[2]; out.push(`<h${level} id="${slugOf(text)}">${inline(text)}</h${level}>`); continue; }
    if (/^---+$/.test(line)) { flushPara(); closeList(); out.push('<hr>'); continue; }
    if (/^&gt;/.test(esc(line)) || /^> /.test(line)) { flushPara(); closeList(); out.push(`<blockquote>${inline(line.replace(/^> ?/, ''))}</blockquote>`); continue; }
    const li = /^[-*] (.+)$/.exec(line);
    if (li) { flushPara(); if (list !== 'ul') { closeList(); out.push('<ul>'); list = 'ul'; } out.push(`<li>${inline(li[1])}</li>`); continue; }
    const oli = /^\d+\. (.+)$/.exec(line);
    if (oli) { flushPara(); if (list !== 'ol') { closeList(); out.push('<ol>'); list = 'ol'; } out.push(`<li>${inline(oli[1])}</li>`); continue; }
    if (!line) { flushPara(); closeList(); continue; }
    para.push(line);
  }
  flushPara(); closeList();
  return out.join('\n');
}
