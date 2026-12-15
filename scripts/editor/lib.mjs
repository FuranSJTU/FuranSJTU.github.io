// 编辑器共享常量与小工具
import { promises as fs } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = fileURLToPath(new URL('../../', import.meta.url));
export const dataPath = path.join(root, 'src/data/photos.json');
export const groupsPath = path.join(root, 'src/data/album-sections.json');
export const homepagePath = path.join(root, 'src/data/homepage.json');
export const blogDir = path.join(root, 'src/content/blog');
export const assets = path.join(root, 'public/photos');
export const originals = path.join(root, 'originals');
export const trash = path.join(root, '.album-editor-trash');
export const SLUG_RE = /^[a-z0-9][a-z0-9-]*$/;

export const readJson = async (file) => JSON.parse(await fs.readFile(file, 'utf8'));
export const writeJson = (file, value) => fs.writeFile(file, JSON.stringify(value, null, 2) + '\n');

/** 事务：所有 write/move 先执行，任一失败则按相反顺序回滚 */
export async function transaction(callback) {
  const undo = [];
  const tx = {
    async write(file, value) {
      let old = null;
      try { old = await fs.readFile(file); } catch (e) { if (e.code !== 'ENOENT') throw e; }
      await writeJson(file, value);
      undo.push(() => (old ? fs.writeFile(file, old) : fs.rm(file, { force: true })));
    },
    async move(from, to, optional = false) {
      await fs.mkdir(path.dirname(to), { recursive: true });
      try {
        await fs.rename(from, to);
        undo.push(() => fs.rename(to, from));
      } catch (error) {
        if (!optional || error.code !== 'ENOENT') throw error;
      }
    },
  };
  try {
    return await callback(tx);
  } catch (error) {
    for (const rollback of undo.reverse()) await rollback().catch(() => {});
    throw error;
  }
}

export function required(value, label, min = 1, max = 120) {
  const text = String(value ?? '').trim();
  if (text.length < min || text.length > max) throw new Error(`${label}需要 ${min}–${max} 个字。`);
  return text;
}

/** 中文 → 拼音首字母不可行，这里用可读的 ascii 回退：按时间戳生成唯一 slug */
export function slugify(input) {
  const base = String(input ?? '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return base || `album-${Date.now().toString(36)}`;
}

export function text(value, max = 5000) {
  return String(value ?? '').trim().slice(0, max);
}

export const now = () => new Date().toISOString();

export const sha = (buf) => createHash('sha256').update(buf).digest('hex').slice(0, 32);

/** 博客 frontmatter 解析（仅支持本项目的扁平 key 列表） */
export function parseFrontmatter(raw) {
  const fm = /^---\n([\s\S]*?)\n---\n?/.exec(raw);
  if (!fm) return { meta: {}, body: raw };
  const meta = {};
  for (const line of fm[1].split('\n')) {
    const m = /^([A-Za-z]+):\s*(.*)$/.exec(line);
    if (!m) continue;
    let v = m[2].trim();
    if (v.startsWith('[') && v.endsWith(']')) v = v.slice(1, -1).split(',').map((s) => s.trim().replace(/^["']|["']$/g, '')).filter(Boolean);
    else v = v.replace(/^["']|["']$/g, '');
    meta[m[1]] = v;
  }
  return { meta, body: raw.slice(fm[0].length) };
}

export function buildFrontmatter(meta) {
  const q = (v) => (/[:"'\n#]/.test(v) || v === '' ? JSON.stringify(v) : v);
  const lines = [];
  for (const [k, v] of Object.entries(meta)) {
    if (v === undefined || v === null) continue;
    lines.push(Array.isArray(v) ? `${k}: [${v.map((s) => JSON.stringify(s)).join(', ')}]` : `${k}: ${q(String(v))}`);
  }
  return `---\n${lines.join('\n')}\n---\n`;
}
