'use strict';

(() => {
  const showcase = document.querySelector('.showcase');
  const video = showcase.querySelector('video');
  const desktop = { src: video.getAttribute('src'), poster: video.getAttribute('poster') };
  const compact = { src: video.dataset.compactSrc, poster: video.dataset.compactPoster };
  const scenes = [...showcase.querySelectorAll('[data-scene]')].map((button) => ({
    button,
    name: button.dataset.scene,
    desktop: { start: Number(button.dataset.start), preview: Number(button.dataset.preview) },
    compact: {
      start: Number(button.dataset.compactStart),
      preview: Number(button.dataset.compactPreview),
    },
  }));
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const compactViewport = matchMedia('(max-width: 640px)');

  let onScreen = false;
  let activeScene = scenes[0];
  let selectedScene = null;
  let hold = false;

  function timing(scene) {
    return compactViewport.matches ? scene.compact : scene.desktop;
  }

  function highlight(scene) {
    activeScene.button.setAttribute('aria-pressed', 'false');
    scene.button.setAttribute('aria-pressed', 'true');
    showcase.dataset.activeScene = scene.name;
    activeScene = scene;
  }

  function syncPlayback() {
    if (!onScreen || document.hidden || reducedMotion.matches || hold) {
      video.pause();
    } else if (video.paused && !video.ended) {
      void video.play().catch(() => {});
    }
  }

  function chooseScene(scene) {
    selectedScene = scene;
    hold = reducedMotion.matches;
    highlight(scene);
    video.removeAttribute('poster');
    const { start, preview } = timing(scene);
    video.currentTime = hold ? preview : start;
    syncPlayback();
  }

  function updateMedia() {
    const media = compactViewport.matches ? compact : desktop;
    showcase.toggleAttribute('data-compact', compactViewport.matches);
    if (video.getAttribute('src') === media.src) return;

    if (!selectedScene) video.poster = media.poster;
    video.src = media.src;
    video.load();
    const { start, preview } = timing(activeScene);
    video.currentTime = hold ? preview : start;
    syncPlayback();
  }

  video.addEventListener('timeupdate', () => {
    if (video.seeking) return;
    if (!selectedScene) {
      const scene = scenes.findLast((item) => timing(item).start <= video.currentTime);
      if (scene && scene !== activeScene) highlight(scene);
      return;
    }
    const next = scenes[scenes.indexOf(selectedScene) + 1];
    if (!hold && next && video.currentTime >= timing(next).start - 0.24) {
      hold = true;
      video.pause();
      video.currentTime = timing(selectedScene).preview;
    }
  });
  video.addEventListener('seeked', syncPlayback);

  for (const scene of scenes) {
    scene.button.addEventListener('click', () => chooseScene(scene));
  }

  for (const link of document.querySelectorAll('[data-showcase-jump]')) {
    const scene = scenes.find(({ name }) => name === link.dataset.showcaseJump);
    link.addEventListener('click', () => chooseScene(scene));
  }

  const visibleThreshold = 0.65;
  const visibility = new IntersectionObserver(
    ([entry]) => {
      onScreen = entry.intersectionRatio >= visibleThreshold;
      showcase.toggleAttribute('data-visible', onScreen);
      syncPlayback();
    },
    { threshold: visibleThreshold },
  );
  visibility.observe(video);
  document.addEventListener('visibilitychange', syncPlayback);
  reducedMotion.addEventListener('change', syncPlayback);
  compactViewport.addEventListener('change', updateMedia);
  updateMedia();
})();
