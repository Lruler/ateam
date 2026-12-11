"use strict";

async function readConfig(path) {
  const response = await fetch(path);
  if (!response.ok) return null;
  return response.json();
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

async function initializeCatalog() {
  const portraits = normalizedPortraits(await readConfig("./assets/portraits/catalog.json"));
  showPortraitCredits(portraits.filter(({ id }) => id === "claude"));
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

  const { mac, version } = config;
  if (!mac || !/^\d+\.\d+\.\d+(?:[-+][\w.-]+)*$/.test(version)) return;
  const tag = "v" + version;
  const url = repository + "/releases/download/" + tag + "/Ateam-" + version + "-arm64.dmg";
  if (mac.url !== url || !/^[a-f0-9]{64}$/i.test(mac.sha256) ||
      !Number.isSafeInteger(mac.sizeBytes) || mac.sizeBytes <= 0) return;

  showLink("[data-source-link]", repository + "/tree/" + tag);
  showLink("[data-release-link]", repository + "/releases/tag/" + tag);
  const size = (mac.sizeBytes / 1024 ** 2).toLocaleString("zh-CN", { maximumFractionDigits: 1 });
  const details = [tag, "Apple Silicon", size + " MiB"];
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

// Static content stays available when metadata is unavailable.
void initializeCatalog().catch(() => {});
void initializeRelease().catch(() => {});
