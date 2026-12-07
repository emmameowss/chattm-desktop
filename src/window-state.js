const fs = require("fs");
const path = require("path");
const { app, screen } = require("electron");

const DEFAULT_BOUNDS = { width: 1200, height: 800 };

function statePath() {
  return path.join(app.getPath("userData"), "window.json");
}

function visible(bounds) {
  return screen.getAllDisplays().some(({ workArea }) =>
    bounds.x < workArea.x + workArea.width &&
    bounds.x + bounds.width > workArea.x &&
    bounds.y < workArea.y + workArea.height &&
    bounds.y + bounds.height > workArea.y
  );
}

function loadBounds() {
  try {
    const saved = JSON.parse(fs.readFileSync(statePath(), "utf8"));
    if (!(saved.width > 0 && saved.height > 0)) return { ...DEFAULT_BOUNDS };
    if (typeof saved.x === "number" && typeof saved.y === "number" && visible(saved)) {
      return { x: saved.x, y: saved.y, width: saved.width, height: saved.height, maximized: !!saved.maximized };
    }
    return { width: saved.width, height: saved.height, maximized: !!saved.maximized };
  } catch {
    return { ...DEFAULT_BOUNDS };
  }
}

function trackWindow(win) {
  let timer = null;
  const save = () => {
    clearTimeout(timer);
    if (win.isDestroyed()) return;
    const bounds = win.getNormalBounds();
    try {
      fs.writeFileSync(statePath(), JSON.stringify({ ...bounds, maximized: win.isMaximized() }));
    } catch {}
  };
  const later = () => {
    clearTimeout(timer);
    timer = setTimeout(save, 500);
  };
  win.on("resize", later);
  win.on("move", later);
  win.on("close", save);
}

module.exports = { loadBounds, trackWindow };
