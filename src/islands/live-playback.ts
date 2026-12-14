/** 实况视频按需下载。结束、切换照片或关闭灯箱时恢复静态照片。 */
export function createLivePlayback(media: HTMLElement, layers: HTMLElement) {
  const control = document.createElement('button');
  control.type = 'button';
  control.className = 'lightbox__live-button';
  control.textContent = '播放实况';
  control.hidden = true;
  const status = document.createElement('span');
  status.className = 'visually-hidden';
  status.setAttribute('role', 'status');
  media.append(control, status);

  let source: string | undefined;
  let video: HTMLVideoElement | undefined;

  function stop(): void {
    const previous = video;
    video = undefined;
    if (previous) {
      previous.pause();
      previous.remove();
      previous.removeAttribute('src');
      previous.load();
    }
    control.textContent = '播放实况';
  }

  control.addEventListener('click', (event) => {
    event.stopPropagation();
    status.textContent = '';
    if (video) return stop();
    if (!source) return;

    const player = document.createElement('video');
    player.className = 'lightbox__live-video';
    player.playsInline = true;
    player.muted = true;
    player.addEventListener('loadedmetadata', () => {
      // A landscape crop of a portrait Live Photo should keep the still's frame.
      if ((player.videoWidth > player.videoHeight) !== (media.clientWidth > media.clientHeight)) {
        player.style.objectFit = 'cover';
      }
    });
    player.src = source;
    player.setAttribute('aria-hidden', 'true');
    player.addEventListener('playing', () => player.classList.add('is-playing'));
    player.addEventListener('ended', () => { if (video === player) stop(); });
    const fail = () => {
      if (video !== player) return;
      stop();
      status.textContent = '实况视频无法播放。';
    };
    player.addEventListener('error', fail);
    video = player;
    control.textContent = '停止实况';
    layers.append(player);
    void player.play().catch(fail);
  });

  return {
    stop,
    setSource(url?: string): void {
      stop();
      source = url;
      control.hidden = !url;
      status.textContent = '';
    },
  };
}
