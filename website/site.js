"use strict";

async function readConfig(path) {
  const response = await fetch(path);
  if (!response.ok) return null;
  return response.json();
}

function initializeDemo() {
  const demo = document.querySelector("[data-demo]");
  const thread = demo.querySelector("#sample-thread");
  const delivery = demo.querySelector("#sample-delivery");

  demo.querySelector("[data-open-thread]").addEventListener("click", () => {
    thread.open = true;
  });
  demo.querySelector("[data-open-delivery]").addEventListener("click", () => {
    delivery.open = true;
  });

  const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
  if (motion.matches || !("IntersectionObserver" in window)) return;

  const [proposal, result, implementation, verification] = demo.querySelectorAll("[data-arrival]");
  const statusElements = [implementation, verification].map((card) => card.querySelector(".task-status"));
  const reveal = (item) => item.setAttribute("data-visible", "");
  const updateStatuses = (status, done) => {
    for (const element of statusElements) {
      element.lastChild.textContent = " " + status;
      element.classList.toggle("complete", done);
    }
  };
  let timers = [];
  const observer = new IntersectionObserver(([entry]) => {
    if (!entry.isIntersecting) return;
    observer.disconnect();
    updateStatuses("待接手", false);
    const steps = [
      [260, () => reveal(proposal)],
      [1060, () => {
        reveal(implementation);
        reveal(verification);
      }],
      [1700, () => updateStatuses("进行中", false)],
      [2520, () => {
        reveal(result);
        updateStatuses("已完成", true);
      }],
    ];
    timers = steps.map(([delay, action]) => window.setTimeout(action, delay));
  }, { threshold: .12 });

  demo.setAttribute("data-sequence", "");
  observer.observe(demo);
  motion.addEventListener("change", (event) => {
    if (!event.matches) return;
    observer.disconnect();
    timers.forEach((timer) => window.clearTimeout(timer));
    updateStatuses("已完成", true);
    demo.removeAttribute("data-sequence");
  });
}

function normalizedPortraits(entries) {
  if (!Array.isArray(entries)) return [];
  const ids = new Set();
  return entries.filter((entry) => {
    if (!entry || typeof entry.id !== "string" || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(entry.id) ||
        typeof entry.name !== "string" || !entry.name.trim() || ids.has(entry.id)) return false;
    ids.add(entry.id);
    return true;
  }).map(({ id, name, runtimes, credit }) => ({
    id,
    name,
    runtimes: Array.isArray(runtimes) ? runtimes.filter((runtime) => typeof runtime === "string" && runtime) : [],
    credit,
  }));
}

function showPortraitCredits(portraits) {
  const details = document.querySelector(".portrait-credits");
  const list = details.querySelector("ul");
  const appendLink = (row, label, href) => {
    if (!label) return;
    row.append(" · ");
    if (typeof href !== "string" || !/^https:\/\//i.test(href)) {
      row.append(label);
      return;
    }
    const link = document.createElement("a");
    link.href = href;
    link.textContent = label;
    row.append(link);
  };
  for (const { name, credit } of portraits) {
    if (!credit || typeof credit.artist !== "string") continue;
    const row = document.createElement("li");
    row.textContent = name + " · " + credit.artist;
    appendLink(row, credit.license, credit.licenseUrl);
    if (credit.source) appendLink(row, "原作", credit.source);
    if (credit.modifications) row.append(" · " + credit.modifications);
    list.append(row);
  }
  details.hidden = list.childElementCount === 0;
}

function portraitCard(portrait) {
  const card = document.createElement("figure");
  card.className = "catalog-card";
  const image = new Image(240, 300);
  image.alt = "";
  image.loading = "lazy";
  image.decoding = "async";
  image.src = "./assets/portraits/" + portrait.id + ".webp";
  const caption = document.createElement("figcaption");
  caption.textContent = portrait.name;
  if (portrait.runtimes.length) {
    const runtimes = document.createElement("small");
    const differentNames = portrait.runtimes.filter((name) => name !== portrait.name);
    runtimes.textContent = differentNames.length ? differentNames.join(" · ") : "CLI 默认";
    caption.append(runtimes);
  }
  card.append(image, caption);
  return card;
}

