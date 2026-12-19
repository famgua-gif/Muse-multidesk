# Muse Multidesk

Multi-account `muse.ai` desktop launcher. Sign up, sign in and keep several accounts open side by side — **every account runs in its own isolated Chromium session** with its own proxy.

Windows/Linux/macOS port of the `muse-launcher` Android app. Electron shell, no framework, no telemetry, no third-party service.

## Preview GUI

### Akun
![Akun](docs/preview/akun.png)

### Ruang AI
![Ruang AI](docs/preview/ruang-ai.png)

### Pusat Unduhan
![Pusat Unduhan](docs/preview/unduhan.png)

## Bukan VPN / Not a VPN

No traffic is tunnelled. Nothing is routed through a server we own, nothing is encrypted for you, no account is shared, no IP is hidden by this app.

It is a **session isolator plus a proxy client**. If you point an account at a proxy (Clash, your own SOCKS5, a VPS), that proxy does the routing — the app only hands Chromium a `proxyRules` string and passes the username/password at the proxy auth callback. Point it at nothing and it goes out on your normal connection.

## Kenapa pakai ini

- **Akun terpisah, bersih.** Satu akun = satu profil browser. Cookie, localStorage, IndexedDB, cache, login session — semuanya kepisah. Login akun A nggak pernah bocor ke akun B, dan nggak perlu logout-login.
- **Proxy per akun.** Akun kerja lewat Clash port 7890, akun kedua lewat SOCKS5 lain, akun ketiga direct. Semua jalan bersamaan di satu jendela.
- **Kredensial proxy terenkripsi.** Password proxy disimpan lewat Windows DPAPI (`safeStorage`), bukan plaintext di JSON. Chromium cuma dapat host:port.
- **Proxy dites dulu, bukan ditebak.** Tombol Test nembak request beneran lewat sesi akun itu dan balikin latency, protokol, exit IP, negara.
- **Scan Clash sekali klik.** Nyisir 127.0.0.1:7890–7899, bedain HTTP vs SOCKS5, chip hasilnya langsung ngisi field.
- **Satu klik per akun.** Tiap akun bisa punya shortcut `.lnk` sendiri: dobel klik → langsung masuk akun itu, fullscreen kalau mau.
- **Ruang AI + pusat unduhan.** Ngobrol bareng peserta AI pakai `@Nama` / `@semua` (termasuk ikut nimbrung sebagai manusia), dan kelola unduhan media lintas akun dari satu tempat.
- **Login lewat browser asli.** Sign-in Google/OAuth di akun Muse maupun peserta Ruang AI dibuka di Brave/Chrome yang sudah login; sesinya disalin otomatis balik ke partisi aplikasi.
- **Tanpa cloud.** Semua data di `%APPDATA%\muse-launcher-desktop`. Nggak ada telemetry, nggak ada akun pihak ketiga, nggak ada server.

## Install (pengguna biasa)

Download dari [Releases](../../releases), ada dua bentuk:

| File | Cara pakai |
|---|---|
| `Muse-Multidesk-Setup-1.1.1.exe` | Installer. Dobel klik → pilih folder kalau mau → install → shortcut muncul di Desktop + Start Menu. Bisa di-uninstall lewat *Add or remove programs*. |
| `Muse-Multidesk-Portable-1.1.1.exe` | Portable. Dobel klik langsung jalan, nggak install apa-apa, nggak ada entri registry. Cocok buat flashdisk. |

Nggak perlu Node.js, nggak perlu `npm install` — Electron udah dibundel di dalamnya.

Catatan: file belum ditandatangani (code signing certificate), jadi Windows SmartScreen bisa munculin *"Windows protected your PC"* pada run pertama. Klik **More info → Run anyway**. Itu peringatan "publisher belum dikenal", bukan deteksi virus.

## Run from source (development)

```powershell
npm install
npm start
```

`npm test` runs the store/proxy unit tests (no Electron needed).

## Build the exe yourself

```powershell
npm install
npm run dist
```

Output di `dist/`:

- `Muse-Multidesk-Setup-<version>.exe` — NSIS installer, x64
- `Muse-Multidesk-Portable-<version>.exe` — portable single file
- `win-unpacked/` — folder mentah, buat debug

Butuh `electron-builder` (sudah ada di `devDependencies`) dan koneksi internet sekali buat narik cache NSIS. Nggak perlu code signing; build jalan tanpa sertifikat, hasilnya cuma kehilangan reputasi publisher.

## What it does

- **Isolation** — one persistent session per account (`persist:acc_<id>`). Cookies, localStorage and IndexedDB never mix; login survives restarts.
- **Per-account proxy** — `http` / `https` / `socks5`, credentials inline (`socks5://user:pass@host:1080`). Passwords are encrypted at rest with Windows DPAPI through `safeStorage`; Chromium gets only the `rules` string and credentials are injected at the proxy auth callback.
- **Proxy test** — real request through the account session, shows latency, protocol, exit IP and country. Run before you save.
- **Clash scan** — scans `127.0.0.1:7890–7899`, detects HTTP vs SOCKS5 per port, one click to fill.
- **Avatars** — 1–2 chars, emoji, or PNG/JPG/WebP/SVG up to 512 KB (stored as data URL).
- **Search** by name or tag, dark/light/system theme synced to the page (`prefers-color-scheme`).
- **Fullscreen**, reload, per-account desktop shortcut (`.lnk` → opens that account directly).
- **Downloads** — `will-download` routed to a configurable folder, collisions auto-renamed, never overwrites.
- **UA cleanup** — `Electron/…` stripped so the site sees a normal Chrome UA.
- **CLI** — `muse-launcher.exe --account=2 --fullscreen`.

## What is not ported

Nowhere near feature parity with the Android app. Deliberately skipped:

- Merged Sessions / Workgroup (cross-account auto-switch, streamed media continuation) — the Android version itself calls it beta.
- Auto-approve assistant (L0–L3), cross-account task board, CN/EN i18n, account drag-reorder, in-app GitHub updater, adb-style automation API.

## Files

```
main.js               window, IPC, proxy apply/auth, downloads, shortcuts
preload.js            contextBridge surface
src/store.js          accounts.json, DPAPI encrypt/decrypt, ids, settings
src/proxy.js          proxy string -> proxyRules + credentials
renderer/             sidebar, config modal, webview host
test/store.test.js    8 assertions, node:test
```

Data lives in `%APPDATA%/muse-launcher-desktop/accounts.json`. Delete a folder named `Partitions/` next to it to wipe all isolated profiles.

## License

MIT — lihat [LICENSE](LICENSE). Pakai, ubah, jual, fork, bebas. Nggak ada warranty.

Unofficial personal tool, unrelated to muse.ai.
