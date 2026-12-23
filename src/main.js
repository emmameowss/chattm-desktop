const fs = require("fs");
const path = require("path");
const { pathToFileURL } = require("url");
const { app, BrowserWindow, Menu, Notification, Tray, clipboard, dialog, ipcMain, nativeImage, session, shell } = require("electron");
const { HOST, ORIGIN, DESKTOP_PREFIX, RELEASES_PAGE, ISSUES_PAGE } = require("./config");
const { loadBounds, trackWindow } = require("./window-state");
const settings = require("./settings");
const { launchesAtLogin, setLaunchAtLogin, launchedHidden } = require("./autostart");
const { setupFind, openFind, findAgain } = require("./find");
const { checkForUpdate, canAutoUpdate, startAutoUpdate, installUpdate } = require("./updates");

const LOGIN_URL = DESKTOP_PREFIX + "login";
const OAUTH_URL = DESKTOP_PREFIX + "oauth";
const OAUTH_DONE_URL = DESKTOP_PREFIX + "oauth-done";
const CLERK_ORIGIN = "https://clerk." + HOST;
const OFFLINE_FILE = path.join(__dirname, "offline.html");
const OFFLINE_URL = pathToFileURL(OFFLINE_FILE).href;
const ALLOWED_PERMISSIONS = new Set(["notifications", "clipboard-read", "clipboard-sanitized-write", "fullscreen", "media"]);
const OAUTH_HOSTS = ["github.com", "hackclub.com"];
const TITLEBAR_HEIGHT = 38;
const APP_WINDOW_PATHS = /^\/(admin|stats)(\/|$)/;
const UPDATE_INTERVAL = 4 * 60 * 60 * 1000;
const ICON_FILE = path.join(__dirname, "..", "build", "icon.png");
const ZOOM_LIMIT = 5;
const PROTOCOL = "chattm";
const HOUR = 60 * 60 * 1000;
const MUTED_FOREVER = Number.MAX_SAFE_INTEGER;

let mainWindow = null;
let badgeImage = null;
let update = null;
let tray = null;
let unread = 0;
let quitting = false;
let pendingLink = null;
let unmuteTimer = null;

const webPreferences = () => ({
  preload: path.join(__dirname, "preload.js"),
  sandbox: true,
  contextIsolation: true,
  nodeIntegration: false,
});

const titleBarOptions = () =>
  process.platform === "darwin"
    ? { titleBarStyle: "hidden", trafficLightPosition: { x: 14, y: 12 } }
    : { titleBarStyle: "hidden", titleBarOverlay: { color: "#00000000", symbolColor: "#888", height: TITLEBAR_HEIGHT } };

function originOf(url) {
  try {
    return new URL(url).origin;
  } catch {
    return "";
  }
}

function oauthAllowed(url) {
  const origin = originOf(url);
  if (origin === ORIGIN || origin === CLERK_ORIGIN) return true;
  if (!origin.startsWith("https://")) return false;
  const host = new URL(url).hostname;
  return OAUTH_HOSTS.some((allowed) => host === allowed || host.endsWith("." + allowed));
}

function opensInApp(url) {
  return originOf(url) === ORIGIN && APP_WINDOW_PATHS.test(new URL(url).pathname);
}

function appWindowOptions() {
  return {
    width: 1200,
    height: 800,
    minWidth: 420,
    minHeight: 480,
    title: "chat™",
    backgroundColor: "#0e0e0e",
    icon: ICON_FILE,
    ...titleBarOptions(),
    webPreferences: webPreferences(),
  };
}

function badgeDot() {
  if (badgeImage) return badgeImage;
  const size = 16;
  const pixels = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const alpha = Math.max(0, Math.min(1, size / 2 - Math.hypot(x + 0.5 - size / 2, y + 0.5 - size / 2)));
      pixels.set([0x44, 0x44, 0xef, 0xff].map((value) => Math.round(value * alpha)), (y * size + x) * 4);
    }
  }
  badgeImage = nativeImage.createFromBitmap(pixels, { width: size, height: size });
  return badgeImage;
}

