const fs = require("fs");
const path = require("path");
const { app } = require("electron");

const HIDDEN_ARG = "--hidden";

function desktopEntryPath() {
  return path.join(app.getPath("appData"), "autostart", "chattm.desktop");
}

function launchesAtLogin() {
  if (process.platform === "linux") return fs.existsSync(desktopEntryPath());
  return app.getLoginItemSettings({ args: [HIDDEN_ARG] }).openAtLogin;
}

function setLaunchAtLogin(enabled) {
  if (process.platform !== "linux") return app.setLoginItemSettings({ openAtLogin: enabled, args: [HIDDEN_ARG] });
  const file = desktopEntryPath();
  try {
    if (!enabled) return fs.rmSync(file, { force: true });
    const exe = process.env.APPIMAGE || process.execPath;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(
      file,
      ["[Desktop Entry]", "Type=Application", "Name=chat™", `Exec="${exe}" ${HIDDEN_ARG}`, "X-GNOME-Autostart-enabled=true", ""].join("\n")
    );
  } catch {}
}

function launchedHidden() {
  return process.argv.includes(HIDDEN_ARG);
}

module.exports = { launchesAtLogin, setLaunchAtLogin, launchedHidden };
