'use strict';

async function readConfig(path) {
  const response = await fetch(path);
  return response.ok ? response.json() : null;
}

async function linkDownload() {
  const release = await readConfig('./release.json');
  if (
    release?.repository !== 'Lruler/ateam' ||
    !/^\d+\.\d+\.\d+(?:[-+][\w.-]+)*$/.test(release.version)
  )
    return;

  const tag = 'v' + release.version;
  const url =
    'https://github.com/Lruler/ateam/releases/download/' +
    tag +
    '/Ateam-' +
    release.version +
    '-arm64.dmg';
  if (release.mac?.url !== url) return;
  document.querySelector('[data-download]').href = url;
  document.querySelector('[data-download-version]').textContent =
    'Ateam v' + release.version + ' · Apple Silicon Mac';
}

function animateSections() {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches || !('IntersectionObserver' in window))
    return;

  const observer = new IntersectionObserver(
    (entries) => {
      for (const { target, isIntersecting } of entries) {
        if (!isIntersecting) continue;
        target.classList.add('is-visible');
        observer.unobserve(target);
      }
    },
    { threshold: 0.25 },
  );

  for (const item of document.querySelectorAll('[data-reveal]')) observer.observe(item);
}

animateSections();
void linkDownload().catch(() => {});

(() => {
  const motion = window.matchMedia(
    '(hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference) and (forced-colors: none)',
  );
  let layer;
  let lastPoint;
  let gilded = false;

  function clearTrail() {
    layer?.remove();
    layer = null;
    lastPoint = null;
  }

  function leaveSpark(event) {
    if (event.pointerType !== 'mouse' || event.buttons) return;
    const { clientX: x, clientY: y, timeStamp: time } = event;
    if (
      event.target.closest?.(
        'input, textarea, select, [contenteditable]:not([contenteditable="false"])',
      )
    ) {
      lastPoint = null;
      return;
    }
    if (!lastPoint) {
      lastPoint = { x, y, time };
      return;
    }
    if (time - lastPoint.time < 75 || Math.hypot(x - lastPoint.x, y - lastPoint.y) < 25) return;
    lastPoint = { x, y, time };

    if (!layer) {
      layer = document.createElement('div');
      layer.className = 'stardust-trail';
      layer.setAttribute('aria-hidden', 'true');
      document.body.append(layer);
    }
    if (layer.childElementCount >= 8) layer.firstElementChild.remove();
    const spark = document.createElement('i');
    spark.className = gilded ? 'stardust-spark is-gold' : 'stardust-spark';
    gilded = !gilded;
    spark.style.left = x + 6 + 'px';
    spark.style.top = y + 8 + 'px';
    spark.addEventListener('animationend', () => spark.remove(), { once: true });
    layer.append(spark);
  }

  function sync() {
    document.removeEventListener('pointermove', leaveSpark);
    document.removeEventListener('pointerdown', clearTrail);
    clearTrail();
    if (!motion.matches || document.hidden) return;
    document.addEventListener('pointermove', leaveSpark, { passive: true });
    document.addEventListener('pointerdown', clearTrail, { passive: true });
  }

  motion.addEventListener('change', sync);
  document.addEventListener('visibilitychange', sync);
  window.addEventListener('pagehide', clearTrail);
  sync();
})();
