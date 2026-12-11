"use strict";

(() => {
  const clip = document.querySelector("[data-lead-clip]");
  const tabs = Array.from(document.querySelectorAll("[data-workflow]"));
  const companion = document.querySelector("[data-record-companion]");
  const descriptor = document.querySelector("[data-workflow-description]");
  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  const previews = Array.from(clip.querySelectorAll("[data-animation]")).map((node) => {
    const attribute = node.tagName === "SOURCE" ? "srcset" : "src";
    return { node, attribute, poster: node.getAttribute(attribute) };
  });
  let visible = false;
  let current = tabs[0];
  let played = false;
  let replyTimer;

  function showAnimation() {
    if (motion.matches || played || !visible || current.dataset.workflow !== "lead") return;
    played = true;
    for (const { node, attribute } of previews) node.setAttribute(attribute, node.dataset.animation);
    replyTimer = setTimeout(() => {
      if (current.dataset.workflow === "lead" && visible) companion.dataset.reply = "new";
    }, 4900);
  }

  function select(tab, focus = false) {
    current = tab;
    for (const item of tabs) {
      const active = item === tab;
      document.getElementById(item.getAttribute("aria-controls")).hidden = !active;
      item.setAttribute("aria-selected", String(active));
      item.tabIndex = active ? 0 : -1;
    }
    descriptor.textContent = tab.dataset.workflow === "lead" ? "原生界面演示" : "桌面端实录";
    if (tab.dataset.workflow !== "lead") companion.removeAttribute("data-reply");
    if (focus) tab.focus({ preventScroll: true });
    showAnimation();
  }

  for (const tab of tabs) {
    tab.addEventListener("click", () => select(tab));
    tab.addEventListener("keydown", (event) => {
      const index = tabs.indexOf(tab);
      const destination = {
        ArrowLeft: tabs.at(index - 1),
        ArrowRight: tabs[(index + 1) % tabs.length],
        Home: tabs[0],
        End: tabs.at(-1),
      }[event.key];
      if (!destination) return;
      event.preventDefault();
      select(destination, true);
    });
  }
  companion.addEventListener("click", () => select(tabs[1], true));

  if ("IntersectionObserver" in window) {
    new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      showAnimation();
    }, { threshold: .2 }).observe(document.querySelector(".project-record"));
  } else {
    visible = true;
    showAnimation();
  }
  motion.addEventListener("change", () => {
    if (motion.matches) {
      clearTimeout(replyTimer);
      played = false;
      companion.removeAttribute("data-reply");
      for (const { node, attribute, poster } of previews) node.setAttribute(attribute, poster);
    } else {
      showAnimation();
    }
  });
})();

(() => {
  const hero = document.querySelector(".home-hero");
  const companion = hero.querySelector("[data-record-companion]");
  const motion = matchMedia("(hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference)");
  let nextFrame = 0;
  let pointer;

  function resetLook() {
    cancelAnimationFrame(nextFrame);
    nextFrame = 0;
    companion.style.removeProperty("--look-x");
    companion.style.removeProperty("--look-y");
    companion.style.removeProperty("--look-angle");
  }

  function lookAtPointer() {
    nextFrame = 0;
    const bounds = companion.getBoundingClientRect();
    const dx = pointer.x - (bounds.left + bounds.width / 2);
    const dy = pointer.y - (bounds.top + bounds.height / 2);
    if (Math.hypot(dx, dy) > 132) return resetLook();
    companion.style.setProperty("--look-x", (dx * .047).toFixed(1) + "px");
    companion.style.setProperty("--look-y", (dy * .035).toFixed(1) + "px");
    companion.style.setProperty("--look-angle", (-4 + dx * .045).toFixed(1) + "deg");
  }

  hero.addEventListener("pointermove", (event) => {
    if (!motion.matches || event.pointerType !== "mouse") return;
    pointer = { x: event.clientX, y: event.clientY };
    if (!nextFrame) nextFrame = requestAnimationFrame(lookAtPointer);
  }, { passive: true });
  hero.addEventListener("pointerleave", resetLook);
  motion.addEventListener("change", resetLook);
})();

(() => {
  const enabled = matchMedia("(hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference) and (forced-colors: none)");
  let layer;
  let previous;
  let count = 0;

  function clearTrail() {
    layer?.remove();
    layer = undefined;
    previous = undefined;
  }

  function leaveMeteor(event) {
    if (event.pointerType !== "mouse" || event.buttons) return;
    const point = { x: event.clientX, y: event.clientY, time: performance.now() };
    if (!previous) { previous = point; return; }
    const dx = point.x - previous.x;
    const dy = point.y - previous.y;
    const distance = Math.hypot(dx, dy);
    if (point.time - previous.time < 62 || distance < 29) return;
    previous = point;

    if (!layer) {
      layer = document.createElement("div");
      layer.className = "meteor-layer";
      layer.setAttribute("aria-hidden", "true");
      document.body.append(layer);
    }
    if (layer.childElementCount >= 8) layer.firstElementChild.remove();
    const meteor = document.createElement("i");
    meteor.className = count++ % 3 === 0 ? "meteor is-gold" : "meteor";
    meteor.style.left = point.x + "px";
    meteor.style.top = point.y + "px";
    meteor.style.setProperty("--meteor-angle", Math.atan2(dy, dx) + "rad");
    meteor.style.setProperty("--meteor-width", Math.min(86, 17 + distance * .56) + "px");
    meteor.addEventListener("animationend", () => meteor.remove(), { once: true });
    layer.append(meteor);
  }

  function syncTrail() {
    document.removeEventListener("pointermove", leaveMeteor);
    document.removeEventListener("pointerdown", clearTrail);
    clearTrail();
    if (!enabled.matches || document.hidden) return;
    document.addEventListener("pointermove", leaveMeteor, { passive: true });
    document.addEventListener("pointerdown", clearTrail, { passive: true });
  }

  enabled.addEventListener("change", syncTrail);
  document.addEventListener("visibilitychange", syncTrail);
  window.addEventListener("pagehide", clearTrail);
  syncTrail();
})();
