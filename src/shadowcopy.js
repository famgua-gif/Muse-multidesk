'use strict';
// Read-only access to files a running process keeps open with no sharing.
// A Chromium browser (and any Electron app) holds its cookie store exclusively
// while running, so a plain copy fails with EBUSY. Windows keeps a consistent
// kernel snapshot of the volume; take one, read out of it, delete it again.
// Costs a couple of seconds and touches nothing live.

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { spawnSync } = require('child_process');

const LOCKED = new Set(['EBUSY', 'EPERM', 'EACCES', 'ETXTBSY']);

function powershell(script, timeout = 40000) {
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8',
    windowsHide: true,
    timeout,
  });
  return { out: String(r.stdout || '').trim(), err: String(r.stderr || '').trim(), code: r.status };
}

class ShadowReader {
  constructor() {
    this.ids = [];
    this.volumes = [];
    this.opened = false;
  }

  open(volume = 'C:\\') {
    if (this.opened) return this.volumes;
    this.opened = true;
    const script = [
      `$r = Invoke-CimMethod -ClassName Win32_ShadowCopy -MethodName Create -Arguments @{Volume='${volume}'; Context='ClientAccessible'};`,
      'if ($r.ReturnValue -ne 0) { Write-Output "FAIL"; exit 0 }',
      'Write-Output ("ID " + $r.ShadowID)',
      '$txt = (vssadmin list shadows 2>&1 | Out-String)',
      'foreach ($l in ($txt -split "`r?`n")) {',
      "  $i = $l.IndexOf('Shadow Copy Volume:');",
      '  if ($i -ge 0) { Write-Output ("VOL " + $l.Substring($i + 20).Trim()) }',
      '}',
    ].join('\n');
    const res = powershell(script);
    if (process.env.MUSE_DEBUG) console.log('[shadow]', JSON.stringify(res).slice(0, 400));
    for (const line of res.out.split(/\r?\n/)) {
      if (line.startsWith('ID ')) this.ids.push(line.slice(3).trim());
      else if (line.startsWith('VOL ')) this.volumes.push(line.slice(4).trim());
    }
    return this.volumes;
  }

  async read(from, to) {
    const root = path.parse(from).root;
    const rel = from.slice(root.length);
    const vols = this.open(root);
    for (const vol of vols.slice().reverse()) {
      try {
        const buf = await fsp.readFile(`${vol}\\${rel}`);
        await fsp.mkdir(path.dirname(to), { recursive: true });
        await fsp.writeFile(to, buf);
        return true;
      } catch (e) {
        if (process.env.MUSE_DEBUG) console.log('[shadow] miss', e.code, `${vol}\\${rel}`.slice(0, 150));
      }
    }
    return false;
  }

  dispose() {
    for (const id of this.ids) {
      try {
        powershell(`vssadmin delete shadows /shadow=${id} /quiet`, 20000);
      } catch {}
    }
    this.ids = [];
    this.volumes = [];
    this.opened = false;
  }
}

// Copy one file, falling back to the shadow snapshot when the source is locked.
async function copyFile(from, to, shadows) {
  try {
    await fsp.copyFile(from, to);
    return true;
  } catch (e) {
    if (LOCKED.has(e.code)) {
      if (shadows && (await shadows.read(from, to))) return true;
      const err = new Error('file is in use');
      err.code = 'LOCKED';
      err.file = from;
      throw err;
    }
    if (e.code === 'ENOENT') return false;
    throw e;
  }
}

module.exports = { ShadowReader, copyFile, powershell, LOCKED };
