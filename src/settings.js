const fs = require("fs");
const path = require("path");
const { app } = require("electron");

let cache = null;

function settingsPath() {
  return path.join(app.getPath("userData"), "settings.json");
}

function load() {
  if (cache) return cache;
  try {
    cache = JSON.parse(fs.readFileSync(settingsPath(), "utf8"));
  } catch {}
  if (!cache || typeof cache !== "object") cache = {};
  return cache;
}

function get(key, fallback) {
  const value = load()[key];
  return value === undefined ? fallback : value;
}

function set(key, value) {
  load()[key] = value;
  try {
    fs.writeFileSync(settingsPath(), JSON.stringify(cache));
  } catch {}
}

module.exports = { get, set };