async function initializeCatalog() {
  const portraits = normalizedPortraits(await readConfig("./assets/portraits/catalog.json"));
  if (!portraits.length) return;
  const available = new Map(portraits.map((portrait) => [portrait.id, portrait]));
  const slots = [...document.querySelectorAll("[data-hero-portrait]")];
  const featured = new Set(slots.map((slot) => slot.dataset.heroPortrait));
  const backups = portraits.filter((portrait) => !featured.has(portrait.id));
  for (const figure of slots) {
    const preferred = figure.dataset.heroPortrait;
    const portrait = available.get(preferred) ?? backups.shift();
    if (!portrait) {
      figure.hidden = true;
      continue;
    }
    const id = portrait.id;
    const image = new Image(640, 820);
    image.alt = id === preferred ? figure.dataset.alt : portrait.name + " 的 Q 版立绘";
    image.fetchPriority = id === "gpt" ? "high" : "auto";
    figure.querySelector("figcaption").textContent = portrait.name;
    image.addEventListener("load", () => figure.querySelector(".portrait-placeholder").replaceWith(image), {
      once: true,
    });
    image.src = "./assets/portraits/" + id + ".webp";
  }
  for (const placeholder of document.querySelectorAll("[data-demo-portrait]")) {
    const id = placeholder.dataset.demoPortrait;
    if (!available.has(id)) continue;
    const image = new Image(32, 32);
    image.className = "demo-avatar-face";
    image.alt = "";
    image.addEventListener("load", () => placeholder.replaceChildren(image), { once: true });
    image.src = "./assets/portraits/" + id + ".webp";
  }
  const controls = document.querySelector(".catalog-controls");
  const search = controls.querySelector("input");
  const buttons = [...controls.querySelectorAll("[data-filter]")];
  const catalog = document.querySelector("#portrait-catalog");
  const status = document.querySelector(".catalog-status");
  const cards = portraits.map((portrait) => ({ portrait, card: portraitCard(portrait) }));
  let filter = "all";
  catalog.replaceChildren(...cards.map(({ card }) => card));

  const render = () => {
    const query = search.value.trim().toLocaleLowerCase();
    let matches = 0;
    for (const { portrait, card } of cards) {
      const matchesFilter = filter === "all" ||
        (filter === "automatic" ? portrait.runtimes.length > 0 : portrait.runtimes.length === 0);
      const tokens = [portrait.name, portrait.id, ...portrait.runtimes];
      card.hidden = !matchesFilter || !tokens.some((token) => token.toLocaleLowerCase().includes(query));
      if (!card.hidden) matches += 1;
    }
    status.hidden = matches > 0;
    status.textContent = matches ? "" : "没有匹配的角色。";
  };
  for (const button of buttons) {
    button.addEventListener("click", () => {
      filter = button.dataset.filter;
      buttons.forEach((item) => item.setAttribute("aria-pressed", String(item === button)));
      render();
    });
  }
  search.addEventListener("input", render);
  showPortraitCredits(portraits);
  document.querySelector(".catalog-empty").hidden = true;
  controls.hidden = false;
}

function showLink(selector, url) {
  const link = document.querySelector(selector);
  link.href = url;
  link.hidden = false;
}

async function initializeRelease() {
  const config = await readConfig("./release.json");
  if (!config || !/^[\w.-]+\/[\w.-]+$/.test(config.repository)) return;
  const parts = config.repository.split("/");
  if (parts.some((part) => part === "." || part === "..")) return;
  const repository = "https://github.com/" + config.repository;
  showLink("[data-source-link]", repository);
  showLink("[data-release-link]", repository + "/releases");

  const { mac, version } = config;
  if (!mac || !/^\d+\.\d+\.\d+(?:[-+][\w.-]+)*$/.test(version)) return;
  const url = repository + "/releases/download/v" + version + "/Ateam-" + version + "-arm64.dmg";
  if (mac.url !== url || !/^[a-f0-9]{64}$/i.test(mac.sha256) ||
      !Number.isSafeInteger(mac.sizeBytes) || mac.sizeBytes <= 0) return;

  const size = (mac.sizeBytes / 1024 ** 2).toLocaleString("zh-CN", { maximumFractionDigits: 1 });
  const details = ["v" + version, "Apple Silicon", size + " MiB"];
  if (typeof mac.minimumMacOS === "string" && /^\d+(?:\.\d+){0,2}$/.test(mac.minimumMacOS)) {
    details.push("macOS " + mac.minimumMacOS + "+");
  }
  document.querySelector("[data-release-status]").textContent = details.join(" · ");
  const checksum = document.querySelector("[data-checksum]");
  checksum.textContent = "SHA-256 " + mac.sha256;
  checksum.hidden = false;
  document.querySelector("[data-adhoc-notice]").hidden = mac.signing !== "adhoc";
  showLink("[data-download]", url);
}

initializeDemo();
// Static content stays available when metadata is unavailable.
void initializeCatalog().catch(() => {});
void initializeRelease().catch(() => {});
