// Helpers shared by the popup, the blocked page and the welcome page.

const t = (key, ...subs) => chrome.i18n.getMessage(key, subs.map(String)) || key;

// Fill in every element marked with data-i18n* attributes.
function applyI18n(root = document) {
  document.documentElement.lang = chrome.i18n.getUILanguage();
  document.documentElement.dir = chrome.i18n.getMessage("@@bidi_dir") || "ltr";
  root.querySelectorAll("[data-i18n]").forEach((el) => (el.textContent = t(el.dataset.i18n)));
  root.querySelectorAll("[data-i18n-title]").forEach((el) => (el.title = t(el.dataset.i18nTitle)));
  root.querySelectorAll("[data-i18n-aria]").forEach((el) =>
    el.setAttribute("aria-label", t(el.dataset.i18nAria))
  );
}

// "https://www.Example.com/path" or "example.com" -> "example.com"
function toDomain(text) {
  let s = String(text || "").trim().toLowerCase();
  if (!s) return "";
  if (!/^[a-z][a-z0-9+.-]*:\/\//.test(s)) s = "http://" + s;
  try {
    const host = new URL(s).hostname.replace(/^www\./, "").replace(/\.$/, "");
    return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host) ? host : "";
  } catch {
    return "";
  }
}

// True if host or any parent domain is in the set.
function inSet(host, set) {
  const parts = host.split(".");
  for (let i = 0; i < parts.length - 1; i++) {
    if (set.has(parts.slice(i).join("."))) return true;
  }
  return false;
}

let builtInPromise = null;
function loadBuiltIn() {
  builtInPromise ??= fetch(chrome.runtime.getURL("rules/news_rules.json"))
    .then((r) => r.json())
    .then((rules) => new Set(rules.flatMap((r) => r.condition.requestDomains)));
  return builtInPromise;
}

async function getSettings() {
  return chrome.storage.sync.get({ enabled: true, pausedUntil: 0, breakStart: 0, customSites: [], allowedSites: [] });
}

function localDay(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

async function getCounters() {
  const today = localDay();
  const { counters } = await chrome.storage.local.get({
    counters: { day: today, today: 0, total: 0 }
  });
  if (counters.day !== today) {
    counters.day = today;
    counters.today = 0;
  }
  return counters;
}

// Temporary allows live in session storage, so they end when Chrome closes.
// { domain: expiresAt } where 0 means "until Chrome closes".
async function getTempAllowed() {
  const { tempAllowed = {} } = await chrome.storage.session.get("tempAllowed");
  const now = Date.now();
  for (const d of Object.keys(tempAllowed)) {
    if (tempAllowed[d] && tempAllowed[d] <= now) delete tempAllowed[d];
  }
  return tempAllowed;
}

async function allowForAWhile(domain, minutes) {
  const tempAllowed = await getTempAllowed();
  tempAllowed[domain] = minutes ? Date.now() + minutes * 60000 : 0;
  await chrome.storage.session.set({ tempAllowed });
}

async function endTempAllow(domain) {
  const tempAllowed = await getTempAllowed();
  delete tempAllowed[domain];
  await chrome.storage.session.set({ tempAllowed });
}

// The temp entry that covers host (host itself or a parent domain), if any.
function findTemp(host, tempAllowed) {
  const parts = host.split(".");
  for (let i = 0; i < parts.length - 1; i++) {
    const d = parts.slice(i).join(".");
    if (d in tempAllowed) return { domain: d, until: tempAllowed[d] };
  }
  return null;
}

const fmtClock = (ms) =>
  new Date(ms).toLocaleTimeString(chrome.i18n.getUILanguage(), { hour: "2-digit", minute: "2-digit" });

async function applyNow() {
  try {
    await chrome.runtime.sendMessage({ type: "apply" });
  } catch {
    /* the background applies changes on its own as well */
  }
}

const fmtNumber = (n) => Number(n || 0).toLocaleString(chrome.i18n.getUILanguage());
