const $ = (id) => document.getElementById(id);
let activeList = "customSites";
let current = null; // { tab, host, url, onBlockedPage }

async function addTo(listName, domain) {
  const s = await getSettings();
  const other = listName === "customSites" ? "allowedSites" : "customSites";
  await chrome.storage.sync.set({
    [listName]: s[listName].includes(domain) ? s[listName] : [...s[listName], domain],
    [other]: s[other].filter((d) => d !== domain)
  });
  await applyNow();
}

async function removeFrom(listName, domain) {
  const s = await getSettings();
  await chrome.storage.sync.set({ [listName]: s[listName].filter((d) => d !== domain) });
  await applyNow();
}

async function setEnabled(enabled, pauseMinutes = 0) {
  await chrome.storage.sync.set({
    enabled,
    pausedUntil: !enabled && pauseMinutes ? Date.now() + pauseMinutes * 60000 : 0,
    breakStart: !enabled && pauseMinutes ? Date.now() : 0
  });
  await applyNow();
  refresh();
}

async function extendBreak(minutes) {
  const s = await getSettings();
  if (s.enabled || !(s.pausedUntil > Date.now())) return;
  await chrome.storage.sync.set({ pausedUntil: s.pausedUntil + minutes * 60000 });
  await applyNow();
  refresh();
}

// Live countdown + progress bar while on a break.
let breakTimer = null;
function tickBreak(s) {
  clearInterval(breakTimer);
  const draw = () => {
    const left = Math.max(0, s.pausedUntil - Date.now());
    const sec = Math.ceil(left / 1000);
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const ss = String(sec % 60).padStart(2, "0");
    $("countdown").textContent = h ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
    const total = s.pausedUntil - (s.breakStart || s.pausedUntil - left);
    $("bar").style.width = total > 0 ? (100 * left) / total + "%" : "0%";
    if (left <= 0) {
      clearInterval(breakTimer);
      setTimeout(refresh, 1200);
    }
  };
  draw();
  breakTimer = setInterval(draw, 1000);
}

// ---------- status + stats ----------
async function renderStatus(s) {
  const counters = await getCounters();
  const paused = !s.enabled && s.pausedUntil > Date.now();
  const state = s.enabled ? "on" : paused ? "paused" : "off";

  $("enabled").checked = s.enabled;
  $("hero").classList.toggle("off", state === "off");
  $("hero").classList.toggle("paused", state === "paused");
  $("hero-mark").setAttribute("d", state === "on" ? "M9 12l2 2 4-4" : "M10 9v6M14 9v6");

  if (state === "on") {
    $("status-title").textContent = t("statusOnTitle");
    $("status-sub").textContent = t("statusOnSub");
  } else if (state === "paused") {
    $("status-title").textContent = t("statusPausedTitle");
    $("status-sub").textContent = t("statusPausedSub", fmtClock(s.pausedUntil));
  } else {
    $("status-title").textContent = t("statusOffTitle");
    $("status-sub").textContent = t("statusOffSub");
  }
  $("pause-row").hidden = state !== "on";
  $("break-row").hidden = state !== "paused";
  if (state === "paused") tickBreak(s);
  else clearInterval(breakTimer);

  $("stat-today").textContent = fmtNumber(counters.today);
  $("stat-total").textContent = fmtNumber(counters.total);
}

// ---------- current tab ----------
async function loadCurrent() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab) return null;
  const url = tab.url || tab.pendingUrl || "";
  if (url.startsWith(chrome.runtime.getURL("blocked.html"))) {
    const key = "nav_" + tab.id;
    const { [key]: original } = await chrome.storage.session.get(key);
    return { tab, url: original || "", host: original ? toDomain(original) : "", onBlockedPage: true };
  }
  if (!/^https?:/.test(url)) return { tab, url, host: "", onBlockedPage: false };
  return { tab, url, host: toDomain(url), onBlockedPage: false };
}

