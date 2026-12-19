// @ts-check
import { defineConfig } from 'astro/config';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { shareImages } from './scripts/editor/media.mjs';

// https://astro.build/config
//
// site 决定 canonical / sitemap / robots / 分享预览里使用的绝对域名（单一来源）。
//
// 取值优先级：
//   1. 构建进程的 SITE_URL（Cloudflare Pages 的变量配置）。
//   2. 项目根目录 .env 的 SITE_URL（本地覆盖）。
//   3. 本地默认地址。

/**
 * @param {string} key
 * @returns {string | null}
 */
function readDotEnvKey(key) {
  const envFile = path.resolve(path.dirname(new URL(import.meta.url).pathname), '.env');
  if (!existsSync(envFile)) return null;
  let last = null;
  for (const line of readFileSync(envFile, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (m && m[1] === key) {
      // 同一 key 多次出现时以最后一次为准
      let v = m[2].trim();
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
        v = v.slice(1, -1);
      }
      if (v) last = v;
    }
  }
  return last;
}

const site = process.env.SITE_URL?.trim() || readDotEnvKey('SITE_URL') || 'http://localhost:4321';
const outDir = process.env.ASTRO_OUT_DIR?.trim() || readDotEnvKey('ASTRO_OUT_DIR') || 'dist';

export default defineConfig({
  site,
  base: process.env.SITE_BASE_PATH || '/',
  outDir,
  integrations: [{
    name: 'share-identical-images',
    hooks: { 'astro:build:done': ({ dir }) => shareImages(dir) },
  }],
  trailingSlash: 'ignore',
});
