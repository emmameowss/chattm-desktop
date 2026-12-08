const fs = require("fs");
const os = require("os");
const path = require("path");
const { _electron: electron } = require("playwright-core");

const TIMEOUT = 30000;

async function main() {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), "chattm-smoke-"));
  const app = await electron.launch({
    args: [path.join(__dirname, "..")],
    env: { ...process.env, CHATTM_USER_DATA: userData },
  });
  try {
    const page = await app.firstWindow();
    await page.waitForURL(/\/__desktop\/login/, { timeout: TIMEOUT });
    await page.waitForFunction(
      () => {
        const signin = document.getElementById("screen-signin");
        const error = document.getElementById("desk-error");
        return (signin && !signin.hidden) || (error && !error.hidden);
      },
      null,
      { timeout: TIMEOUT }
    );
    const error = await page.$eval("#desk-error", (el) => (el.hidden ? "" : el.textContent));
    if (error) throw new Error("login screen shows an error: " + error);
    if (await page.$eval("#signin-identifier", (el) => el.disabled)) throw new Error("sign-in form is disabled");
    if (!(await page.evaluate(() => !!window.Clerk))) throw new Error("clerk didn't load");
    console.log("ok: login screen mounted and clerk loaded");
  } finally {
    await app.close();
    fs.rmSync(userData, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error("smoke test failed:", err.message);
  process.exit(1);
});
