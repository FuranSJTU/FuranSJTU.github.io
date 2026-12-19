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

// Keep the original conversion if an encoder is unavailable or either quality check fails.
async function compactLive(output, scratch) {
  const originalSize = (await fs.stat(output)).size;
  if (originalSize < 1_000_000) return;
  const script = path.join(root, 'scripts/editor/CompactLive.swift');
  for (const rate of ['3400000', '4800000']) {
    const candidate = path.join(scratch, 'compact-' + rate + '.mp4');
    try {
      await run('/usr/bin/swift', ['-O', '-suppress-warnings', script, output, candidate, rate], { timeout: 60000 });
      if ((await fs.stat(candidate)).size < originalSize * 0.95) await fs.rename(candidate, output);
      return;
    } catch (error) {
      if (!error.stdout?.includes('quality')) break;
    }
  }
  console.warn('实况未通过压缩验证，已保留原转换版本。');
}

export async function renderLiveVideo(live, scratch, output, still, fullQuality = false) {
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
    await alignLiveVideo(output, still, scratch);
    if (!fullQuality) await compactLive(output, scratch);
    const { stdout } = await run('exiftool', ['-s', '-a', '-GPS*', '-Location*', output], { timeout: 15_000 });
    if (stdout.trim()) throw new Error('视频仍含地理位置元数据。');
  } catch (error) {
    throw new Error('实况视频转换失败，请检查 MOV 文件和本机视频工具。', { cause: error });
  }
  const size = (await fs.stat(output)).size;
  if (!size || size > 20 * 1024 * 1024) throw new Error('转换后的实况视频必须在 20 MB 以内。');
}

// Change only the track matrix, leaving the encoded video and audio intact.
export async function alignLiveVideo(video, still, scratch) {
  const {default:sharp} = await import('sharp');
  const {width, height} = await sharp(still).metadata();
  const {stdout} = await run('exiftool', ['-n','-T','-ImageWidth','-ImageHeight','-Rotation',video]);
  const [w,h,angle] = stdout.trim().split(/\s+/).map(Number);
  const rotation = angle || 0;
  if (!w || !h || !width || !height) throw Error('无法读取画面尺寸');
  const landscape = rotation % 180 ? h > w : w > h;
  if (width === height || w === h || landscape === (width > height)) return 0;
  const extract = () => run('/usr/bin/swift', ['-suppress-warnings', path.join(root,'scripts/editor/LiveFrames.swift'),video,scratch], {timeout:60000});
  const pixels = async (file, degrees) => {
    const frame = await sharp(file).rotate(degrees)
      .resize(120, Math.round(120 * height / width), {fit:'cover'}).png().toBuffer();
    return sharp(frame).resize(48,48,{fit:'fill'}).removeAlpha().toColourspace('srgb').raw().toBuffer();
  };
  const ref = await pixels(still,0);
  const score = async (degrees) => {
    const errors = [];
    for (let i=0;i<3;i++) {
      const frame = await pixels(path.join(scratch,'frame-'+i+'.png'),degrees);
      errors.push(frame.reduce((sum,value,j)=>sum+Math.abs(value-ref[j]),0)/frame.length);
    }
    return errors.sort((a,b)=>a-b)[1];
  };
  await extract();
  const right = await score(90), left = await score(270);
  const best = Math.min(right,left);
  // Cropped stills can have the opposite aspect ratio without any rotation.
  const upright = await score(0);
  if (upright < best * 0.8 && upright < 60) return 0;
  if (best >= upright * 0.9 || best > 42 || Math.abs(right-left) < 3 || best > Math.max(right,left)*0.85)
    throw Error('无法可靠判断实况方向，请检查配套视频');
  const correction = right < left ? 90 : 270;
  await run('exiftool',['-overwrite_original','-Rotation='+((rotation+correction)%360),video]);
  await extract();
  const frame = await sharp(path.join(scratch,'frame-1.png')).metadata();
  if ((frame.width > frame.height) !== (width > height) || await score(0) > best+2)
    throw Error('实况方向校验失败');
  return correction;
}
