import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execute = promisify(execFile);

const MAX_MESSAGE = 200;
const GIT_TIMEOUT = 120_000;
const COMMIT_TIMEOUT = 60_000;
const PUSH_TIMEOUT = 10 * 60_000;

/**
 * 执行 git 命令。任何需要交互的环节都直接失败，避免编辑器请求挂死。
 */
async function git(root, args, { env = process.env, timeout = GIT_TIMEOUT } = {}) {
  const result = await execute('git', args, {
    cwd: root,
    env: { ...env, GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '', SSH_ASKPASS: '', GIT_PAGER: 'cat' },
    maxBuffer: 8 * 1024 * 1024,
    timeout,
  });
  return result.stdout.trim();
}

async function tryGit(root, args, options) {
  try {
    return await git(root, args, options);
  } catch {
    return '';
  }
}

/** 把 git 的原始报错翻译成用户能看懂的一句话。 */
function explain(error, stage, timeout = GIT_TIMEOUT) {
  if (error.code === 'ETIMEDOUT' || (error.killed && error.signal === 'SIGTERM')) {
    return new Error(`${stage}超时（超过 ${timeout / 60_000} 分钟）。请确认网络后重试。`);
  }
  const raw = `${error.stderr ?? ''}\n${error.stdout ?? ''}\n${error.message ?? ''}`;
  if (/could not read Username|terminal prompts disabled|Authentication failed|Permission denied \(publickey\)|403 Forbidden|Invalid username or password/i.test(raw)) {
    return new Error('这台电脑还没有登录 GitHub。请先在「终端」运行 gh auth login 完成一次授权，再回来推送。');
  }
  if (/non-fast-forward|fetch first/i.test(raw)) {
    return new Error('远端有本地没有的新提交，推送被拒绝。请先在终端运行 git pull --rebase 后再推送。');
  }
  if (/Could not resolve host|Connection timed out|Failed to connect|network is unreachable/i.test(raw)) {
    return new Error('连接 GitHub 失败，请检查网络后重试。');
  }
  if (/not a git repository/i.test(raw)) {
    return new Error('这个目录不是 Git 仓库，无法推送。');
  }
  const first = raw.split('\n').map((line) => line.trim()).filter(Boolean)[0];
  return new Error(`${stage}失败${first ? '：' + first : '。'}`);
}

/** 读取仓库当前状态，供界面展示。 */
export async function gitInfo(root, { env = process.env } = {}) {
  const inside = await tryGit(root, ['rev-parse', '--is-inside-work-tree'], { env });
  if (inside !== 'true') {
    return { ok: false, reason: '这个目录不是 Git 仓库。' };
  }
  const branch = (await tryGit(root, ['rev-parse', '--abbrev-ref', 'HEAD'], { env })) || '（未知）';
  const remote = await tryGit(root, ['remote', 'get-url', 'origin'], { env });
  const status = await git(root, ['status', '--porcelain=v1', '--untracked-files=normal'], { env });
  const changes = status ? status.split('\n').filter(Boolean) : [];
  const upstream = await tryGit(root, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'], { env });
  let ahead = 0;
  let behind = 0;
  if (upstream) {
    ahead = Number(await tryGit(root, ['rev-list', '--count', `${upstream}..HEAD`], { env })) || 0;
    behind = Number(await tryGit(root, ['rev-list', '--count', `HEAD..${upstream}`], { env })) || 0;
  }
  const lastCommit = await tryGit(root, ['log', '-1', '--format=%h %s'], { env });
  return {
    ok: true,
    branch,
    remote,
    upstream: upstream || null,
    ahead,
    behind,
    changes: changes.slice(0, 40),
    changeCount: changes.length,
    lastCommit,
  };
}

/**
 * 把本地改动提交并推送到 GitHub。
 * 没有改动但存在未推送提交时，只推送；两者都没有时返回 noop。
 */
export async function gitSync(root, { message, env = process.env } = {}) {
  const info = await gitInfo(root, { env });
  if (!info.ok) throw new Error(info.reason);
  if (!info.remote) throw new Error('仓库没有配置 origin 远端，无法推送。');
  if (!info.branch || info.branch === 'HEAD' || info.branch.startsWith('（')) {
    throw new Error('当前不在任何分支上（可能是分离 HEAD）。请在终端切回 main 后再推送。');
  }
  if (info.behind > 0) {
    throw new Error(`远端比本地多 ${info.behind} 个提交。请先在终端运行 git pull --rebase 再推送。`);
  }

  const text = String(message ?? '').trim().replace(/\s+/g, ' ').slice(0, MAX_MESSAGE);
  let files = 0;

  const staged = info.changeCount > 0;
  if (staged) {
    try {
      await git(root, ['add', '-A'], { env });
    } catch (error) {
      throw explain(error, '暂存改动');
    }
    const message2 = text || `更新相册内容（${info.changeCount} 个文件）`;
    try {
      await git(root, ['commit', '-m', message2], { env, timeout: COMMIT_TIMEOUT });
    } catch (error) {
      throw explain(error, '提交', COMMIT_TIMEOUT);
    }
    files = info.changeCount;
  }

  const after = await gitInfo(root, { env });
  if (!after.ahead && !files) {
    return { ok: true, noop: true, branch: after.branch, message: '没有需要推送的改动。' };
  }

  try {
    if (after.upstream) await git(root, ['push', 'origin', after.branch], { env, timeout: PUSH_TIMEOUT });
    else await git(root, ['push', '-u', 'origin', after.branch], { env, timeout: PUSH_TIMEOUT });
  } catch (error) {
    const detail = explain(error, '推送', PUSH_TIMEOUT);
    detail.message += '（本地提交已保留，可以再次推送。）';
    throw detail;
  }

  const head = await tryGit(root, ['log', '-1', '--format=%h'], { env });
  const subject = await tryGit(root, ['log', '-1', '--format=%s'], { env });
  return {
    ok: true,
    branch: after.branch,
    commit: head,
    files,
    commitMessage: files ? subject : '',
    pushed: after.ahead || (files ? 1 : 0),
  };
}
