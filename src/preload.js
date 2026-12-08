const { contextBridge, ipcRenderer, webFrame } = require("electron");

async function mountLogin() {
  const bundle = await ipcRenderer.invoke("desktop:login-bundle");
  if (!bundle) return;
  const head = document.head || document.documentElement.appendChild(document.createElement("head"));
  const body = document.body || document.documentElement.appendChild(document.createElement("body"));
  head.innerHTML = "";
  const meta = document.createElement("meta");
  meta.name = "viewport";
  meta.content = "width=device-width, initial-scale=1";
  const fonts = document.createElement("link");
  fonts.rel = "stylesheet";
  fonts.href = "https://fonts.googleapis.com/css2?family=DM+Mono:wght@400;500&family=DM+Sans:wght@400;500&display=swap";
  const style = document.createElement("style");
  style.textContent = bundle.css;
  head.append(meta, fonts, style);
  document.title = "chat™";
  body.className = "";
  body.innerHTML = bundle.html;
  if (bundle.titlebar) {
    document.documentElement.classList.add("desktop");
    const bar = document.createElement("div");
    bar.className = "desk-titlebar";
    body.prepend(bar);
  }
  await webFrame.executeJavaScript(
    "window.DESKTOP = Object.freeze(" + JSON.stringify({ version: bundle.version, origin: bundle.origin }) + ");\n" + bundle.js
  );
}

ipcRenderer.on("desktop:oauth-cancelled", () => {
  webFrame.executeJavaScript('window.dispatchEvent(new CustomEvent("desktop-oauth-cancelled"))');
});

if (location.pathname.startsWith("/__desktop/")) {
  window.addEventListener("DOMContentLoaded", mountLogin);
} else {
  contextBridge.exposeInMainWorld("chattmDesktop", {
    setBadge: (count) => ipcRenderer.send("desktop:badge", count),
  });
}