function trayIcon(withDot) {
  const size = process.platform === "win32" ? 16 : 22;
  const icon = nativeImage.createFromPath(ICON_FILE).resize({ width: size, height: size, quality: "best" });
  if (!withDot) return icon;
  const pixels = Buffer.from(icon.toBitmap());
  const radius = size * 0.22;
  const center = size - radius - 0.5;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const alpha = Math.max(0, Math.min(1, radius - Math.hypot(x + 0.5 - center, y + 0.5 - center)));
      if (!alpha) continue;
      const i = (y * size + x) * 4;
      [0x44, 0x44, 0xef, 0xff].forEach((value, c) => {
        pixels[i + c] = Math.round(value * alpha + pixels[i + c] * (1 - alpha));
      });
    }
  }
  return nativeImage.createFromBitmap(pixels, { width: size, height: size });
}

function muted() {
  return settings.get("mutedUntil", 0) > Date.now();
}

function mute(until) {
  settings.set("mutedUntil", until);
  scheduleUnmute();
  refreshMenus();
}

function scheduleUnmute() {
  clearTimeout(unmuteTimer);
  const until = settings.get("mutedUntil", 0);
  if (until > Date.now() && until !== MUTED_FOREVER) unmuteTimer = setTimeout(refreshMenus, Math.min(until - Date.now(), 2 ** 31 - 1));
}

function muteItem() {
  const until = settings.get("mutedUntil", 0);
  if (until > Date.now()) {
    const time = new Date(until).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    return { label: until === MUTED_FOREVER ? "unmute notifications" : "unmute notifications (muted until " + time + ")", click: () => mute(0) };
  }
  return {
    label: "mute notifications",
    submenu: [
      { label: "for 1 hour", click: () => mute(Date.now() + HOUR) },
      { label: "for 8 hours", click: () => mute(Date.now() + 8 * HOUR) },
      { label: "until I turn them back on", click: () => mute(MUTED_FOREVER) },
    ],
  };
}

function preferenceItems() {
  if (!app.isPackaged) return [muteItem()];
  return [
    muteItem(),
    {
      label: "launch at login",
      type: "checkbox",
      checked: launchesAtLogin(),
      click: (item) => {
        setLaunchAtLogin(item.checked);
        refreshMenus();
      },
    },
  ];
}

function openInBrowser() {
  const url = (BrowserWindow.getFocusedWindow() || mainWindow)?.webContents.getURL() || "";
  openExternal(originOf(url) === ORIGIN && !url.startsWith(DESKTOP_PREFIX) ? url : ORIGIN + "/");
}

function helpItems() {
  return [
    { label: "open in browser", click: openInBrowser },
    { label: "release notes", click: () => openExternal(RELEASES_PAGE) },
    { label: "report a bug", click: () => openExternal(ISSUES_PAGE) },
  ];
}

function section(items) {
  return items.length ? [...items, { type: "separator" }] : [];
}

function refreshMenus() {
  buildMenu();
  updateTray();
}

function updateTray() {
  if (!tray) return;
  tray.setImage(trayIcon(unread > 0));
  tray.setToolTip(unread ? "chat™ (" + unread + " unread)" : "chat™");
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: "open chat™", click: showMainWindow },
      { type: "separator" },
      ...section(update ? [updateItem()] : []),
      ...section(preferenceItems()),
      {
        label: "help",
        submenu: [
          { label: "about chat™", click: () => app.showAboutPanel() },
          { label: "check for updates…", click: () => checkUpdates(true) },
          { type: "separator" },
          ...helpItems(),
        ],
      },
      { type: "separator" },
      { label: "quit chat™", click: () => app.quit() },
    ])
  );
}

function createTray() {
  if (process.platform === "darwin") return;
  tray = new Tray(trayIcon(false));
  tray.on("click", showMainWindow);
  updateTray();
}

function setBadge(count) {
  if (process.platform === "win32" && count > unread && !mainWindow.isFocused()) mainWindow.flashFrame(true);
  unread = count;
  if (process.platform === "darwin") app.dock.setBadge(count ? String(count) : "");
  else if (process.platform === "win32") mainWindow.setOverlayIcon(count ? badgeDot() : null, count ? count + " unread" : "");
  else app.setBadgeCount(count);
  updateTray();
}

