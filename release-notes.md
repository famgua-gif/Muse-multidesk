### The bug

1.0.10 filled a region for every account that had none. It also filled accounts
where the user had deliberately saved `direct` by hand. The result: choosing
"Tanpa proxy — pakai IP sendiri" in Edit → Region looked accepted, then the next
open came back with a country and a proxy anyway. The choice was being reset.

### What changed

- `store.needsExit` returns `false` when the user made the choice (`regionPicked`).
  Only a real gap — no region at all, or `direct` that nobody picked — is filled.
- `store.fillMissingRegions` still swaps a country that measures dead, but never
  touches an account the user configured.
- `main.applyProxy` — no-proxy sessions now call `ses.setProxy({ mode: 'direct' })`
  instead of `mode: 'system'`. "Pakai IP sendiri" means the machine's real
  connection, not whatever proxy the OS happens to have configured.
- `accounts:add` records whether the region came from the user or from the picker.
  A country you chose is pinned. A country the picker chose stays replaceable.
- Renderer: the `direct` option is selectable again, labelled
  `Tanpa proxy — pakai IP sendiri`, with a hint saying the choice is respected.
- Status line and list row tell the two cases apart — `tanpa proxy · IP asli
  (dipilih)` when you picked it, the warning variant only when the exit failed.
- `test/store-region.test.js` — 21 cases, including user-picked no-proxy is
  respected, untouched `direct` still gets an exit, manual proxy untouched.

### Installer

Unsigned build. SmartScreen will warn on first run.

- `Muse-Multidesk-Setup-1.0.11.exe` — installs per user into `%LOCALAPPDATA%\Programs\Muse Multidesk`
- `Muse-Multidesk-Portable-1.0.11.exe` — no install

Verified: installed asar carries `regionTouched(acc)`, `regionPicked: acc`,
`mode: 'direct'`, `picked: !auto`; `npm run selftest` green (localproxy 4 +
regions 12 + store 21).
