// NewsOff background service worker.
//
// The big built-in list lives in rules/news_rules.json (a static ruleset).
// Your own changes are dynamic rules:
//   - CUSTOM_RULE_ID blocks the sites you added
//   - ALLOW_RULE_ID lets through sites you allowed (wins over the built-in list)
//   - TEMP_RULE_ID lets through sites allowed for a while (chrome.storage.session,
//     so "until Chrome closes" ends by itself when the browser closes)
// Settings (chrome.storage.sync): enabled, pausedUntil, customSites, allowedSites.
// Session (chrome.storage.session): tempAllowed = { domain: expiresAt | 0 } (0 = until Chrome closes).

const STATIC_RULESET = "news";
const CUSTOM_RULE_ID = 1;
const ALLOW_RULE_ID = 2;
const TEMP_RULE_ID = 3;
const RESUME_ALARM = "resume";
const TEMP_ALARM = "temp-allow";
const BADGE_ALARM = "badge";

const DEFAULTS = { enabled: true, pausedUntil: 0, customSites: [], allowedSites: [] };

let queue = Promise.resolve();
function applyRules() {
  queue = queue.then(doApplyRules, doApplyRules);
  return queue;
}

async function doApplyRules() {
  const s = await chrome.storage.sync.get(DEFAULTS);

  // A pause that has already run out (e.g. the browser was closed) ends now.
  if (!s.enabled && s.pausedUntil && s.pausedUntil <= Date.now()) {
    await chrome.storage.sync.set({ enabled: true, pausedUntil: 0 });
    return; // the storage change re-runs applyRules
  }

  await chrome.declarativeNetRequest.updateEnabledRulesets(
    s.enabled
      ? { enableRulesetIds: [STATIC_RULESET] }
      : { disableRulesetIds: [STATIC_RULESET] }
  );

  const addRules = [];
  if (s.enabled && s.customSites.length) {
    addRules.push({
      id: CUSTOM_RULE_ID,
      priority: 1,
      action: { type: "redirect", redirect: { extensionPath: "/blocked.html" } },
      condition: { requestDomains: s.customSites, resourceTypes: ["main_frame"] }
    });
  }
  if (s.enabled && s.allowedSites.length) {
    addRules.push({
      id: ALLOW_RULE_ID,
      priority: 2,
      action: { type: "allow" },
      condition: { requestDomains: s.allowedSites, resourceTypes: ["main_frame"] }
    });
  }

  // Temporary allows: drop the ones that ran out, re-block their open tabs,
  // and wake up again when the next one runs out.
  const now = Date.now();
  const { tempAllowed = {} } = await chrome.storage.session.get("tempAllowed");
  const expired = Object.keys(tempAllowed).filter((d) => tempAllowed[d] && tempAllowed[d] <= now);
  if (expired.length) {
    for (const d of expired) delete tempAllowed[d];
    await chrome.storage.session.set({ tempAllowed });
  }
  const tempDomains = Object.keys(tempAllowed);
  if (s.enabled && tempDomains.length) {
    addRules.push({
      id: TEMP_RULE_ID,
      priority: 2,
      action: { type: "allow" },
      condition: { requestDomains: tempDomains, resourceTypes: ["main_frame"] }
    });
  }
  const nextExpiry = Math.min(...Object.values(tempAllowed).filter(Boolean));
  if (Number.isFinite(nextExpiry)) {
    await chrome.alarms.create(TEMP_ALARM, { when: Math.max(nextExpiry, now + 1000) });
  } else {
    await chrome.alarms.clear(TEMP_ALARM);
  }

  const existing = await chrome.declarativeNetRequest.getDynamicRules();
  await chrome.declarativeNetRequest.updateDynamicRules({
    removeRuleIds: existing.map((r) => r.id),
    addRules
  });
  if (expired.length && s.enabled) await reloadTabsOn((host) => inAny(host, new Set(expired)));

  const paused = !s.enabled && s.pausedUntil > Date.now();
  if (paused) {
    await chrome.alarms.create(RESUME_ALARM, { when: s.pausedUntil });
    // Tick once a minute so the badge can count down.
    await chrome.alarms.create(BADGE_ALARM, { periodInMinutes: 1 });
  } else {
    await chrome.alarms.clear(RESUME_ALARM);
    await chrome.alarms.clear(BADGE_ALARM);
  }
  await updateBadge(s);
}