async function renderCurrent(s) {
  const builtIn = await loadBuiltIn();
  const pill = $("cur-pill");
  const btn = $("cur-action");
  btn.hidden = true;
  btn.className = "btn small";
  btn.onclick = null;

  if (!current || !current.host) {
    $("cur-host").textContent = t(current && current.onBlockedPage ? "siteBlockedPage" : "siteBrowserPage");
    pill.className = "pill neutral";
    pill.textContent = t("siteNothing");
    return;
  }

  const host = current.host;
  $("cur-host").textContent = host;
  $("cur-host").title = host;
  const temp = findTemp(host, await getTempAllowed());
  const allowed = inSet(host, new Set(s.allowedSites));
  const custom = inSet(host, new Set(s.customSites));
  const listed = inSet(host, builtIn);

  const show = (cls, textKey, labelKey, kind, action, textArg) => {
    pill.className = "pill " + cls;
    pill.textContent = t(textKey, ...(textArg ? [textArg] : [])) + (cls === "blocked" && !s.enabled ? " · " + t("siteOffSuffix") : "");
    btn.textContent = t(labelKey);
    btn.classList.add(kind);
    btn.hidden = false;
    btn.onclick = async () => {
      btn.disabled = true;
      await action();
      btn.disabled = false;
      refresh();
    };
  };

  const goToOriginal = () => {
    if (current.onBlockedPage && current.url) chrome.tabs.update(current.tab.id, { url: current.url });
  };

  const onceKey = "once_" + current.tab.id;
  const { [onceKey]: onceDomain } = await chrome.storage.session.get(onceKey);
  const once = onceDomain && !current.onBlockedPage && inSet(host, new Set([onceDomain]));

  if (once && !allowed && !temp && (custom || listed)) {
    show("allowed", "siteOnce", "btnBlockAgain", "danger", async () => {
      await chrome.runtime.sendMessage({ type: "endAllowOnce", tabId: current.tab.id });
      chrome.tabs.reload(current.tab.id);
    });
  } else if (temp && !allowed && (custom || listed)) {
    show(
      "allowed",
      temp.until ? "siteTempUntil" : "siteTempSession",
      "btnBlockAgain",
      "danger",
      async () => {
        await endTempAllow(temp.domain);
        await applyNow();
        chrome.tabs.reload(current.tab.id);
      },
      temp.until ? fmtClock(temp.until) : ""
    );
  } else if (allowed) {
    show("allowed", "siteAllowed", "btnBlockAgain", "danger", async () => {
      await removeFrom("allowedSites", host);
      chrome.tabs.reload(current.tab.id);
    });
  } else if (custom) {
    show("blocked", "siteCustom", "btnUnblock", "secondary", async () => {
      await removeFrom("customSites", host);
      goToOriginal();
    });
  } else if (listed) {
    show("blocked", "siteListed", "btnAllow", "secondary", async () => {
      await addTo("allowedSites", host);
      goToOriginal();
    });
  } else {
    show("neutral", "siteNotBlocked", "btnBlock", "danger", async () => {
      await addTo("customSites", host);
      chrome.tabs.reload(current.tab.id);
    });
  }
}

// ---------- lists ----------
function renderList(s) {
  $("n-custom").textContent = s.customSites.length ? `(${s.customSites.length})` : "";
  $("n-allowed").textContent = s.allowedSites.length ? `(${s.allowedSites.length})` : "";
  document.querySelectorAll(".tabs button").forEach((b) =>
    b.setAttribute("aria-selected", String(b.dataset.list === activeList))
  );

  const ul = $("list");
  ul.replaceChildren();
  const items = [...s[activeList]].sort();
  if (!items.length) {
    const empty = document.createElement("div");
    empty.className = "empty";
    empty.textContent = t(activeList === "customSites" ? "emptyBlocked" : "emptyAllowed");
    ul.appendChild(empty);
    return;
  }
  for (const site of items) {
    const li = document.createElement("li");
    const span = document.createElement("span");
    span.textContent = site;
    span.title = site;
    const rm = document.createElement("button");
    rm.textContent = "×";
    rm.title = t("removeSite", site);
    rm.setAttribute("aria-label", t("removeSite", site));
    rm.onclick = async () => {
      await removeFrom(activeList, site);
      if (current && current.host && current.tab && !current.onBlockedPage && inSet(current.host, new Set([site]))) {
        chrome.tabs.reload(current.tab.id);
      }
      refresh();
    };
    li.append(span, rm);
    ul.appendChild(li);
  }
}

async function refresh() {
  const s = await getSettings();
  await Promise.all([renderStatus(s), renderCurrent(s)]);
  renderList(s);
}

// ---------- events ----------
$("enabled").addEventListener("change", (e) => setEnabled(e.target.checked));
document.querySelectorAll("[data-pause]").forEach((b) =>
  b.addEventListener("click", () => setEnabled(false, Number(b.dataset.pause)))
);
$("extend").addEventListener("click", () => extendBreak(5));
$("resume").addEventListener("click", () => setEnabled(true));
$("guide").addEventListener("click", () => {
  chrome.tabs.create({ url: chrome.runtime.getURL("welcome.html") });
  window.close();
});

document.querySelectorAll(".tabs button").forEach((b) =>
  b.addEventListener("click", async () => {
    activeList = b.dataset.list;
    renderList(await getSettings());
  })
);

chrome.storage.onChanged.addListener(() => refresh());
// Keep "Allowed until …" current while the popup is open.
setInterval(() => refresh(), 15000);

applyI18n();
$("version").textContent = "v" + chrome.runtime.getManifest().version;
(async () => {
  current = await loadCurrent();
  refresh();
})();
