const fs = require("fs");
const path = require("path");
const { pathToFileURL } = require("url");
const { app, BrowserWindow, Menu, Notification, ipcMain, session, shell } = require("electron");
const { HOST, ORIGIN, DESKTOP_PREFIX, RELEASES_PAGE } = require("./config");
const { loadBounds, trackWindow } = require("./window-state");
const { checkForUpdate } = require("./updates");

const LOGIN_URL = DESKTOP_PREFIX + "login";
const OAUTH_URL = DESKTOP_PREFIX + "oauth";
const OAUTH_DONE_URL = DESKTOP_PREFIX + "oauth-done";
const CLERK_ORIGIN = "https://clerk." + HOST;
const OFFLINE_FILE = path.join(__dirname, "offline.html");
const OFFLINE_URL = pathToFileURL(OFFLINE_FILE).href;
const ALLOWED_PERMISSIONS = new Set(["notifications", "clipboard-read", "clipboard-sanitized-write", "fullscreen"]);
const OAUTH_HOSTS = ["github.com", "hackclub.com"];
const TITLEBAR_HEIGHT = 38;

let mainWindow = null;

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

function openExternal(url) {
  if (/^https?:\/\//.test(url)) shell.openExternal(url);
}

async function hasSession() {
  const cookies = await session.defaultSession.cookies.get({ url: ORIGIN, name: "session" });
  return cookies.length > 0;
}

function readLoginBundle(titlebar) {
  const dir = path.join(__dirname, "login");
  return {
    html: fs.readFileSync(path.join(dir, "login.html"), "utf8"),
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
    openExternal(url);
    return { action: "deny" };
  });
  contents.on("did-fail-load", (event, errorCode, description, validatedURL, isMainFrame) => {
    if (!isMainFrame || errorCode === -3 || errorCode === -20) return;
    mainWindow.loadFile(OFFLINE_FILE, { query: { retry: ORIGIN + "/" } });
  });
}

function createMainWindow() {
  const bounds = loadBounds();
  mainWindow = new BrowserWindow({
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
    minWidth: 420,
    minHeight: 480,
    title: "chat™",
    backgroundColor: "#0e0e0e",
    icon: path.join(__dirname, "..", "build", "icon.png"),
    ...titleBarOptions(),
    webPreferences: webPreferences(),
  });
  if (bounds.maximized) mainWindow.maximize();
  trackWindow(mainWindow);
  guardNavigation(mainWindow.webContents);
  mainWindow.on("closed", () => {
    mainWindow = null;
  });
  mainWindow.loadURL(ORIGIN + "/");
}

function buildMenu(update) {
  const template = [];
  if (process.platform === "darwin") template.push({ role: "appMenu" });
  template.push({ role: "editMenu" }, { role: "viewMenu" }, { role: "windowMenu" });
  if (update) {
    template.push({
      label: "update available",
      submenu: [{ label: "download v" + update, click: () => shell.openExternal(RELEASES_PAGE) }],
    });
  }
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

async function announceUpdate() {
  const update = await checkForUpdate();
  if (!update) return;
  buildMenu(update);
  if (!Notification.isSupported()) return;
  const notice = new Notification({ title: "chat™", body: "chat™ v" + update + " is available" });
  notice.on("click", () => shell.openExternal(RELEASES_PAGE));
  notice.show();
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (!mainWindow) return createMainWindow();
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });

  app.whenReady().then(() => {
    app.userAgentFallback = app.userAgentFallback + " chattm-desktop/" + app.getVersion();
    setupSession();
    buildMenu(null);
    createMainWindow();
    announceUpdate();
    app.on("activate", () => {
      if (!mainWindow) createMainWindow();
    });
  });

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });
}
