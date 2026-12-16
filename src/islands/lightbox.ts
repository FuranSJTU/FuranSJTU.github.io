// Lightbox 核心模块（M3 / T3.3–T3.6；灯箱改版为 Apple 官网 Photo Spotlight 组图）
// 零硬编码：照片数据由 Lightbox.astro 注入，行为全部由本模块实现。
// 特性：hash 深链同步、键盘 ←/→/Esc、触摸滑动、焦点陷阱与还原、
// 背景滚动锁定、相邻照片预加载、prefers-reduced-motion 降级。

import { animateLightbox, animatePanel, flyPhoto, motionDuration, motionEnabled } from './lightbox-motion';

import { createLivePlayback } from './live-playback';

export interface LightboxTier { avif: string; webp: string }

export interface LightboxPhoto {
  id: string;
  title: string;
  location?: string;
  tags?: string[];
  alt: string;
  description: string;
  takenAt: string;
  width: number;
  height: number;
  reflection?: string;
  liveVideo?: string;
  thumb: LightboxTier;
  large: LightboxTier;
  /** 全部派生档位，键为宽度（400/800/1200/1600/2400） */
  tiers: Record<number, LightboxTier>;
}

/** 按宽度升序生成 srcset 字符串（指定格式） */
function tierSrcset(tiers: Record<number, LightboxTier>, format: 'avif' | 'webp'): string {
  return Object.keys(tiers)
    .map(Number)
    .sort((a, b) => a - b)
    .filter((w) => tiers[w])
    .map((w) => `${tiers[w][format]} ${w}w`)
    .join(', ');
}

/** 取满足目标像素宽度的最小档位；都不够时用最大档（即源图上限） */
function pickTier(tiers: Record<number, LightboxTier>, need: number): number {
  const widths = Object.keys(tiers)
    .map(Number)
    .sort((a, b) => a - b);
  return widths.find((w) => w >= need) ?? widths[widths.length - 1];
}

const SWIPE_THRESHOLD = 48;
const SWIPE_VELOCITY = 0.42;
const DRAG_DISMISS = 105;
/** 灯箱舞台近似宽度表达式：宽屏扣除侧栏 320px + 间距与内边距，窄屏只留边距 */
const SIZES_EXPR = '(min-width: 1280px) calc(100vw - 440px), calc(100vw - 160px)';

/**
 * 读取由 Lightbox.astro 的 define:vars 脚本挂到 window 上的照片数据。
 * （Astro 7 会把 define:vars 内联为 module 脚本中的 const 声明，
 *  统一由该脚本挂全局，避免 JSON 解析对注入格式的依赖。）
 */
function readData(): LightboxPhoto[] {
  const w = window as unknown as { __LIGHTBOX_DATA__?: LightboxPhoto[] };
  return w.__LIGHTBOX_DATA__ || [];
}

