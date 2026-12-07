const HOST = process.argv.includes("--beta") ? "beta.chattm.app" : "chattm.app";
const ORIGIN = "https://" + HOST;
const DESKTOP_PREFIX = ORIGIN + "/__desktop/";
const RELEASES_API = "https://api.github.com/repos/emmameowss/chattm-desktop/releases/latest";
const RELEASES_PAGE = "https://github.com/emmameowss/chattm-desktop/releases/latest";

module.exports = { HOST, ORIGIN, DESKTOP_PREFIX, RELEASES_API, RELEASES_PAGE };
