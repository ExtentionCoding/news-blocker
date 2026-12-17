const $ = (id) => document.getElementById(id);

let originalUrl = "";
let host = "";

async function init() {
  applyI18n();
  document.title = t("blockedPageTitle");

  const tab = await chrome.tabs.getCurrent();
  if (tab) {
    const key = "nav_" + tab.id;
    const { [key]: url } = await chrome.storage.session.get(key);
    if (url) {
      originalUrl = url;
      host = toDomain(url);
    }
  }
  // On a break or blocking is off (e.g. this page was reloaded): go to the site.
  const s = await getSettings();
  if (originalUrl && !s.enabled) {
    location.replace(originalUrl);
    return;
  }

  if (host) {
    $("site").textContent = host;
    $("site").title = host;
    $("site").hidden = false;
    $("allow-q").textContent = t("allowConfirm", host);
    $("allow-wrap").hidden = false;
    document.title = `${host} · ${t("blockedPageTitle")}`;
  }

  // Count this block once per page load (a reload of the same page doesn't count again).
  const counters = await getCounters();
  const seenKey = "counted_" + originalUrl;
  if (!sessionStorage.getItem(seenKey)) {
    sessionStorage.setItem(seenKey, "1");
    counters.today += 1;
    counters.total += 1;
    await chrome.storage.local.set({ counters });
  }
  $("n-today").textContent = fmtNumber(counters.today);
  $("n-total").textContent = fmtNumber(counters.total);

  if (history.length <= 1) $("back").hidden = true;
}

$("back").onclick = () => history.back();

$("close").onclick = async () => {
  const tab = await chrome.tabs.getCurrent();
  if (tab) chrome.tabs.remove(tab.id);
};

$("allow").onclick = () => {
  $("confirm").classList.add("show");
  $("allow").hidden = true;
  document.querySelector("[data-allow]").focus();
};
$("allow-no").onclick = () => {
  $("confirm").classList.remove("show");
  $("allow").hidden = false;
};

// "once" = just this time (this tab, until it leaves the site), "2" / "15" = minutes,
// "session" = until Chrome closes, "always" = permanently.
document.querySelectorAll("[data-allow]").forEach((b) =>
  b.addEventListener("click", async () => {
    document.querySelectorAll("[data-allow]").forEach((x) => (x.disabled = true));
    const choice = b.dataset.allow;
    if (choice === "once") {
      await chrome.runtime.sendMessage({ type: "allowOnce", domain: host });
      location.replace(originalUrl);
      return;
    }
    if (choice === "always") {
      const s = await getSettings();
      await chrome.storage.sync.set({
        allowedSites: s.allowedSites.includes(host) ? s.allowedSites : [...s.allowedSites, host],
        customSites: s.customSites.filter((d) => d !== host)
      });
    } else {
      await allowForAWhile(host, choice === "session" ? 0 : Number(choice));
    }
    await applyNow();
    location.replace(originalUrl);
  })
);

init();
