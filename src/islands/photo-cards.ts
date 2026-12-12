/**
 * 照片卡片渐进增强（M3）
 * - 视口外的卡片第一次进入时淡入；首屏卡片不参与，避免影响 LCP
 * - 全部行为尊重 prefers-reduced-motion
 */
const REVEAL_STAGGER_LIMIT = 6;

export function enhancePhotoCards() {
  const motion = matchMedia('(prefers-reduced-motion: no-preference)');
  if (!motion.matches) return;

  const items = Array.from(document.querySelectorAll<HTMLElement>('[data-photo-reveal]'));

  if (!('IntersectionObserver' in window)) return;

  const observer = new IntersectionObserver((entries) => {
    let step = 0;
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      observer.unobserve(entry.target);
      if (!motion.matches || entry.target.contains(document.activeElement)) continue;
      const index = Math.min(step++, REVEAL_STAGGER_LIMIT - 1);
      (entry.target as HTMLElement).style.setProperty('--reveal-index', String(index));
      entry.target.setAttribute('data-revealed', '');
    }
  }, { threshold: 0.12, rootMargin: '0px 0px -4% 0px' });

  for (const item of items) {
    if (item.getBoundingClientRect().top < window.innerHeight) continue;
    observer.observe(item);
  }
}
