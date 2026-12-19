import media from './oss.json';

const objects: Record<string, string> = media.files;
const base = import.meta.env.BASE_URL.replace(/\/$/, '');

/** Prefix site-relative paths for project sites hosted under a subpath. */
export function withBase(url: string): string {
  if (import.meta.env.PROD && import.meta.env.PUBLIC_EDITOR_PREVIEW !== '1' && media.origin && url.startsWith('/photos/')) {
    const key = objects[url];
    if (!key || !/^photos\/[a-f0-9]{64}\.(avif|webp|mp4)$/.test(key)) {
      throw new Error('照片尚未同步到 OSS：' + url);
    }
    return media.origin + '/' + key;
  }
  return url.startsWith('/') && !url.startsWith('//') ? base + url : url;
}
