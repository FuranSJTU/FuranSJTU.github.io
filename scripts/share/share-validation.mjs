const MAX_REQUEST_BYTES = 24 * 1024 * 1024;
const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
const MAX_PHOTOS = 30;
const MAX_BASE64_LENGTH = Math.ceil(MAX_IMAGE_BYTES / 3) * 4;

export class ShareError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export async function readShareRequest(request) {
  const contentType = request.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  if (contentType !== 'application/json') throw new ShareError(415, '请使用 JSON 上传分享。');
  if (Number(request.headers.get('content-length')) > MAX_REQUEST_BYTES) {
    throw new ShareError(413, '照片分享的上传体积超过 24 MiB。');
  }
  if (!request.body) throw new ShareError(400, '缺少分享内容。');

  const reader = request.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let size = 0;
  let json = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_REQUEST_BYTES) {
        void reader.cancel().catch(() => {});
        throw new ShareError(413, '照片分享的上传体积超过 24 MiB。');
      }
      json += decoder.decode(value, { stream: true });
    }
    return validateShare(JSON.parse(json + decoder.decode()));
  } catch (error) {
    if (error instanceof ShareError) throw error;
    throw new ShareError(400, '分享内容格式无效。');
  } finally {
    reader.releaseLock();
  }
}

function cleanText(value, maxLength) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string' || value.length > maxLength * 2 || Array.from(value).length > maxLength) {
    throw new ShareError(400, `分享文字超过 ${maxLength} 字或格式无效。`);
  }
  return value.trim().toWellFormed();
}

function validateShare(data) {
  if (!data || !['7d', 'never'].includes(data.expiresIn)) {
    throw new ShareError(400, '请选择分享有效期。');
  }
  if (!Array.isArray(data.photos) || !data.photos.length || data.photos.length > MAX_PHOTOS) {
    throw new ShareError(400, `每条分享可包含 1–${MAX_PHOTOS} 张照片。`);
  }

  const photos = data.photos.map((photo) => {
    if (typeof photo?.image !== 'string' || !photo.image.length) {
      throw new ShareError(400, '缺少 WebP 照片。');
    }
    if (photo.image.length > MAX_BASE64_LENGTH) throw new ShareError(413, '单张分享照片超过 4 MiB。');
    return { title: cleanText(photo.title, 250), alt: cleanText(photo.alt, 2000), image: photo.image };
  });
  return { title: cleanText(data.title, 100) || '照片分享', expiresIn: data.expiresIn, photos };
}

export function decodeWebp(image) {
  let bytes;
  try {
    if (typeof Uint8Array.fromBase64 === 'function') {
      bytes = Uint8Array.fromBase64(image, { lastChunkHandling: 'strict' });
    } else {
      const raw = atob(image);
      bytes = new Uint8Array(raw.length);
      for (let index = 0; index < raw.length; index++) bytes[index] = raw.charCodeAt(index);
    }
  } catch {
    throw new ShareError(400, '照片编码无效。');
  }
  if (bytes.length > MAX_IMAGE_BYTES) throw new ShareError(413, '单张分享照片超过 4 MiB。');
  if (!isStillWebp(bytes)) throw new ShareError(400, '请上传已去除元数据的静态 WebP 照片。');
  return bytes;
}

function isStillWebp(bytes) {
  const tag = (offset) => String.fromCharCode(...bytes.subarray(offset, offset + 4));
  if (bytes.length < 21 || tag(0) !== 'RIFF' || tag(8) !== 'WEBP') return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(4, true) !== bytes.length - 8) return false;

  let imageChunks = 0;
  let offset = 12;
  while (offset + 8 <= bytes.length) {
    const kind = tag(offset);
    const size = view.getUint32(offset + 4, true);
    const nextOffset = offset + 8 + size + size % 2;
    if (nextOffset > bytes.length) return false;
    if (kind === 'VP8 ' || kind === 'VP8L') imageChunks++;
    if (!['VP8 ', 'VP8L', 'VP8X', 'ALPH', 'ICCP'].includes(kind)) return false;
    if (kind === 'VP8X' && (size !== 10 || (bytes[offset + 8] & 0x0e))) return false;
    offset = nextOffset;
  }
  return imageChunks === 1 && offset === bytes.length;
}
