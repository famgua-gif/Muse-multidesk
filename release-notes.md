### Auto update

This build looks after itself. Eight seconds after it opens it asks GitHub
whether a newer release exists. If one does, a strip appears above the toolbar
with the version number and a **Download** button. When the download finishes
the button turns into **Restart**, and the new version is installed by the
normal Windows installer — same folder, same accounts, same cookies.

**This is the first version that can update itself.** 1.0.11 has no update code
in it, so it will never offer anything. Install 1.0.12 once by hand; from then on
it upgrades on its own.

### What it does

- Checks 8 seconds after launch, then every 6 hours while the app stays open.
- Never downloads on its own. The bytes only move when you press **Download**.
- **Later** hides the strip for that version until the next launch.
- A failed check — offline, GitHub down, rate limited — hides itself. It does
  not pop a dialog and it does not spin.
- `autoInstallOnAppQuit` is on: a downloaded update also installs if you just
  close the app normally.

### Two builds that do not update

- `Muse-Multidesk-Portable-1.0.12.exe` — runs from a temp folder, nothing to
  replace. It reports "unsupported" silently and never checks again.
- `npm start` in a dev checkout — no `app-update.yml`, same silent path.

### Files

- `src/updater.js` — the whole feed: states `idle | checking | available |
  downloading | ready | current | error | unsupported`, IPC `update:state |
  check | download | install`, and a single `update:state` broadcast.
- `main.js` — instantiates it after `registerIpc()`, broadcasts to every window,
  stops the timers on `before-quit`.
- `preload.js` — `updateState`, `updateCheck`, `updateDownload`, `updateInstall`,
  `onUpdate`.
- `renderer/` — the strip, its styles, and the state renderer.

### Installer

Unsigned build. SmartScreen will warn on first run.

- `Muse-Multidesk-Setup-1.0.12.exe` — installs per user into `%LOCALAPPDATA%\Programs\Muse Multidesk`
- `Muse-Multidesk-Portable-1.0.12.exe` — no install, no auto update
- `latest.yml` + `.blockmap` — what the updater reads. Both must stay on the release.
