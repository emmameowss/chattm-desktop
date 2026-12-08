const { app, net } = require("electron");
const { autoUpdater } = require("electron-updater");
const { RELEASES_API } = require("./config");

function parse(version) {
  const parts = String(version).replace(/^v/, "").split("-")[0].split(".").map((n) => parseInt(n, 10));
  return parts.length === 3 && parts.every((n) => Number.isInteger(n)) ? parts : null;
}

function newer(a, b) {
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] > b[i];
  }
  return false;
}

async function checkForUpdate() {
  try {
    const res = await net.fetch(RELEASES_API, {
      headers: { accept: "application/vnd.github+json", "user-agent": "chattm-desktop" },
    });
    if (!res.ok) return null;
    const { tag_name: tag } = await res.json();
    const latest = parse(tag);
    const current = parse(app.getVersion());
    if (!latest || !current || !newer(latest, current)) return null;
    return latest.join(".");
  } catch {
    return null;
  }
}

function canAutoUpdate() {
  if (!app.isPackaged) return false;
  return process.platform === "win32" || (process.platform === "linux" && !!process.env.APPIMAGE);
}

function startAutoUpdate(onReady) {
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.on("update-downloaded", ({ version }) => onReady(version));
  autoUpdater.on("error", () => {});
  autoUpdater.checkForUpdates().catch(() => {});
}

function installUpdate() {
  autoUpdater.quitAndInstall(true, true);
}

module.exports = { checkForUpdate, canAutoUpdate, startAutoUpdate, installUpdate };