function openExternal(url) {
  if (/^https?:\/\//.test(url)) shell.openExternal(url);
}

async function hasSession() {
  const cookies = await session.defaultSession.cookies.get({ url: ORIGIN, name: "session" });
  return cookies.length > 0;
}

function readLoginBundle(titlebar) {
  const dir = path.join(__dirname, "login");
  const hackClubLogo = "data:image/png;base64," + fs.readFileSync(path.join(dir, "hack-club.png"), "base64");
  return {
    html: fs.readFileSync(path.join(dir, "login.html"), "utf8").replaceAll("{{hack-club-logo}}", hackClubLogo),
    css: fs.readFileSync(path.join(dir, "login.css"), "utf8"),
    js: fs.readFileSync(path.join(dir, "login.js"), "utf8"),
    version: app.getVersion(),
    origin: ORIGIN,
    titlebar,
  };
}

function setupSession() {
  const ses = session.defaultSession;

  ses.webRequest.onHeadersReceived({ urls: [ORIGIN + "/*"] }, (details, callback) => {
    const source = details.responseHeaders || {};
    if (details.url.startsWith(DESKTOP_PREFIX)) {
      const headers = {};
      for (const [name, value] of Object.entries(source)) {
        const lower = name.toLowerCase();
        if (lower === "content-security-policy" || lower === "content-type") continue;
        headers[name] = value;
      }
      headers["content-type"] = ["text/html; charset=utf-8"];
      return callback({ responseHeaders: headers });
    }
    if (details.resourceType === "mainFrame" && new URL(details.url).pathname === "/") {
      const cookies = Object.entries(source)
        .filter(([name]) => name.toLowerCase() === "set-cookie")
        .flatMap(([, value]) => value);
      if (cookies.some((cookie) => /^session=;/.test(cookie))) {
        callback({ cancel: true });
        ses.cookies.remove(ORIGIN, "session").finally(() => {
          const contents = details.webContents;
          if (contents && !contents.isDestroyed()) contents.loadURL(LOGIN_URL);
        });
        return;
      }
    }
    callback({});
  });

  ses.setPermissionRequestHandler((contents, permission, callback, details) => {
    callback(originOf(details.requestingUrl || contents.getURL()) === ORIGIN && ALLOWED_PERMISSIONS.has(permission));
  });

  ses.setPermissionCheckHandler((contents, permission, requestingOrigin) => {
    if (permission === "notifications" && muted()) return false;
    return requestingOrigin === ORIGIN && ALLOWED_PERMISSIONS.has(permission);
  });

  ses.webRequest.onBeforeRequest({ urls: [ORIGIN + "/*"] }, async (details, callback) => {
    if (details.resourceType !== "mainFrame") return callback({});
    const url = new URL(details.url);
    if (url.pathname !== "/") return callback({});
    if (await hasSession()) return callback({});
    const target = url.searchParams.has("signedout") ? LOGIN_URL + "?signedout=1" : LOGIN_URL;
    callback({ redirectURL: target });
  });

  ipcMain.on("desktop:badge", (event, count) => {
    if (!mainWindow || event.sender !== mainWindow.webContents || originOf(event.senderFrame?.url || "") !== ORIGIN) return;
    setBadge(Number.isInteger(count) && count > 0 ? Math.min(count, 999) : 0);
  });

  ipcMain.handle("desktop:login-bundle", (event) => {
    if (!event.senderFrame || !event.senderFrame.url.startsWith(DESKTOP_PREFIX)) return null;
    return readLoginBundle(!!mainWindow && event.sender === mainWindow.webContents);
  });
}

function openOAuthWindow(url) {
  const child = new BrowserWindow({
    width: 520,
    height: 720,
    parent: mainWindow,
    modal: false,
    title: "chat™",
    backgroundColor: "#0e0e0e",
    autoHideMenuBar: true,
    webPreferences: webPreferences(),
  });
  let done = false;
  attachContextMenu(child.webContents);
  child.webContents.setWindowOpenHandler(({ url: next }) => {
    openExternal(next);
    return { action: "deny" };
  });
  child.webContents.on("will-navigate", (event, next) => {
    if (oauthAllowed(next)) return;
    event.preventDefault();
    openExternal(next);
  });
  child.webContents.on("did-navigate", (event, url) => {
    if (!url.startsWith(OAUTH_DONE_URL)) return;
    done = true;
    child.close();
    if (mainWindow) mainWindow.loadURL(LOGIN_URL + "?oauth=1");
  });
  child.on("closed", () => {
    if (!done && mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("desktop:oauth-cancelled");
  });
  child.loadURL(url);
}

function attachContextMenu(contents) {
  contents.on("context-menu", (event, params) => {
    const groups = [];
    if (params.misspelledWord) {
      groups.push([
        ...params.dictionarySuggestions.slice(0, 5).map((word) => ({ label: word, click: () => contents.replaceMisspelling(word) })),
        { label: "add to dictionary", click: () => contents.session.addWordToSpellCheckerDictionary(params.misspelledWord) },
      ]);
    }
    if (/^https?:\/\//.test(params.linkURL)) {
      groups.push([
        { label: "open link in browser", click: () => openExternal(params.linkURL) },
        { label: "copy link", click: () => clipboard.writeText(params.linkURL) },
      ]);
    }
    if (params.mediaType === "image" && /^https?:\/\//.test(params.srcURL)) {
      groups.push([
        { label: "copy image", click: () => contents.copyImageAt(params.x, params.y) },
        { label: "copy image address", click: () => clipboard.writeText(params.srcURL) },
        { label: "save image as…", click: () => contents.downloadURL(params.srcURL) },
      ]);
    }
    const flags = params.editFlags;
    if (params.isEditable) {
      groups.push(
        [
          { label: "undo", role: "undo", enabled: flags.canUndo },
          { label: "redo", role: "redo", enabled: flags.canRedo },
        ],
        [
          { label: "cut", role: "cut", enabled: flags.canCut },
          { label: "copy", role: "copy", enabled: flags.canCopy },
          { label: "paste", role: "paste", enabled: flags.canPaste },
          { label: "select all", role: "selectAll" },
        ]
      );
    } else if (params.selectionText.trim()) {
      groups.push([{ label: "copy", role: "copy" }]);
    }
    if (!app.isPackaged) groups.push([{ label: "inspect", click: () => contents.inspectElement(params.x, params.y) }]);
    if (!groups.length) return;
    const template = groups.flatMap((group, index) => (index ? [{ type: "separator" }, ...group] : group));
    Menu.buildFromTemplate(template).popup({ window: BrowserWindow.fromWebContents(contents) });
  });
}

function applyZoom(contents) {
  contents.setZoomLevel(settings.get("zoom", 0));
}

function changeZoom(win, step) {
  const contents = win?.webContents;
  if (!contents) return;
  const level = step ? Math.max(-ZOOM_LIMIT, Math.min(ZOOM_LIMIT, contents.getZoomLevel() + step * 0.5)) : 0;
  settings.set("zoom", level);
  for (const win of BrowserWindow.getAllWindows()) win.webContents.setZoomLevel(level);
}

function trackZoom(contents) {
  contents.on("did-finish-load", () => applyZoom(contents));
  contents.on("zoom-changed", (event, direction) => changeZoom(BrowserWindow.fromWebContents(contents), direction === "in" ? 1 : -1));
}

function guardNavigation(contents) {
  const keepInApp = (event, url) => {
    if (url.startsWith(OFFLINE_URL)) return;
    const origin = originOf(url);
    if (origin === ORIGIN || origin === CLERK_ORIGIN) return;
    event.preventDefault();
    openExternal(url);
  };
  contents.on("will-navigate", keepInApp);
  contents.on("will-redirect", keepInApp);
  contents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith(OAUTH_URL)) {
      openOAuthWindow(url);
      return { action: "deny" };
    }
    if (opensInApp(url)) return { action: "allow", overrideBrowserWindowOptions: appWindowOptions() };
    openExternal(url);
    return { action: "deny" };
  });
  contents.on("did-create-window", (child) => {
    guardNavigation(child.webContents);
    trackZoom(child.webContents);
    attachContextMenu(child.webContents);
  });
  let failures = 0;
  contents.on("did-finish-load", () => {
    if (!contents.getURL().startsWith(OFFLINE_URL)) failures = 0;
  });
  contents.on("did-fail-load", (event, errorCode, description, validatedURL, isMainFrame) => {
    if (!isMainFrame || errorCode === -3 || errorCode === -20) return;
    const win = BrowserWindow.fromWebContents(contents);
    if (!win) return;
    const retry = win === mainWindow || originOf(validatedURL) !== ORIGIN ? ORIGIN + "/" : validatedURL;
    const delay = String(Math.min(5 * 2 ** failures++, 300));
    win.loadFile(OFFLINE_FILE, { query: { retry, delay } });
  });
}

