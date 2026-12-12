#!/usr/bin/env node
/**
 * scripts/run-astro.mjs — 跨平台的 astro CLI 包装器
 *
 * 为什么存在：
 *   Astro 启动时会初始化遥测，需要在用户主目录（macOS 为
 *   ~/Library/Preferences/astro）创建配置目录。在受限环境
 *   （沙箱、CI 的某些 runner、只读 HOME）中这一步会 EPERM，
 *   导致 astro 任何子命令（包括 build/check）直接崩溃，
 *   错误信息却只指向遥测，容易误判为构建失败。
 *
 * 做法：
 *   以 child_process.spawn 重新启动 astro CLI，并在子进程环境中
 *   预先设置 ASTRO_TELEMETRY_DISABLED=1。环境变量必须在 Node
 *   进程启动前设置才有效（Astro 读取 .env 文件晚于遥测初始化，
 *   所以 .env 方案无效，postinstall 预写配置目录在只读环境也无效）。
 *
 * 行为：
 *   - 参数原样透传：npm run build 等价于 astro build
 *   - 退出码原样透传
 *   - 如果显式设置了 ASTRO_TELEMETRY_DISABLED，尊重用户的值
 */

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const astroBin = path.resolve(__dirname, '..', 'node_modules', 'astro', 'bin', 'astro.mjs');
if (!existsSync(astroBin)) {
  console.error('[run-astro] 找不到 astro CLI（node_modules/astro/bin/astro.mjs）。请先运行 npm install。');
  process.exit(1);
}

const args = process.argv.slice(2);
const env = { ...process.env };
if (!env.ASTRO_TELEMETRY_DISABLED) {
  env.ASTRO_TELEMETRY_DISABLED = '1';
}

const child = spawn(process.execPath, [astroBin, ...args], {
  stdio: 'inherit',
  env,
});

child.on('error', (err) => {
  console.error(`[run-astro] 启动 astro 失败：${err.message}`);
  process.exit(1);
});

child.on('exit', (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  else process.exit(code ?? 1);
});
