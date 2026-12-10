<div align="center">

<img src="icons/icon.128.png" width="88" height="88" alt="Blacklist icon">

<h1>Blacklist</h1>

**Block distractions. Take back your time.**

A lightweight website blocker for Chromium browsers.<br>Stay focused with a simple blocklist and a deliberate unblocking flow.

[![DOWNLOAD EXTENSION](https://img.shields.io/badge/DOWNLOAD%20EXTENSION-dc2626?style=for-the-badge)](https://github.com/lgg/Blacklist/releases/latest)

[![Version v2.0.4](https://img.shields.io/badge/version-v2.0.4-dc2626)](package.json)
[![License MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
![Manifest V3](https://img.shields.io/badge/manifest-V3-555)
![Platform Chromium](https://img.shields.io/badge/platform-Chromium-555)

[Website](https://lgg.github.io/Blacklist/) · [Features](#features) · [Installation](#installation) · [Development](#development) · [Looking for more features?](#looking-for-more-features)

</div>

---

Blacklist is a simple, standalone website blocker designed to reduce distractions and procrastination without replacing your browser's new tab page.

## Features

- Block a website from the extension's toolbar popup.
- Redirect blocked main-frame navigations to a local, dark-themed block page with motivational messages.
- Unlist a website from the blocked page after a cancellable 10-second countdown and return to the intercepted HTTP(S) URL (the browser may omit the original fragment).
- Keep the blocklist in persistent browser rules, without storing a separate browsing history. Existing lists are migrated automatically in a normal window.

Enable **Allow in Incognito** on the extension's details page to use Blacklist in private windows; the blocklist is shared. Blacklist does not maintain a separate history of visited URLs. Chromium limits independent dynamic regex rules to 1,000. New lists cannot exceed that limit. Larger lists from previous versions are preserved and remain blocked; remove entries or clear the list in a normal window until the list fits within the limit.

Blocking a host also blocks its subdomains. Leading `www.` labels are normalized for multi-label domains; other subdomains are kept distinct. Unlisting removes all entries that match the blocked host. Clearing the entire list requires confirmation.

Blacklist is intentionally minimal. It blocks website navigations rather than individual ads or network requests.

### How to use

1. Visit a distracting website.
2. Open the Blacklist toolbar popup and select **Blacklist this site**.
3. To remove the site from the blocklist, visit it again and select **Unlist this site** on the blocked page. Wait for the countdown to finish, or cancel it to keep the site blocked.

To disable blocking entirely, toggle off Blacklist on your browser's extensions page.

## Installation

### Install from a release (recommended)

1. Open [GitHub Releases](https://github.com/lgg/Blacklist/releases/latest) and download the `blacklist-v*.zip` asset (not the source code archive).
2. Extract the ZIP to a permanent folder.
3. Open `chrome://extensions` (or your Chromium browser's extensions page), enable **Developer mode**, and select **Load unpacked**.
4. Select the extracted folder containing `manifest.json`.

No Git, Node.js or local build is required. The same ZIP works across desktop operating systems with Chromium 120 or newer. To update, replace the files in the same folder and reload the extension; keep the folder path unchanged to retain local extension data.

### Build from source

Install Git and Node.js 22 or newer (with npm), then build the extension from source:

```sh
git clone https://github.com/lgg/Blacklist.git
cd Blacklist
npm ci
npm run build
```

1. Open `chrome://extensions` (or your Chromium browser's extensions page).
2. Enable **Developer mode**.
3. Select **Load unpacked** and choose the generated `build/` directory.

To update an unpacked installation, rebuild in the same directory and reload the extension on the extensions page.

The version badge refers to the source version. GitHub Releases provide prebuilt ZIP packages; this is not a Chrome Web Store listing.

## Looking for more features?

[**Start Tab**](https://github.com/lgg/start-tab-chromium) is our more feature-rich Chromium extension, combining website blocking with optional productivity tools.

It already offers:

- A dedicated settings page for managing blocked sites.
- JSON backup and restore, including the blocklist.
- Focus statistics, blocked attempts, avoided visits and estimated time saved.
- A customizable new tab dashboard with 16 widget types, themes and layout editing.
- A **blocker-only build** that keeps your browser's existing new tab page.

If you want advanced website blocking without a custom new tab, follow the [blocker-only build instructions](https://github.com/lgg/start-tab-chromium#build-variants).

Advanced feature development is tracked in [Start Tab's issue tracker](https://github.com/lgg/start-tab-chromium/issues). Blacklist remains the lightweight standalone alternative.

## Development

The original Blacklist extension dates back to 2012. This fork was modernized in 2026 using Manifest V3, TypeScript, esbuild and the `declarativeNetRequest` API, without jQuery or Bootstrap.

```sh
npm ci
npm run build      # Build into build/
npm run watch      # Rebuild on code and static asset changes
npm run typecheck  # TypeScript checks
npm test           # Unit and build/watch regression tests
# With Chromium installed and CHROMIUM pointing to its executable
# (use Chrome for Testing 145+ for the DevTools installation API):
npm run test:browser
```

To package the extension for distribution, zip the contents of `build/`. The [release workflow](.github/workflows/release.yml) checks types, runs unit and real-browser integration tests, builds the extension and publishes a versioned ZIP to GitHub Releases. New release versions are taken from `package.json` and must match the extension manifest. Pull requests are validated before merging; only master publishes releases.

### Project layout

```
src/
  manifest.json          Manifest V3 configuration
  service-worker.ts      Background service worker
  lib/blocklist.ts       Persistent dynamic rules and legacy migration
  lib/messages.ts        Typed messaging helpers
  popup/                 Toolbar popup
  blocked/               Block page and unlist countdown
icons/                   Extension icons
docs/                    Static GitHub Pages site
tests/                   Unit and browser integration tests
build.mjs                esbuild build script
```

### Project website

The [project website](https://lgg.github.io/Blacklist/) lives in `docs/` on `master`. In repository **Settings → Pages**, choose **Deploy from a branch**, `master`, and `/docs`, then save. A separate `gh-pages` branch and a deployment npm package are not needed.

## License

[MIT](LICENSE). Based on the original [rahulgi/Blacklist](https://github.com/rahulgi/Blacklist).
