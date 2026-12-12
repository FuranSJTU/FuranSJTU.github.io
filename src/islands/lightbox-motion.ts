export function motionEnabled(): boolean {
  return window.matchMedia?.('(prefers-reduced-motion: no-preference)').matches ?? false;
}

export function motionDuration(element: Element, name: string): number {
  const value = getComputedStyle(element).getPropertyValue(name).trim();
  return parseFloat(value) * (value.endsWith('ms') ? 1 : 1000) || 0;
}

export function animateLightbox(element: Element, frames: Keyframe[], speed: string, easing: string) {
  if (!motionEnabled() || typeof element.animate !== 'function') return;
  return element.animate(frames, {
    duration: motionDuration(element, speed),
    easing: getComputedStyle(element).getPropertyValue(easing).trim(),
  });
}

/**
 * 面板入场 / 退场：只动对话框内部的 grid，不动 dialog 本身——
 * dialog 上一旦有 transform / filter，内部 position: fixed 的飞入图会以它为包含块而错位。
 */
export function animatePanel(dialog: HTMLElement, dir: 'in' | 'out') {
  const grid = dialog.querySelector<HTMLElement>('.lightbox__grid');
  if (!grid) return;
  if (dir === 'in') {
    return animateLightbox(grid, [
      { opacity: 0 },
      { opacity: 1 },
    ], '--dur-modal', '--ease-out');
  }
  return animateLightbox(grid, [
    { opacity: 1 },
    { opacity: 0 },
  ], '--dur-ui', '--ease-in');
}

function visiblePhotoRect(media: HTMLElement, width: number, height: number): DOMRect {
  const box = media.getBoundingClientRect();
  const scale = Math.min(box.width / width, box.height / height);
  const w = width * scale;
  const h = height * scale;
  return new DOMRect(box.x + (box.width - w) / 2, box.y + (box.height - h) / 2, w, h);
}

export function flyPhoto(
  dialog: HTMLDialogElement,
  media: HTMLElement,
  thumbnail: HTMLImageElement | null | undefined,
  width: number,
  height: number,
  closing = false,
  imageUrl?: string,
) {
  if (!motionEnabled() || !thumbnail?.complete || !thumbnail.naturalWidth || !dialog.animate) return;
  const thumb = thumbnail.getBoundingClientRect();
  const full = visiblePhotoRect(media, width, height);
  if (!thumb.width || !full.width || thumb.bottom <= 0 || thumb.top >= innerHeight
    || thumb.right <= 0 || thumb.left >= innerWidth) return;

  const image = document.createElement('img');
  image.src = imageUrl || thumbnail.currentSrc || thumbnail.src;
  image.alt = '';
  image.setAttribute('aria-hidden', 'true');
  image.className = 'lightbox__flight';
  Object.assign(image.style, {
    left: `${full.left}px`, top: `${full.top}px`, width: `${full.width}px`, height: `${full.height}px`,
  });
  dialog.append(image);

  const from = `translate(${thumb.left - full.left}px, ${thumb.top - full.top}px) scale(${thumb.width / full.width}, ${thumb.height / full.height})`;
  const frames = [{ transform: from }, { transform: 'none' }];
  const animation = animateLightbox(image, closing ? frames.reverse() : frames, closing ? '--dur-ui' : '--dur-modal', closing ? '--ease-in-out' : '--ease-out');
  if (!animation) {
    image.remove();
    return;
  }
  media.classList.add('lightbox__media--flying');
  void animation.finished.catch(() => {}).finally(() => {
    image.remove();
    media.classList.remove('lightbox__media--flying');
  });
  return animation;
}