// Badge: nothing when on, minutes left during a break ("12m", "1h"), "OFF" when off.
async function updateBadge(s) {
  let text = "";
  if (!s.enabled) {
    const left = s.pausedUntil - Date.now();
    if (s.pausedUntil && left > 0) {
      const min = Math.ceil(left / 60000);
      text = min >= 60 ? Math.round(min / 60) + "h" : min + "m";
    } else {
      text = "OFF";
    }
  }
  await chrome.action.setBadgeText({ text });
  await chrome.action.setBadgeBackgroundColor({ color: s.enabled ? "#6b7280" : s.pausedUntil ? "#d97706" : "#6b7280" });
  if (chrome.action.setBadgeTextColor) await chrome.action.setBadgeTextColor({ color: "#ffffff" });
}

// True if host or any parent domain is in the set.
function inAny(host, set) {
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

// Reload open http(s) tabs whose site matches, so the block rules apply to them.
// Called after the rules are updated.
async function reloadTabsOn(matches) {
  const tabs = await chrome.tabs.query({ url: ["http://*/*", "https://*/*"] });
  for (const tab of tabs) {
    let host = "";
    try {
      host = new URL(tab.url).hostname.replace(/^www\./, "");
    } catch {
      continue;
    }
    if (host && matches(host)) chrome.tabs.reload(tab.id).catch(() => {});
  }
}

// When a break ends (or blocking is turned back on), block news tabs that are still open.
async function reblockOpenNewsTabs() {
  const s = await chrome.storage.sync.get(DEFAULTS);
  if (!s.enabled) return;
  const builtIn = await loadBuiltIn();
  const custom = new Set(s.customSites);
  const allowed = new Set(s.allowedSites);
  const { tempAllowed = {} } = await chrome.storage.session.get("tempAllowed");
  const temp = new Set(Object.keys(tempAllowed));
  await reloadTabsOn(
    (host) => (inAny(host, builtIn) || inAny(host, custom)) && !inAny(host, allowed) && !inAny(host, temp)
  );
}

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === RESUME_ALARM) {
    chrome.storage.sync.set({ enabled: true, pausedUntil: 0 });
  } else if (alarm.name === TEMP_ALARM) {
    applyRules();
  } else if (alarm.name === BADGE_ALARM) {
    const s = await chrome.storage.sync.get(DEFAULTS);
    if (!s.enabled && s.pausedUntil && s.pausedUntil <= Date.now()) applyRules();
    else updateBadge(s);
  }
});

// Remember the address each tab was heading to, so the blocked page can
// show which site was blocked.
chrome.webNavigation.onBeforeNavigate.addListener(({ tabId, frameId, url }) => {
  if (frameId !== 0 || !/^https?:/.test(url)) return;
  chrome.storage.session.set({ ["nav_" + tabId]: url });
});
chrome.tabs.onRemoved.addListener((tabId) => {
  chrome.storage.session.remove("nav_" + tabId);
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg && msg.type === "apply") {
    applyRules().then(() => sendResponse(true), () => sendResponse(false));
    return true;
  }
});

chrome.runtime.onInstalled.addListener(({ reason }) => {
  applyRules();
  if (reason === "install") {
    chrome.tabs.create({ url: chrome.runtime.getURL("welcome.html") });
  }
});
chrome.runtime.onStartup.addListener(applyRules);
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "sync" || (area === "session" && changes.tempAllowed)) {
    const turnedOn = area === "sync" && changes.enabled && changes.enabled.newValue === true && changes.enabled.oldValue === false;
    applyRules().then(() => turnedOn && reblockOpenNewsTabs());
  }
});