function deepLinkTarget(link) {
  if (typeof link !== "string" || !link.startsWith(PROTOCOL + "://")) return null;
  try {
    const target = new URL(link.slice(PROTOCOL.length + 3), ORIGIN + "/");
    if (target.origin !== ORIGIN || target.pathname.startsWith("/__desktop/")) return null;
    return target.href;
  } catch {
    return null;
  }
}

function openDeepLink(link) {
  const target = deepLinkTarget(link);
  if (!target) return;
  if (!app.isReady()) {
    pendingLink = target;
    return;
  }
  if (!mainWindow) return createMainWindow(target);
  showMainWindow();
  mainWindow.loadURL(target);
}

function linkFromArgv(argv) {
  return argv.find((arg) => arg.startsWith(PROTOCOL + "://"));
}

function registerProtocol() {
  if (process.defaultApp) app.setAsDefaultProtocolClient(PROTOCOL, process.execPath, [path.resolve(process.argv[1])]);
  else app.setAsDefaultProtocolClient(PROTOCOL);
}

function createMainWindow(url = ORIGIN + "/", show = true) {
  const bounds = loadBounds();
  mainWindow = new BrowserWindow({
    ...appWindowOptions(),
    show,
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
  });
  if (bounds.maximized && show) mainWindow.maximize();
  else if (bounds.maximized) mainWindow.once("show", () => mainWindow.maximize());
  mainWindow.on("focus", () => mainWindow.flashFrame(false));
  trackWindow(mainWindow);
  guardNavigation(mainWindow.webContents);
  trackZoom(mainWindow.webContents);
  attachContextMenu(mainWindow.webContents);
  mainWindow.on("close", (event) => {
    if (quitting || (process.platform !== "darwin" && !tray)) return;
    event.preventDefault();
    if (!mainWindow.isFullScreen()) return mainWindow.hide();
    mainWindow.once("leave-full-screen", () => mainWindow.hide());
    mainWindow.setFullScreen(false);
  });
  mainWindow.on("closed", () => {
    mainWindow = null;
  });
  mainWindow.loadURL(url);
}

