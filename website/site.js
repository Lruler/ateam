'use strict';

(() => {
  const menu = document.querySelector('#menu');
  const nav = document.querySelector('#nav');
  function open(state) {
    nav.classList.toggle('open', state);
    menu.setAttribute('aria-expanded', String(state));
  }
  menu.onclick = () => open(!nav.classList.contains('open'));
  document.addEventListener('click', (e) => {
    if (!menu.contains(e.target)) open(false);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !nav.classList.contains('open')) return;
    open(false);
    menu.focus();
  });
  const stars = document.querySelector('.stars');
  const fragment = document.createDocumentFragment();
  for (let i = 1; i <= 138; i++) {
    const star = document.createElement('i');
    const big = i % 10 === 0;
    if (big) star.className = 'big';
    star.style.left = ((i * 38.1966) % 100) + '%';
    star.style.top = ((i * i * 1.619) % 83) + '%';
    star.style.setProperty('--n', (big ? 8 + (i % 11) : 1 + (i % 3) * 0.6) + 'px');
    star.style.setProperty('--d', -((i * 0.717) % 9) + 's');
    fragment.append(star);
  }
  stars.append(fragment);
})();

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
