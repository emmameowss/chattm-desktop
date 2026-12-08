const path = require("path");
const { WebContentsView, ipcMain } = require("electron");

const WIDTH = 320;
const HEIGHT = 40;
const MARGIN = 12;

const bars = new Map();
let top = MARGIN;

function barFor(win) {
  return [...bars.values()].find((bar) => bar.win === win);
}

function layout({ win, view }) {
  const { width } = win.getContentBounds();
  view.setBounds({ x: Math.max(0, width - WIDTH - MARGIN), y: top, width: Math.min(WIDTH, width), height: HEIGHT });
}

function close(win) {
  const bar = barFor(win);
  if (!bar || !bar.view.getVisible()) return;
  bar.view.setVisible(false);
  win.webContents.stopFindInPage("keepSelection");
  win.webContents.focus();
}

async function create(win) {
  const view = new WebContentsView({
    webPreferences: {
      preload: path.join(__dirname, "find", "preload.js"),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  const bar = { win, view, query: "" };
  const id = view.webContents.id;
  bars.set(id, bar);
  view.setBackgroundColor("#00000000");
  view.setVisible(false);
  win.contentView.addChildView(view);
  layout(bar);
  win.on("resize", () => layout(bar));
  win.webContents.on("found-in-page", (event, result) => {
    if (!view.webContents.isDestroyed()) view.webContents.send("find:result", result);
  });
  win.webContents.on("did-navigate", () => close(win));
  win.on("closed", () => {
    bars.delete(id);
    view.webContents.close();
  });
  await view.webContents.loadFile(path.join(__dirname, "find", "find.html"));
  return bar;
}

async function openFind(win) {
  if (!win) return;
  const bar = barFor(win) || (await create(win));
  bar.view.setVisible(true);
  bar.view.webContents.focus();
  bar.view.webContents.send("find:open");
}

function findAgain(win, forward) {
  if (!win) return;
  const bar = barFor(win);
  if (!bar || !bar.query) return openFind(win);
  win.webContents.findInPage(bar.query, { findNext: false, forward });
}

function setupFind(offset) {
  top = offset;
  ipcMain.on("find:query", (event, text, options) => {
    const bar = bars.get(event.sender.id);
    if (!bar || typeof text !== "string") return;
    bar.query = text;
    if (!text) return bar.win.webContents.stopFindInPage("clearSelection");
    bar.win.webContents.findInPage(text, { findNext: !!options?.findNext, forward: options?.forward !== false });
  });
  ipcMain.on("find:close", (event) => {
    const bar = bars.get(event.sender.id);
    if (bar) close(bar.win);
  });
}

module.exports = { setupFind, openFind, findAgain };
