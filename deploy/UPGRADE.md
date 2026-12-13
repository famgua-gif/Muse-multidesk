# Upgrade tanpa kehilangan data

Data akun tidak disimpan di folder program. Ia disimpan di folder terpisah, dan
folder itu tidak pernah disentuh oleh installer.

```
%APPDATA%\muse-launcher-desktop\
```

`main.js` baris 15 memaksa lokasi itu, bukan lokasi bawaan Electron:

```js
app.setPath('userData', path.join(app.getPath('appData'), 'muse-launcher-desktop'));
```

Artinya pindah versi, pindah folder pemasangan, atau ganti dari portable ke
installer — isinya tetap sama.

---

## 1. Isi folder data, dan mana yang penting

| item | isi | kalau hilang |
|---|---|---|
| `accounts.json` | daftar akun: nama, region, partition, exit pilihan | semua akun hilang dari daftar |
| `Partitions\` | cookie + login muse per akun | akun ada tapi harus login ulang |
| `proxypool.json` | cache exit gratis yang sudah dicek | lambat sekali di jalan pertama |
| `proxies.txt` | seed buatanmu sendiri | seed hilang, isi ulang manual |
| `subs.txt` | cache config langganan (≈1 MB) | tarik ulang, ±1 menit |
| `core\` | log + PID core sing-box | tidak masalah |
| `Cache`, `GPUCache`, `Code Cache` | cache render | tidak masalah |

Inti yang wajib: **`accounts.json`** dan **`Partitions\`**. Dua itu yang membuat
kamu tidak perlu login ulang.

Catatan soal `accounts.json`: password akun dienkripsi dengan DPAPI lewat
`safeStorage`, jadi file itu hanya bisa dibaca oleh user Windows yang sama di
mesin yang sama. Menyalinnya ke komputer lain tidak membuka apa pun — bukan
salinan yang bisa dipakai di tempat lain.

---

## 2. Backup dulu, 2 detik

```powershell
$src = "$env:APPDATA\muse-launcher-desktop"
$dst = "$env:USERPROFILE\Desktop\muse-backup-$(Get-Date -Format yyyyMMdd-HHmm)"
New-Item -ItemType Directory -Path $dst | Out-Null
Copy-Item "$src\accounts.json","$src\proxypool.json","$src\subs.txt" -Destination $dst -ErrorAction SilentlyContinue
Copy-Item "$src\proxies.txt" -Destination $dst -ErrorAction SilentlyContinue
Copy-Item "$src\Partitions" -Destination $dst -Recurse -ErrorAction SilentlyContinue
Get-ChildItem $dst | Select-Object Name, Length
```

Kalau hanya ingin ringan, cukup `accounts.json` + `Partitions`. Ukuran total
`Partitions` biasanya puluhan MB.

---

## 3. Tutup aplikasi

```powershell
Get-Process | Where-Object { $_.ProcessName -match 'Muse|sing-box' } | Select-Object ProcessName, Id
Stop-Process -Name 'Muse Multidesk' -Force -ErrorAction SilentlyContinue
```

Kalau ada `sing-box.exe` yang tertinggal, matikan juga. Aplikasi menutupnya saat
keluar normal, tapi kalau ia di-kill paksa, core bisa tertinggal dan port
lokal masih terpakai saat versi baru jalan.

---

## 4. Jalankan installer 1.0.4

| kondisi sekarang | langkah |
|---|---|
| sudah pernah pakai installer | jalankan `Muse-Multidesk-Setup-1.0.4.exe`, **pilih folder yang sama** saat diminta. Jangan uninstall dulu. |
| selama ini pakai portable | jalankan `Muse-Multidesk-Setup-1.0.4.exe` seperti biasa, atau tetap pakai `Muse-Multidesk-Portable-1.0.4.exe` |
| selama ini jalankan dari source (`npm start`) | tidak perlu installer, cukup `git pull` lalu `npm start` |

Data tidak disentuh di ketiga jalur. Installer NSIS di build ini **tidak**
memakai `deleteAppDataOnUninstall`, jadi bahkan uninstall pun tidak menghapus
`%APPDATA%\muse-launcher-desktop`.

Kalau lupa folder pemasangan sebelumnya:

```powershell
Get-ChildItem "$env:LOCALAPPDATA\Programs" -Directory | Where-Object { $_.Name -match 'Muse' }
```

---

## 5. Setelah terpasang, cek tiga hal

1. Buka aplikasi. Daftar akun harus utuh.
2. Buka satu akun. Kalau masih di halaman login, berarti `Partitions` tidak
   terbawa — login sekali lagi, datanya tetap aman.
3. Klik **Connect**. Di 1.0.4 halaman koneksi muse muncul sebagai jendela kecil
   di dalam aplikasi, bukan di Chrome.

Versi terpasang bisa dilihat tanpa membuka aplikasi:

```powershell
(Get-Item "$env:LOCALAPPDATA\Programs\Muse Multidesk\Muse Multidesk.exe").VersionInfo.ProductVersion
```

---

## Kalau ada yang salah

**Daftar akun kosong setelah update.** Tutup aplikasi, lalu salin balik:

```powershell
Copy-Item "$env:USERPROFILE\Desktop\muse-backup-*\accounts.json" "$env:APPDATA\muse-launcher-desktop\" -Force
```

**Muncul dua ikon di Start Menu.** Dua folder pemasangan berbeda. Hapus yang
lama lewat *Apps & features*, atau jalankan installer sekali lagi dan pilih
folder yang sama dengan sebelumnya.

**Semua akun minta login ulang.** `Partitions` terhapus atau profilnya dibuat
ulang. Login sekali per akun; setelah itu cookie tersimpan lagi di tempat yang
sama.

**Tidak bisa kembali ke versi lama setelah update.** Installer 1.0.3 dan 1.0.4
ada di halaman Release. Data tetap di folder yang sama, jadi turun versi pun
tidak menghilangkan akun — hanya bug popup yang kembali muncul.
