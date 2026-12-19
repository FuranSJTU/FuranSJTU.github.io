import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import sharp from 'sharp';
import { assets, dataPath, originals, readJson, transaction } from './lib.mjs';
import { renderLiveVideo, withUploadScratch, maxLiveBytes } from './live.mjs';

const run = promisify(execFile);
export async function pair(entries, consume) {
  if (!entries.length) return [];
  const app = path.join(homedir(), 'Applications/光隙实况配对.app');
  await fs.access(app).catch(() => { throw Error('请先安装光隙实况配对。'); });
  const id = randomUUID().toUpperCase();
  const dir = path.join(homedir(), 'Library/Caches/PhotoPair-' + id);
  await fs.mkdir(dir, { mode: 0o700 });
  try {
    const targets = [];
    for (const {photo, image, name} of entries) {
      const target = path.join(dir, targets.length + '.jpg');
      await sharp(image).rotate().resize(256,256,{fit:'inside'}).jpeg({quality:92}).toFile(target);
      const original = name ? image : path.join(originals,photo.category,photo.filename);
      let stamp;
      if (photo.dateSource === 'exif') {
        const exif = await run('exiftool',['-s3','-DateTimeOriginal','-d','%Y-%m-%dT%H:%M:%S',original]).catch(()=>null);
        const time = Date.parse((exif?.stdout || '').trim()+'Z');
        if (Number.isFinite(time)) stamp = time / 1000;
      }
      targets.push({stamp,day:photo.dateSource === 'exif' ? photo.takenAt : '',
        width:photo.width,height:photo.height,name:(name || photo.title).toUpperCase()});
    }
    await fs.writeFile(path.join(dir,'targets.json'),JSON.stringify(targets));
    await run('/usr/bin/open',['-n','-g','-W',app,'--args',id],{timeout:entries.length === 1 ? 120000 : 1800000});
    const states = await readJson(path.join(dir,'result.json'));
    if (states[0] === 'denied') throw Error('请允许「光隙实况配对」访问照片图库。');
    if (states.length !== entries.length) throw Error('图库扫描未完成。');
    for (const [i, state] of states.entries()) {
      if (state !== 'matched') continue;
      try {
        const src = path.join(dir,i+'.MOV');
        if ((await fs.stat(src)).size > maxLiveBytes) throw Error('MOV 超过 40 MB');
        await consume(entries[i].photo,{filename:'paired.MOV',video:await fs.readFile(src,'base64')});
      } catch (e) {
        console.warn('实况处理失败',entries[i].photo.id,e.message);
        states[i]='error';
      }
    }
    return states;
  } finally {
    await fs.rm(dir,{recursive:true,force:true}).catch(()=>console.warn('请清理配对缓存',id));
  }
}

export async function scan(data,validate) {
  const entries=data.photos.filter(p=>!p.live).map(photo=>({photo,image:path.join(assets,photo.id,'w400.webp')}));
  const baseline=JSON.stringify(data);
  return withUploadScratch(async scratch=>{
    const ready=[];
    const states=await pair(entries,async (photo,live)=>{
      const out=path.join(scratch,ready.length+'.mp4');
      await withUploadScratch(tmp=>renderLiveVideo(live,tmp,out,path.join(assets,photo.id,'w400.webp'),photo.fullQuality));
      ready.push({photo,out});
    });
    if (ready.length) await transaction(async tx=>{
      if (JSON.stringify(await readJson(dataPath))!==baseline) throw Error('扫描期间图库有变更，请重新扫描。');
      for (const {photo,out} of ready) {
        const dest=path.join(assets,photo.id,'live.mp4');
        if (await fs.stat(dest).catch(e=>{if(e.code!=='ENOENT') throw e;})) throw Error('已存在视频，未覆盖。');
        await tx.move(out,dest);
        photo.live=true;
      }
      await tx.write(dataPath,data);
      await validate();
    });
    return {scanned:entries.length,added:ready.length,ambiguous:states.filter(s=>s==='ambiguous').length,
      failed:states.filter(s=>['error','unavailable'].includes(s)).length};
  });
}
