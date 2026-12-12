import { withBase } from '@/data/urls';
import type { PhotoEntry } from '@/data/types';

/** 按 src 中实际存在的档位升序生成 srcset（指定格式），档位表以管线产物为准。 */
export function photoSrcset(photo: PhotoEntry, format: 'avif' | 'webp'): string {
  return Object.keys(photo.src)
    .map(Number)
    .sort((a, b) => a - b)
    .filter((width) => photo.src[width])
    .map((width) => `${withBase(photo.src[width][format])} ${width}w`)
    .join(', ');
}
