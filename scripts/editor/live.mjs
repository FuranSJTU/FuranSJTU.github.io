import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { root } from './lib.mjs';

const run = promisify(execFile);
export const maxLiveBytes = 40 * 1024 * 1024;
export const staging = path.join(root, '.album-editor-staging');

export async function withUploadScratch(callback) {
  await fs.mkdir(staging, { recursive: true, mode: 0o700 });
  const scratch = await fs.mkdtemp(path.join(staging, 'upload-'));
  try {
    return await callback(scratch);
  } finally {
    await fs.rm(scratch, { recursive: true, force: true }).catch((error) => {
      console.warn(`[上传] 未清理暂存目录 ${scratch}`, error.message);
    });
  }
}

export async function renderLiveVideo(live, scratch, output) {
  const bytes = Buffer.from(typeof live?.video === 'string' ? live.video : '', 'base64');
  if (!/\.mov$/i.test(live?.filename ?? '') || !bytes.length || bytes.length > maxLiveBytes) {
    throw new Error('请选择有效的配套 MOV，文件不能超过 40 MB。');
  }

  const source = path.join(scratch, 'live-source.mov');
  await fs.writeFile(source, bytes, { mode: 0o600 });
  try {
    // macOS 默认过滤隐私元数据，并生成支持边下载边播放的 H.264 MP4。
    await run('/usr/bin/avconvert', [
      '--source', source, '--preset', 'Preset1280x720', '--output', output,
    ], { timeout: 120_000 });
    const { stdout } = await run('exiftool', ['-s', '-a', '-GPS*', '-Location*', output], { timeout: 15_000 });
    if (stdout.trim()) throw new Error('视频仍含地理位置元数据。');
  } catch (error) {
    throw new Error('实况视频转换失败，请检查 MOV 文件和本机视频工具。', { cause: error });
  }
  const size = (await fs.stat(output)).size;
  if (!size || size > 20 * 1024 * 1024) throw new Error('转换后的实况视频必须在 20 MB 以内。');
}
