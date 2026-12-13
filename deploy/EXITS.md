# Exit yang bisa dipakai launcher ini

Bacaan singkat sebelum beli apa pun: launcher ini **tidak** memakai VPN app.
Ia menyuntik proxy per-sesi Chromium (`--proxy-server` + satu SOCKS5 lokal per
akun). Artinya exit harus berbentuk **endpoint proxy yang bisa dial dari
Windows**, bukan tunnel sistem.

Kalau kamu nyalakan VPN app (Mullvad, Proton, Nord, Windscribe), semua akun
keluar dari IP yang sama dan fingerprint negara di `src/regions.js` jadi bohong.
VPN app bukan solusi di sini — kecuali kamu mau satu negara untuk semuanya.

---

## Matriks: apa yang jalan hari ini

`sumber exit` = `src/proxypool.js` (`loadSeeds`) + `src/localproxy.js` (upstream).

| Bentuk exit | Jalan? | Catatan |
|---|---|---|
| SOCKS5 `IP:port`, tanpa auth | ya | format seed, paling gampang |
| HTTP CONNECT `IP:port`, tanpa auth | ya | seed `http` |
| SOCKS5 `IP:port` dengan user/pass | **belum** | seed tidak membawa kredensial |
| HTTP proxy dengan `Proxy-Authorization` | **belum** | idem |
| Endpoint berupa **hostname** (`us.gw.provider.com:10000`) | **belum** | regex seed hanya menerima IPv4 |
| Proxy berbayar model *IP whitelist* (auth dari IP asal) | ya | cukup masukkan IPv4:port |
| VPN app (TUN, sistem) | tidak | bukan bentuk yang dipakai launcher |
| Self-host VPS | ya | rekomendasi utama, lihat `deploy/EXITS-VPS.md` |

Dua baris "belum" itu bukan tembok — `src/localproxy.js` **sudah** mendukung
auth (SOCKS5 user/pass dan HTTP CONNECT). Yang kurang cuma pengangkut kredensial
di `loadSeeds` dan regex hostname. Patch-nya kecil; bilang saja kalau mau.

---

## Format seed

`proxies.seed.txt` di root proyek, dibaca ulang tiap pass (tanpa restart):

```
# CC host:port [socks5|socks4|http]
SE 62.93.166.155:1080 socks5
DE 203.0.113.44:3128 http
US 198.51.100.7:1080
```

- `CC` dua huruf, harus cocok dengan `cc` di `src/regions.js`.
- Host **harus IPv4 literal**. Hostname akan dilewati diam-diam.
- Protokol default `socks5` kalau kolom ketiga kosong.
- Seed diperiksa lebih dulu sebelum hasil scrape, karena seed yang masih hidup
  besok pagi.

Cek hasilnya: **Settings → Tabel negara → tombol `Uji`** per baris. Yang sukses
menampilkan `IP · CC cocok · ms`, yang gagal mematikan core negara itu.

---

## Urutan rekomendasi

### 1. VPS kecil, self-host SOCKS5 — paling masuk akal

Kenapa: IP statis milikmu sendiri, tidak di-share 500 orang, tidak mati dalam
sehari, dan **tanpa auth** sehingga langsung cocok dengan format seed. Satu VPS
= satu negara. Butuh 3 negara? Tiga VPS $3–5, atau satu VPS per negara yang
paling kamu butuhkan.

Cara lengkap: `deploy/EXITS-VPS.md`.

### 2. Proxy berbayar model IP whitelist — kalau butuh banyak negara cepat

Yang penting: endpoint harus memberi **IPv4:port langsung** dan mengizinkan
auth lewat whitelist IP asal (bukan user/pass). Kalau yang dikasih hostname,
resolve dulu:

```powershell
nslookup us.gw.contoh-provider.com
```

Lalu masukkan IPv4 hasilnya ke seed. Selama gateway itu tetap satu negara,
rotasi IP internal tidak masalah.

Yang **tidak** bisa dipakai tanpa patch: provider yang mewajibkan
`user:pass` (Bright Data, Decodo/Smartproxy, Oxylabs, IPRoyal, Webshare pada
mode user/pass). Semua itu butuh patch seed-auth dulu.

### 3. Config langganan publik (yang sekarang aktif) — gratis, tapi rapuh

Ini yang sudah jalan: `deploy/sub.txt` di-refresh pihak ketiga, di-parse
`src/subparse.js`, dikelompokkan per negara, dijalankan satu core sing-box per
negara. Hasil nyata hari ini: US/GB/SE/CH/JP hidup (5/5), DE dan NL 80 config
mati semua (`i/o timeout` — server hilang, bukan salah parser).

Sifatnya: gratis, banyak negara, tapi exit bisa mati kapan saja dan IP-nya
dipakai ribuan orang. Bagus untuk coba-coba, jelek untuk akun yang kamu jaga.

### 4. VPN app — bukan bentuknya

Mullvad, Proton, Nord: tidak ada SOCKS5 per-server yang stabil, dan kalau ada
pun semuanya satu pintu untuk seluruh mesin. Launcher ini butuh **beda negara
per akun secara bersamaan**. VPN app tidak bisa memberi itu.

---

## Ringkas

| Kebutuhan | Pilih |
|---|---|
| Stabil, satu negara, murah | VPS + `deploy/EXITS-VPS.md` |
| Banyak negara cepat, siap bayar | provider IP-whitelist + resolve hostname ke IPv4 |
| Cuma mau lihat jalan | config publik yang sudah terpasang |
| Butuh provider user/pass mainstream | patch seed-auth dulu, lalu pakai |