function showMainWindow() {
  if (!mainWindow) return createMainWindow();
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function buildMenu() {
  const template = [];
  const checkItem = { label: "check for updates…", click: () => checkUpdates(true) };
  if (process.platform === "darwin") {
    template.push({
      role: "appMenu",
      submenu: [
        { role: "about" },
        checkItem,
        { type: "separator" },
        ...section(preferenceItems()),
        { role: "services" },
        { type: "separator" },
        { role: "hide" },
        { role: "hideOthers" },
        { role: "unhide" },
        { type: "separator" },
        { role: "quit" },
      ],
    });
  }
  template.push(
    {
      label: "Edit",
      submenu: [
        { role: "undo" },
        { role: "redo" },
        { type: "separator" },
        { role: "cut" },
        { role: "copy" },
        { role: "paste" },
        ...(process.platform === "darwin" ? [{ role: "pasteAndMatchStyle" }] : []),
        { role: "delete" },
        { role: "selectAll" },
        { type: "separator" },
        { label: "Find…", accelerator: "CmdOrCtrl+F", click: (item, win) => openFind(win) },
        { label: "Find Next", accelerator: "CmdOrCtrl+G", click: (item, win) => findAgain(win, true) },
        { label: "Find Previous", accelerator: "Shift+CmdOrCtrl+G", click: (item, win) => findAgain(win, false) },
      ],
    },
    {
      label: "View",
      submenu: [
        { role: "reload" },
        { role: "forceReload" },
        { role: "toggleDevTools" },
        { type: "separator" },
        { label: "Actual Size", accelerator: "CmdOrCtrl+0", click: (item, win) => changeZoom(win, 0) },
        { label: "Zoom In", accelerator: "CmdOrCtrl+Plus", click: (item, win) => changeZoom(win, 1) },
        { label: "Zoom In", accelerator: "CmdOrCtrl+=", visible: false, acceleratorWorksWhenHidden: true, click: (item, win) => changeZoom(win, 1) },
        { label: "Zoom Out", accelerator: "CmdOrCtrl+-", click: (item, win) => changeZoom(win, -1) },
        { type: "separator" },
        { role: "togglefullscreen" },
      ],
    },
    { role: "windowMenu" }
  );
  template.push({
    role: "help",
    submenu: process.platform === "darwin" ? helpItems() : [{ role: "about" }, checkItem, { type: "separator" }, ...helpItems()],
  });
  if (update) template.push({ label: "update available", submenu: [updateItem()] });
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function updateItem() {
  return update.ready
    ? { label: "restart to update to v" + update.version, click: installUpdate }
    : { label: "download v" + update.version, click: () => shell.openExternal(RELEASES_PAGE) };
}

function showUpdate(next) {
  if (update && update.version === next.version && update.ready === next.ready) return;
  update = next;
  refreshMenus();
  if (!Notification.isSupported()) return;
  const body = update.ready
    ? "chat™ v" + update.version + " is ready, click to restart"
    : "chat™ v" + update.version + " is available";
  const notice = new Notification({ title: "chat™", body });
  notice.on("click", update.ready ? installUpdate : () => shell.openExternal(RELEASES_PAGE));
  notice.show();
}

async function checkUpdates(manual) {
  let version;
  try {
    version = await checkForUpdate();
  } catch {
    if (manual) dialog.showMessageBox({ type: "warning", message: "couldn't check for updates", detail: "try again in a bit." });
    return;
  }
  if (version && !canAutoUpdate()) showUpdate({ version, ready: false });
  if (!manual) return;
  if (!version) dialog.showMessageBox({ message: "you're up to date", detail: "chat™ v" + app.getVersion() + " is the latest version." });
  else if (canAutoUpdate() && !(update && update.ready)) dialog.showMessageBox({ message: "downloading v" + version, detail: "you'll get a notification when it's ready to install." });
  else dialog.showMessageBox({ message: "v" + version + " is available", detail: update.ready ? "restart chat™ to install it." : "download it from the releases page." });
}

function announceUpdate() {
  if (canAutoUpdate()) startAutoUpdate((version) => showUpdate({ version, ready: true }));
  checkUpdates(false);
  setInterval(() => checkUpdates(false), UPDATE_INTERVAL);
}

if (process.env.CHATTM_USER_DATA) app.setPath("userData", process.env.CHATTM_USER_DATA);

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", (event, argv) => {
    showMainWindow();
    openDeepLink(linkFromArgv(argv));
  });
  app.on("open-url", (event, link) => {
    event.preventDefault();
    openDeepLink(link);
  });
  openDeepLink(linkFromArgv(process.argv));
  app.on("before-quit", () => {
    quitting = true;
  });

  if (process.platform === "win32") app.setAppUserModelId("app.chattm.desktop");

  app.whenReady().then(() => {
    app.userAgentFallback = app.userAgentFallback + " chattm-desktop/" + app.getVersion();
    setupSession();
    setupFind(TITLEBAR_HEIGHT + 4);
    app.setAboutPanelOptions({
      applicationName: "chat™",
      applicationVersion: app.getVersion(),
      website: ORIGIN,
      iconPath: ICON_FILE,
    });
    buildMenu();
    registerProtocol();
    scheduleUnmute();
    createTray();
    createMainWindow(pendingLink || undefined, !(tray && launchedHidden() && !pendingLink));
    announceUpdate();
    app.on("activate", showMainWindow);
  });

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });
}