export function initLightbox(root: HTMLElement): void {
  const photos = readData();
  if (photos.length === 0) return;

  const byId = new Map(photos.map((photo, index) => [photo.id, index]));
  const cards = Array.from(root.querySelectorAll<HTMLButtonElement>('[data-photo-id]'));
  if (cards.length === 0) return;

  // 分组作用域：灯箱只在「触发卡片所属分组」内翻页，不跨组。
  // 卡片用 data-photo-group 标记；视觉循环副本可打开灯箱，但同一照片只进入一次翻页列表。
  const cardByPhotoId = new Map<string, HTMLButtonElement>();
  const groupByPhotoId = new Map<string, string>();
  for (const card of cards) {
    const id = card.dataset.photoId ?? '';
    if (!groupByPhotoId.has(id)) groupByPhotoId.set(id, card.dataset.photoGroup ?? '');
    if (!cardByPhotoId.has(id) && !card.closest('[aria-hidden="true"]')) cardByPhotoId.set(id, card);
  }
  // 若某个照片组只有视觉副本，仍保留可用的触发卡片作为后备。
  for (const card of cards) {
    const id = card.dataset.photoId ?? '';
    if (!cardByPhotoId.has(id)) cardByPhotoId.set(id, card);
  }

  /** 构建作用域：优先按触发卡片所属分组；无 trigger（深链）时按照片反查。
   *  返回全局下标数组，按卡片 DOM 顺序，翻页/分页只在其内进行。 */
  function buildScope(index: number, trigger?: HTMLElement | null): number[] {
    const group = trigger?.dataset.photoGroup ?? groupByPhotoId.get(photos[index]?.id ?? '') ?? '';
    const seen = new Set<string>();
    const scoped = cards
      .filter((card) => (card.dataset.photoGroup ?? '') === group)
      .filter((card) => {
        const id = card.dataset.photoId ?? '';
        if (seen.has(id)) return false;
        seen.add(id);
        return true;
      })
      .map((card) => byId.get(card.dataset.photoId ?? ''))
      .filter((idx): idx is number => idx !== undefined);
    // 无标记 / 找不到分组时退回全部照片，保证始终可浏览
    return scoped.length ? scoped : photos.map((_, i) => i);
  }

  let dialogEl: HTMLDialogElement | null = null;
  let activeIndex = 0;
  /** 当前分组作用域：全局下标数组；翻页、分页、hash 均在其内 */
  let scope: number[] = photos.map((_, i) => i);
  let lastTrigger: HTMLElement | null = null;
  let lastVisualTrigger: HTMLElement | null = null;
  let focusables: HTMLElement[] = [];
  let media: HTMLDivElement;
  let layers: HTMLDivElement;
  let livePlayback: ReturnType<typeof createLivePlayback>;
  let previousPreview: HTMLImageElement;
  let nextPreview: HTMLImageElement;
  let mirrorImage: HTMLImageElement;
  let highImage: HTMLImageElement;
  let dotsWrap: HTMLElement;
  /** 悬停预览浮层（放在 dialog 内绝对定位，避免 overflow/top-layer 裁切） */
  let peekEl: HTMLDivElement;
  let peekImg: HTMLImageElement;
  let peekLabel: HTMLSpanElement;
  let caption: HTMLElement;
  let opening: Animation | undefined;
  let change: Animation | undefined;
  let sideChanges: Animation[] = [];
  let retreat: Animation | undefined;
  let closingMotion: Animation | undefined;
  let infoMotion: Animation | undefined;
  let closeState = 0;
  let closing = false;
  let priorOverflow = '';
  let sequence = 0;
  let controlsTimer: number | undefined;
  let ignoreClickUntil = 0;
  const neighbors = new Map<string, HTMLImageElement>();

  // ------------------------------------------------------------ 构建对话框

  function buildDialog(): HTMLDialogElement {
    const dlg = document.createElement('dialog');
    dlg.id = 'lightbox';
    dlg.className = 'lightbox';
    dlg.setAttribute('role', 'dialog');
    dlg.setAttribute('aria-modal', 'true');
    dlg.setAttribute('aria-label', '照片查看器');

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'lightbox__close';
    closeBtn.setAttribute('aria-label', '关闭（Esc）');
    closeBtn.innerHTML = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';
    closeBtn.addEventListener('click', () => close());

    // 左栏：眉题 / 标题 / 描述 / 反思 / 日期
    caption = document.createElement('aside');
    caption.className = 'lightbox__info';
    caption.setAttribute('aria-live', 'polite');

    const eyebrow = document.createElement('p');
    eyebrow.className = 'lightbox__eyebrow';
    const title = document.createElement('p');
    title.className = 'lightbox__title';
    const desc = document.createElement('p');
    desc.className = 'lightbox__desc';
    const more = document.createElement('button');
    more.type = 'button';
    more.className = 'lightbox__more';
    more.textContent = '展开全文';
    more.hidden = true;
    more.addEventListener('click', () => {
      const expanded = desc.hasAttribute('data-expanded');
      if (expanded) desc.removeAttribute('data-expanded');
      else desc.setAttribute('data-expanded', '');
      more.textContent = expanded ? '展开全文' : '收起';
    });
    const reflection = document.createElement('blockquote');
    reflection.className = 'lightbox__reflection';
    const date = document.createElement('p');
    date.className = 'lightbox__date';
    caption.append(eyebrow, title, desc, more, reflection, date);

    // 右侧舞台：当前照片
    const stage = document.createElement('div');
    stage.className = 'lightbox__stage';

    media = document.createElement('div');
    media.className = 'lightbox__media';
    layers = document.createElement('div');
    layers.className = 'lightbox__layers';
    media.addEventListener('click', () => {
      if (performance.now() >= ignoreClickUntil) close();
    });
    dlg.addEventListener('click', (event) => {
      if (event.target === dlg) {
        const bounds = dlg.getBoundingClientRect();
        if (event.clientX < bounds.left || event.clientX > bounds.right
          || event.clientY < bounds.top || event.clientY > bounds.bottom) close();
      }
    });

    media.append(layers);
    livePlayback = createLivePlayback(media, layers);
    function sidePreview(side: 'previous' | 'next') {
      const preview = document.createElement('img');
      preview.className = `lightbox__side lightbox__side--${side}`;
      preview.alt = '';
      preview.setAttribute('aria-hidden', 'true');
      preview.decoding = 'async';
      return preview;
    }
    previousPreview = sidePreview('previous');
    nextPreview = sidePreview('next');
    const mirror = document.createElement('div');
    mirror.className = 'lightbox__mirror';
    mirror.setAttribute('aria-hidden', 'true');
    mirrorImage = document.createElement('img');
    mirrorImage.alt = '';
    mirror.append(mirrorImage);
    stage.append(previousPreview, nextPreview, mirror, media);

    // 底栏：分页 + 圆形箭头
    const bar = document.createElement('footer');
    bar.className = 'lightbox__bar';
    dotsWrap = document.createElement('div');
    dotsWrap.className = 'lightbox__dots';
    dotsWrap.setAttribute('role', 'group');
    dotsWrap.setAttribute('aria-label', '照片分页');
    // 小圆点难以精确命中，改为按鼠标距离选中最近的圆点显示预览（圆点本身保持原大小）
    dotsWrap.addEventListener('pointermove', (event) => {
      if (event.pointerType === 'touch' || !motionEnabled()) return;
      updatePeekTarget(event.clientX);
    });
    dotsWrap.addEventListener('pointerleave', () => hidePeek());

    // 悬停预览浮层：作为 dialog 直接子元素，绝对定位于圆点上方，不受底栏滚动裁切
    peekEl = document.createElement('div');
    peekEl.className = 'lightbox__peek';
    peekEl.setAttribute('aria-hidden', 'true');
    peekImg = document.createElement('img');
    peekImg.className = 'lightbox__peek-img';
    peekImg.alt = '';
    peekImg.decoding = 'async';
    // 缩略图异步加载会改变浮层高度，加载完成后按最终尺寸重新校准位置
    peekImg.addEventListener('load', () => {
      if (!peekEl.classList.contains('is-visible')) return;
      const active = dotsWrap?.querySelector<HTMLElement>('.is-peeking');
      if (active) positionPeek(active);
    });
    peekLabel = document.createElement('span');
    peekLabel.className = 'lightbox__peek-label';
    peekEl.append(peekImg, peekLabel);

    const arrows = document.createElement('div');
    arrows.className = 'lightbox__arrows';

    const prevBtn = document.createElement('button');
    prevBtn.type = 'button';
    prevBtn.className = 'lightbox__arrow lightbox__arrow--prev';
    prevBtn.setAttribute('aria-label', '上一张（←）');
    prevBtn.innerHTML = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg>';
    prevBtn.addEventListener('click', (event) => { event.stopPropagation(); step(-1); });

    const nextBtn = document.createElement('button');
    nextBtn.type = 'button';
    nextBtn.className = 'lightbox__arrow lightbox__arrow--next';
    nextBtn.setAttribute('aria-label', '下一张（→）');
    nextBtn.innerHTML = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 5l7 7-7 7"/></svg>';
    nextBtn.addEventListener('click', (event) => { event.stopPropagation(); step(1); });

    arrows.append(prevBtn, nextBtn);
    bar.append(dotsWrap, arrows);

    const grid = document.createElement('div');
    grid.className = 'lightbox__grid';
    grid.append(caption, stage);

    dlg.append(closeBtn, grid, bar, peekEl);
    document.body.append(dlg);

    dlg.addEventListener('close', () => {
      // 关闭后焦点回到触发元素（T3.4）
      lastTrigger?.focus({ preventScroll: true });
    });

    dlg.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        close();
        return;
      }
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        step(-1);
        return;
      }
      if (e.key === 'ArrowRight') {
        e.preventDefault();
        step(1);
        return;
      }
      if (e.key === 'Tab') trapFocus(e);
    });

    dlg.addEventListener('cancel', (event) => {
      event.preventDefault();
      close();
    });
    dlg.addEventListener('pointermove', wakeControls);
    dlg.addEventListener('pointerdown', wakeControls);
    dlg.addEventListener('focusin', wakeControls);
    media.addEventListener('touchstart', wakeControls, { passive: true });
    bindGestures();
    buildPager();
    return dlg;
  }

  // ------------------------------------------------------------ 展示与导航

  function wakeControls(): void {
    if (!dialogEl || !window.matchMedia || !window.matchMedia('(hover: hover) and (pointer: fine)').matches) return;
    dialogEl.removeAttribute('data-dim-controls');
    window.clearTimeout(controlsTimer);
    controlsTimer = window.setTimeout(() => dialogEl?.setAttribute('data-dim-controls', ''),
      motionDuration(dialogEl, '--duration-controls'));
  }

  function bindGestures(): void {
    let gesture: { x: number; y: number; time: number } | undefined;
    let drag = '';
    media.addEventListener('touchstart', (event) => {
      const touch = event.touches[0];
      gesture = event.touches.length === 1 ? { x: touch.clientX, y: touch.clientY, time: performance.now() } : undefined;
    }, { passive: true });
    media.addEventListener('touchmove', (event) => {
      if (event.touches.length !== 1) {
        gesture = undefined;
        drag = '';
        layers.style.transform = '';
        return;
      }
      if (!gesture || !motionEnabled()) return;
      const touch = event.touches[0];
      const x = touch.clientX - gesture.x;
      const y = touch.clientY - gesture.y;
      drag = scope.length > 1 && Math.abs(x) > Math.abs(y) * 1.2
        ? `translateX(${x * 0.62}px)`
        : y > Math.abs(x) * 1.2 ? `translateY(${y * 0.72}px)` : '';
      layers.style.transform = drag;
    }, { passive: true });
    function finish(event?: TouchEvent) {
      const start = gesture;
      const transform = drag;
      gesture = undefined;
      drag = '';
      layers.style.transform = '';
      if (start && event && !event.touches.length) {
        const touch = event.changedTouches[0];
        const dx = touch.clientX - start.x;
        const dy = touch.clientY - start.y;
        const elapsed = Math.max(1, performance.now() - start.time);
        if (Math.max(Math.abs(dx), Math.abs(dy)) > 14) ignoreClickUntil = performance.now() + 400;
        if (dy > Math.abs(dx) * 1.25 && (dy > DRAG_DISMISS || (dy > 36 && dy / elapsed > SWIPE_VELOCITY))) {
          close();
          return;
        }
        if (scope.length > 1 && Math.abs(dx) > Math.abs(dy) * 1.3
          && (Math.abs(dx) > SWIPE_THRESHOLD || (Math.abs(dx) > 24 && Math.abs(dx) / elapsed > SWIPE_VELOCITY))) {
          step(dx < 0 ? 1 : -1);
          return;
        }
      }
      if (transform) animateLightbox(layers, [{ transform }, { transform: 'none' }], '--duration-base', '--ease-spring');
    }
    media.addEventListener('touchend', finish, { passive: true });
    media.addEventListener('touchcancel', () => finish(), { passive: true });

    // 触控板一次横扫只翻一张，惯性滚动不会连续跳页。
    let wheelDistance = 0;
    let lastWheel = 0;
    let wheelStepped = false;
    media.parentElement?.addEventListener('wheel', (event) => {
      if (event.ctrlKey || scope.length < 2 || Math.abs(event.deltaX) <= Math.abs(event.deltaY)) return;
      event.preventDefault();
      const now = performance.now();
      if (now - lastWheel > 180) {
        wheelDistance = 0;
        wheelStepped = false;
      }
      lastWheel = now;
      if (wheelStepped) return;
      wheelDistance += event.deltaX * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? media.clientWidth : 1);
      if (Math.abs(wheelDistance) < SWIPE_THRESHOLD) return;
      wheelStepped = true;
      step(Math.sign(wheelDistance));
    }, { passive: false });
  }

  function buildPager(): void {
    dotsWrap.replaceChildren();
    dotsWrap.className = 'lightbox__dots';
    dotsWrap.setAttribute('aria-label', '照片分页');

    scope.forEach((index) => {
      const dot = document.createElement('button');
      dot.type = 'button';
      dot.className = 'lightbox__dot';
      dot.dataset.index = String(index);
      dot.setAttribute('aria-label', `第 ${scope.indexOf(index) + 1} 张：${photos[index].title}`);
      dot.addEventListener('click', () => {
        hidePeek();
        if (index !== activeIndex) showPhoto(index, { direction: Math.sign(index - activeIndex) || 1 });
      });
      // 键盘聚焦时显示预览（鼠标由底栏的距离选中统一处理）
      dot.addEventListener('focus', () => {
        if (!motionEnabled()) return;
        showPeek(dot, index);
      });
      dot.addEventListener('blur', () => hidePeek());
      dotsWrap.append(dot);
    });
  }

  /** 悬停预览：在指定圆点上方浮出对应照片的缩略图 */
  function showPeek(dot: HTMLElement, index: number): void {
    if (!dialogEl) return;
    const photo = photos[index];
    if (!photo) return;
    if (peekImg.dataset.photoId !== photo.id) {
      peekImg.dataset.photoId = photo.id;
      peekImg.src = photo.thumb.webp;
      peekLabel.textContent = photo.title;
    }
    peekEl.classList.add('is-visible');
    dot.classList.add('is-peeking');
    // 让左侧图注淡出，避免浮层与文字互相遮挡
    dialogEl.setAttribute('data-peeking', '');

    positionPeek(dot);
  }

  /** 按圆点「基准位置」（offsetLeft）定位浮层，避开过渡动画中的尺寸抖动 */
  function positionPeek(dot: HTMLElement): void {
    requestAnimationFrame(() => {
      if (!dialogEl || !peekEl.classList.contains('is-visible') || !dot.classList.contains('is-peeking')) return;
      const wrapRect = dotsWrap.getBoundingClientRect();
      const dialogRect = dialogEl.getBoundingClientRect();
      const peekW = peekEl.offsetWidth;
      const peekH = peekEl.offsetHeight;
      const pad = 12;
      // 圆点在 dialog 中的基准中心（叠加底栏与 dots 容器的偏移）
      const dotCenterX = wrapRect.left - dialogRect.left + dot.offsetLeft + dot.offsetWidth / 2;
      const dotCenterY = wrapRect.top - dialogRect.top + wrapRect.height / 2;
      // 水平：圆点中心对齐浮层中心，clamp 在 dialog 内
      let left = dotCenterX - peekW / 2;
      left = Math.max(pad, Math.min(left, dialogRect.width - peekW - pad));
      // 垂直：浮层底边停在圆点上方留 12px，向上贴顶 clamp（不翻到下方被圆角裁切）
      let top = dotCenterY - dot.offsetHeight / 2 - peekH - 12;
      top = Math.max(pad, Math.min(top, dialogRect.height - peekH - pad));
      peekEl.style.left = `${Math.round(left)}px`;
      peekEl.style.top = `${Math.round(top)}px`;
    });
  }

  function hidePeek(): void {
    if (!peekEl) return;
    peekEl.classList.remove('is-visible');
    dialogEl?.removeAttribute('data-peeking');
    if (dotsWrap) dotsWrap.querySelectorAll('.is-peeking').forEach((el) => el.classList.remove('is-peeking'));
  }

  /** 按鼠标水平距离选中最近的圆点显示预览；圆点本身不放大、不位移 */
  function updatePeekTarget(clientX: number): void {
    if (!dotsWrap) return;
    const dots = Array.from(dotsWrap.children) as HTMLElement[];
    if (!dots.length) return;
    const wrapRect = dotsWrap.getBoundingClientRect();
    // 换算到 dots 容器内容坐标（含横向滚动偏移），与 offsetLeft 基准一致
    const mouseX = clientX - wrapRect.left + dotsWrap.scrollLeft;
    const base = dots[0].offsetWidth || 8;
    let nearest: HTMLElement | null = null;
    let nearestDist = Infinity;
    for (const dot of dots) {
      const dist = Math.abs(mouseX - (dot.offsetLeft + base / 2));
      if (dist < nearestDist) { nearestDist = dist; nearest = dot; }
    }
    // 只在足够靠近时浮出预览，且切换目标才更新，避免每帧重定位抖动
    if (nearest && nearestDist < 26) {
      if (!nearest.classList.contains('is-peeking')) {
        hidePeek();
        showPeek(nearest, Number(nearest.dataset.index));
      }
    } else {
      hidePeek();
    }
  }

  function syncPager(): void {
    const items = Array.from(dotsWrap.children) as HTMLElement[];
    const position = Math.max(0, scope.indexOf(activeIndex));
    items.forEach((item, index) => {
      if (index === position) item.setAttribute('aria-current', 'true');
      else item.removeAttribute('aria-current');
    });
    const active = items[position];
    if (!active || dotsWrap.scrollWidth <= dotsWrap.clientWidth) return;
    const left = active.offsetLeft + (active.offsetWidth - dotsWrap.clientWidth) / 2;
    dotsWrap.scrollTo({ left, behavior: 'instant' });
  }

  /**
   * 按「舞台可用区 + 图片比例」算出照片显示尺寸（contain），写入 media。
   * 媒体框恒等于照片可见矩形，圆角因此精确落在照片边缘，且不与相邻照片重叠。
   */
  function fitMedia(width: number, height: number): void {
    if (!width || !height || !dialogEl) return;
    const stage = dialogEl.querySelector<HTMLElement>('.lightbox__stage');
    if (!stage) return;
    const style = getComputedStyle(stage);
    const availW = stage.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    const availH = stage.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
    if (!availW || !availH) return;
    const scale = Math.min(availW / width, availH / height, 1);
    media.style.width = `${Math.round(width * scale)}px`;
    media.style.height = `${Math.round(height * scale)}px`;
    stage.style.setProperty('--spotlight-photo-width', media.style.width);
    stage.style.setProperty('--spotlight-photo-height', media.style.height);
  }

  function showPhoto(index: number, opts: { updateHash?: boolean; direction?: number } = {}): void {
    // index 为全局下标；在作用域内取真实位置，越界时回退到作用域首张
    const pos = scope.indexOf(index);
    activeIndex = pos >= 0 ? index : scope[0];
    const photo = photos[activeIndex];

    if (!dialogEl) return;
    opening?.cancel();
    change?.cancel();
    retreat?.cancel();
    const direction = opts.direction ?? 0;
    if (direction && motionEnabled()) {
      switchPhoto(direction);
    }

    // 旧照片已按原框尺寸交给退出动画。新框使用全新的图片节点，
    // 避免浏览器在新资源解码前继续把复用节点里的旧照片画进新框。
    const picture = document.createElement('picture');
    const source = document.createElement('source');
    source.type = 'image/avif';
    source.srcset = tierSrcset(photo.tiers, 'avif');
    source.sizes = SIZES_EXPR;
    const img = document.createElement('img');
    img.className = 'lightbox__img';
    img.decoding = 'async';
    img.alt = photo.alt || photo.title;
    img.width = photo.width;
    img.height = photo.height;
    img.sizes = SIZES_EXPR;
    img.srcset = tierSrcset(photo.tiers, 'webp');
    img.src = photo.thumb.webp;
    picture.append(source, img);

    const high = document.createElement('img');
    high.className = 'lightbox__high';
    high.alt = '';
    high.setAttribute('aria-hidden', 'true');
    highImage = high;
    livePlayback.setSource(photo.liveVideo);
    layers.replaceChildren(picture, high);

    const mirror = document.createElement('img');
    mirror.alt = '';
    mirror.decoding = 'async';
    mirror.src = photo.thumb.webp;
    mirrorImage.replaceWith(mirror);
    mirrorImage = mirror;
    const token = ++sequence;
    // 模态框布局完成后按舞台真实宽度显式选档：
    // 低清层回填 sizes 让浏览器重选；高清层直接按「显示宽度 × DPR」取最小够用档，
    // 避免 srcset 在布局未就绪时误选满分辨率档、白下几 MB。
    requestAnimationFrame(() => {
      const w = media.clientWidth;
      if (!w || token !== sequence) return;
      img.sizes = `${w}px`;
      const need = Math.round(w * (window.devicePixelRatio || 1));
      const tier = pickTier(photo.tiers, need);
      source.sizes = img.sizes;
      high.src = photo.tiers[tier].webp;
      void high.decode().then(() => {
        if (token !== sequence) return;
        high.classList.add('lightbox__high--ready');
        preloadAdjacent(activeIndex);
      }).catch(() => {});
    });

    const update = (selector: string, value: string, hideEmpty = false) => {
      const element = dialogEl?.querySelector<HTMLElement>(selector);
      if (element) {
        element.textContent = value;
        if (hideEmpty) element.hidden = !value;
      }
    };
    const scopePos = Math.max(0, scope.indexOf(activeIndex));
    const counter = scope.length > 1
      ? ` · ${String(scopePos + 1).padStart(2, '0')} / ${String(scope.length).padStart(2, '0')}`
      : '';
    const metaText = [photo.location, ...(photo.tags ?? []), photo.takenAt].filter(Boolean).join(' · ');
    update('.lightbox__eyebrow', `精选${counter}${metaText ? ` · ${metaText}` : ''}`);
    update('.lightbox__title', photo.title);
    update('.lightbox__desc', photo.description || '', true);
    update('.lightbox__reflection', photo.reflection || '', true);
    update('.lightbox__date', metaText);

    // 描述折叠：内容超长才给“展开全文”
    const descEl = dialogEl.querySelector<HTMLElement>('.lightbox__desc');
    const moreEl = dialogEl.querySelector<HTMLButtonElement>('.lightbox__more');
    if (descEl && moreEl) {
      descEl.removeAttribute('data-expanded');
      moreEl.textContent = '展开全文';
      const clampLines = window.matchMedia?.('(max-width: 899px)').matches ? 2 : 6;
      moreEl.hidden = !photo.description || photo.description.length <= clampLines * 30;
    }

    if (dialogEl.open) fitMedia(photo.width, photo.height);
    updateSidePreviews();
    syncPager();
    if (dialogEl.open) updateFocusables();
    dialogEl.setAttribute('aria-label', `照片查看器：${photo.title}`);

    if (opts.updateHash !== false) {
      const newHash = `#${photo.id}`;
      if (location.hash !== newHash) history.pushState(null, '', newHash);
    }
  }

  function updateSidePreviews(): void {
    const n = scope.length;
    if (n < 2) {
      previousPreview.removeAttribute('src');
      nextPreview.removeAttribute('src');
      return;
    }
    const position = scope.indexOf(activeIndex);
    previousPreview.src = photos[scope[(position - 1 + n) % n]].thumb.webp;
    nextPreview.src = photos[scope[(position + 1) % n]].thumb.webp;
  }

  /** 两张照片沿同一方向移动，入场时由虚变实，离场时逐渐虚化。 */
  function switchPhoto(direction: number): void {
    const stage = media.parentElement;
    if (!stage) return;
    const offset = Math.round(media.clientWidth / 2 + nextPreview.offsetWidth / 2 + 6) * Math.sign(direction);
    infoMotion?.cancel();
    sideChanges.forEach((animation) => animation.cancel());
    sideChanges = [previousPreview, nextPreview].flatMap((preview) => {
      const animation = animateLightbox(preview, [
        { opacity: 0 },
        { opacity: 0, offset: 0.45 },
        { opacity: getComputedStyle(preview).opacity },
      ], '--duration-slow', '--ease-out');
      return animation ? [animation] : [];
    });

    const existing = highImage.classList.contains('lightbox__high--ready') ? highImage : layers.querySelector('img');
    if (existing?.complete && existing.naturalWidth) {
      const outgoing = document.createElement('img');
      outgoing.alt = '';
      outgoing.setAttribute('aria-hidden', 'true');
      outgoing.className = 'lightbox__outgoing';
      outgoing.src = existing.currentSrc || existing.src;
      outgoing.style.width = `${media.clientWidth}px`;
      outgoing.style.height = `${media.clientHeight}px`;
      stage.append(outgoing);
      retreat = animateLightbox(outgoing, [
        { transform: 'none', opacity: 1, filter: 'blur(0px)' },
        { transform: `translateX(${-offset * 0.35}px)`, opacity: 1, filter: 'blur(1px)', offset: 0.35 },
        { transform: `translateX(${-offset}px)`, opacity: 0, filter: 'blur(6px)' },
      ], '--duration-slow', '--ease-in-out');
      if (retreat) void retreat.finished.catch(() => {}).finally(() => outgoing.remove());
      else outgoing.remove();
    }

    change = animateLightbox(media, [
      { transform: `translateX(${offset}px)`, opacity: 0.6, filter: 'blur(6px)', clipPath: 'inset(0 34%)' },
      { transform: 'none', opacity: 1, filter: 'blur(0px)', clipPath: 'inset(0 0%)' },
    ], '--duration-slow', '--ease-in-out');

    const info = dialogEl?.querySelector('.lightbox__info');
    if (info) {
      infoMotion = animateLightbox(info, [{ opacity: 0.4 }, { opacity: 1 }], '--dur-ui', '--ease-out');
    }
  }

  /** 作用域内按位置翻页（不跨组） */
  function step(delta: number): void {
    if (closing || scope.length <= 1) return;
    const pos = Math.max(0, scope.indexOf(activeIndex));
    const next = (pos + delta + scope.length) % scope.length;
    showPhoto(scope[next], { direction: delta });
  }

  function preloadAdjacent(index: number): void {
    const n = scope.length;
    const pos = Math.max(0, scope.indexOf(index));
    // 预加载按当前舞台所需的档位取，不直接拉满分辨率档（可能几 MB）
    const w = media.clientWidth || 900;
    const need = Math.round(w * (window.devicePixelRatio || 1));
    const at = (p: number) => {
      const photo = photos[scope[(p + n) % n]];
      return photo.tiers[pickTier(photo.tiers, need)]?.webp;
    };
    const urls = new Set([at(pos + 1), at(pos - 1)].filter(Boolean) as string[]);
    urls.delete(at(pos) ?? '');
    for (const url of neighbors.keys()) if (!urls.has(url)) neighbors.delete(url);
    for (const url of urls) {
      if (neighbors.has(url)) continue;
      const image = new Image();
      image.fetchPriority = 'low';
      image.src = url;
      neighbors.set(url, image);
    }
  }

  function open(index: number, trigger: HTMLElement | null): void {
    const photo = photos[index];
    // 每次打开都按触发卡片重建分组作用域（深链无 trigger 时按照片反查）
    scope = buildScope(index, trigger);
    lastTrigger = cardByPhotoId.get(photo.id) ?? trigger ?? null;
    lastVisualTrigger = trigger;
    if (!dialogEl) dialogEl = buildDialog();
    // 单张分组：隐藏翻页与底栏，走居中单图布局
    if (scope.length === 1) dialogEl.setAttribute('data-single', '');
    else dialogEl.removeAttribute('data-single');
    buildPager(); // 作用域可能已变，重建圆点
    priorOverflow = document.documentElement.style.overflow;
    document.documentElement.style.overflow = 'hidden';
    showPhoto(index, { updateHash: trigger !== null });
    dialogEl.showModal();
    // showModal 后舞台才有真实布局尺寸，按实际可用区精确贴合一次
    fitMedia(photo.width, photo.height);
    syncPager();
    updateFocusables();
    dialogEl.querySelector<HTMLButtonElement>('.lightbox__close')?.focus({ preventScroll: true });
    const panel = animatePanel(dialogEl, 'in');
    if (panel) opening = panel;
    const fly = flyPhoto(dialogEl, media, trigger?.querySelector('img'), photo.width, photo.height);
    if (fly && opening) opening = fly;
    else if (fly) opening = fly;
    wakeControls();
  }

  function close(clearHash = true): void {
    if (!dialogEl?.open || closing) return;
    const dialog = dialogEl;
    livePlayback.stop();
    const finish = () => {
      closing = false;
      sequence++;
      document.documentElement.style.overflow = priorOverflow || '';
      if (window.clearTimeout) window.clearTimeout(controlsTimer);
      hidePeek();
      if (motionEnabled()) dialog.removeAttribute('data-closing');
      dialog.close();
      if (clearHash) history.pushState(null, '', location.pathname + location.search);
    };
    if (!motionEnabled()) {
      finish();
      return;
    }
    closing = true;
    const closeKey = ++closeState;
    opening?.cancel();
    change?.cancel();
    infoMotion?.cancel();
    dialog.setAttribute('data-closing', '');
    const photo = photos[activeIndex];
    const trigger = lastVisualTrigger?.dataset.photoId === photo.id
      ? lastVisualTrigger : lastTrigger?.dataset.photoId === photo.id
        ? lastTrigger : cards.find((card) => card.dataset.photoId === photo.id);
    retreat?.cancel();
    const panel = animatePanel(dialog, 'out');
    closingMotion = flyPhoto(dialog, media, trigger?.querySelector('img'), photo.width, photo.height, true)
      ?? panel
      ?? animateLightbox(media, [{ opacity: 1 }, { opacity: 0 }], '--dur-ui', '--ease-in');
    if (closingMotion) void closingMotion.finished.catch(() => {}).then(() => {
      if (closeKey === closeState) finish();
    });
    else finish();
  }

  // ------------------------------------------------------------ 焦点管理

  function updateFocusables(): void {
    if (!dialogEl) return;
    focusables = Array.from(dialogEl.querySelectorAll<HTMLElement>('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'))
      .filter((el) => !el.hasAttribute('disabled') && el.offsetParent !== null);
  }

  function trapFocus(e: KeyboardEvent): void {
    if (focusables.length === 0) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  }

  // ------------------------------------------------------------ 事件绑定

  for (const card of cards) {
    const index = byId.get(card.dataset.photoId ?? '');
    if (index !== undefined) card.addEventListener('click', () => open(index, card));
  }

  // 直接访问深链或使用浏览器历史导航时，沿用现有记录。
  function syncFromHash(): void {
    const index = byId.get(location.hash.slice(1));
    if (closing && index !== undefined && dialogEl?.open) {
      closeState++;
      closingMotion?.cancel();
      closing = false;
      dialogEl.removeAttribute('data-closing');
    }
    if (index === undefined) {
      close(false);
    } else if (!dialogEl?.open) {
      open(index, null);
    } else if (index !== activeIndex) {
      // 深链切到另一分组的照片时，重新打开以切换作用域
      if (!scope.includes(index)) open(index, null);
      else showPhoto(index, { updateHash: false });
    }
  }

  window.addEventListener('hashchange', syncFromHash);
  window.addEventListener('popstate', syncFromHash);
  // 舞台可用区随窗口变化：灯箱开着时按当前照片比例重新贴合
  window.addEventListener('resize', () => {
    if (dialogEl?.open && photos[activeIndex]) {
      fitMedia(photos[activeIndex].width, photos[activeIndex].height);
    }
  });

  // 灯箱开着时按 Tab：若焦点逃逸到背景，拉回对话框（兜底）
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Tab' || !dialogEl?.open) return;
    if (!dialogEl.contains(document.activeElement)) {
      e.preventDefault();
      focusables[0]?.focus();
    }
  });

  // 初始深链
  if (location.hash) {
    syncFromHash();
  }
}
