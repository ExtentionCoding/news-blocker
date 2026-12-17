applyI18n();
document.title = t("welcomeTitle");

document.getElementById("done").onclick = async () => {
  const tab = await chrome.tabs.getCurrent();
  if (tab) chrome.tabs.remove(tab.id);
  else window.close();
};
