"use strict";

async function readConfig(path) {
  const response = await fetch(path);
  return response.ok ? response.json() : null;
}

async function linkDownload() {
  const release = await readConfig("./release.json");
  if (release?.repository !== "Lruler/ateam" ||
      !/^\d+\.\d+\.\d+(?:[-+][\w.-]+)*$/.test(release.version)) return;

  const tag = "v" + release.version;
  const url = "https://github.com/Lruler/ateam/releases/download/" + tag + "/Ateam-" + release.version + "-arm64.dmg";
  if (release.mac?.url === url) document.querySelector("[data-download]").href = url;
}

function animateSections() {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches || !("IntersectionObserver" in window)) return;

  const observer = new IntersectionObserver((entries) => {
    for (const { target, isIntersecting } of entries) {
      if (!isIntersecting) continue;
      target.classList.add("is-visible");
      observer.unobserve(target);
    }
  }, { threshold: .25 });

  for (const item of document.querySelectorAll("[data-reveal]")) observer.observe(item);
}

animateSections();
void linkDownload().catch(() => {});
