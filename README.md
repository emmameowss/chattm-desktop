# chat™ desktop

[chat™](https://chattm.app) in a desktop app, for basically all platforms. 

## Download

Get the latest build from [Releases](https://github.com/emmameowss/chattm-desktop/releases/latest).

The builds aren't signed because I'm not rich, so you'll be warned on the first launch, especially if on macOS:

- **macOS:** right-click chat™ in Applications and choose Open, or run `xattr -dr com.apple.quarantine "/Applications/chat™.app"`.
- **Windows:** on the SmartScreen prompt, choose More info → Run anyway.
- **Linux:** `chmod +x chattm-*.AppImage` and run it, or install the `.deb`.

The app checks for new releases at launch and adds an "update available" menu when there is one.

## Development

```bash
npm install
npm start
npm test         # checks the sign-in screen still loads against the live site
```

Signing in happens on the app's own screens under `https://chattm.app/__desktop/`. Everything else is the website.

## Releasing

1. Bump `version` in `package.json` on `main`.
2. Tag and push: `git tag v0.1.0 && git push origin v0.1.0`.
3. The release workflow builds every platform and attaches the files to a GitHub Release.
