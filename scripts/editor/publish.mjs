import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execute = promisify(execFile);

export function publishTarget(env) {
  const project = env.ALBUM_PAGES_PROJECT?.trim() || '';
  const branch = env.ALBUM_PAGES_BRANCH?.trim() || '';
  const site = env.ALBUM_PUBLIC_URL?.trim() || (project ? `https://${project}.pages.dev` : '');
  const url = URL.canParse(site) ? new URL(site) : null;
  if (!/^[a-z0-9][a-z0-9-]{0,57}$/.test(project)
    || !/^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,99}$/.test(branch)
    || !url || url.protocol !== 'https:' || site.replace(/\/$/, '') !== url.origin
    || !url.hostname.includes('.') || url.port) return null;
  return { project, branch, site: url.origin };
}

export async function publish(root, target, { env = process.env, run = execute } = {}) {
  if (!target) throw new Error('请先在本机配置 Cloudflare Pages 项目和生产分支，再重启编辑器。');
  const buildDir = await mkdtemp(path.join(tmpdir(), 'album-pages-'));
  const options = { cwd: root, env: { ...env, SITE_URL: target.site }, maxBuffer: 4 * 1024 * 1024 };
  let stage = '项目验收';
  try {
    await run(process.execPath, ['scripts/verify.mjs'], { ...options, timeout: 300_000 });
    stage = '生产构建';
    await run(process.execPath, ['scripts/run-astro.mjs', 'build'], {
      ...options, env: { ...options.env, ASTRO_OUT_DIR: buildDir }, timeout: 180_000,
    });
    stage = 'Cloudflare Pages 上传';
    const result = await run(env.ALBUM_WRANGLER || 'wrangler', [
      'pages', 'deploy', buildDir, '--project-name', target.project, '--branch', target.branch,
      '--commit-dirty=true',
    ], { ...options, env: { ...options.env, CI: '1' }, timeout: 300_000 });
    const deployment = [...result.stdout.matchAll(/https:\/\/[a-z0-9.-]+\.pages\.dev\b/gi)].at(-1)?.[0];
    return { site: target.site, deployment };
  } catch (error) {
    console.error(`[发布] ${stage}失败（${error.code ?? '未知错误'}）`);
    if (stage === '项目验收') {
      const failures = (error.stdout ?? '').split('\n').filter((line) => /\|\s*FAIL\s*\|/.test(line)).slice(0, 8);
      throw new Error(`项目验收未通过，已停止发布。${failures.length ? '\n' + failures.join('\n') : ' 可在终端运行 npm run verify 查看详情。'}`);
    }
    if (stage === '生产构建') throw new Error('生产构建失败，已停止发布。可在终端运行 npm run build 查看详情。');
    throw new Error('Cloudflare Pages 未返回成功。请确认 Wrangler 已安装并登录，项目和分支正确。若上传超时，先到 Cloudflare 检查部署记录。');
  } finally {
    await rm(buildDir, { recursive: true, force: true });
  }
}
