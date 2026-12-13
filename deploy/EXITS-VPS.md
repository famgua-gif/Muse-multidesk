# VPS → exit SOCKS5 untuk satu negara

Tujuan: satu IP di negara tertentu, tanpa auth, yang bisa dimasukkan sebagai
satu baris di `proxies.seed.txt`. Selesai dalam ±10 menit.

Contoh di bawah memakai Debian/Ubuntu dan `sing-box` versi yang **sama** dengan
yang dipakai launcher (1.14.9), biar perilakunya identik.

---

## 1. Pilih dan buat VPS

Yang dibutuhkan cuma paling kecil: 1 vCPU, 512 MB RAM, 10 GB disk. Yang penting
**lokasi**. Pilih region:

| Negara di launcher | Region VPS yang dicari |
|---|---|
| CA | Toronto / Montreal / Beauharnois |
| US | New York / Ashburn / Los Angeles |
| GB | London |
| DE | Frankfurt |
| NL | Amsterdam |
| FR | Paris |
| SE | Stockholm |
| CH | Zurich |
| JP | Tokyo / Osaka |
| SG | Singapore |
| AU | Sydney |

Penyedia yang sering dipakai untuk ini: Hetzner (DE/FI/US), Vultr, DigitalOcean,
Hetzner Cloud, Contabo, RackNerd (murah, US/CA), Oracle Cloud free tier
(rumit tapi gratis). Ambil yang paling dekat dengan negara target, bukan
paling murah.

Catat dua hal setelah VPS jadi:

- **IP publik** → jadi isi seed.
- **IP rumah kamu** → untuk membatasi firewall. Cek di <https://ipinfo.io>.

---

## 2. Masuk dan pasang sing-box

```bash
ssh root@IP_VPS

apt update && apt install -y curl ufw
ARCH=$(uname -m)   # x86_64 → amd64
VER=1.14.9
curl -fL -o /tmp/sb.tar.gz \
  "https://github.com/SagerNet/sing-box/releases/download/v${VER}/sing-box-${VER}-linux-amd64.tar.gz"
tar -xzf /tmp/sb.tar.gz -C /tmp
install -m 0755 /tmp/sing-box-${VER}-linux-amd64/sing-box /usr/local/bin/sing-box
sing-box version
```

Kalau `uname -m` menjawab `aarch64`, ganti `amd64` → `arm64` di URL.

---

## 3. Config SOCKS5 tanpa auth

```bash
mkdir -p /etc/sing-box
cat >/etc/sing-box/exit.json <<'JSON'
{
  "log": { "level": "warn", "timestamp": true },
  "inbounds": [
    {
      "type": "socks",
      "tag": "in",
      "listen": "::",
      "listen_port": 1080
    }
  ],
  "outbounds": [
    { "type": "direct", "tag": "out" }
  ]
}
JSON

sing-box check -c /etc/sing-box/exit.json && echo CONFIG_OK
```

Tanpa blok `users` berarti siapa pun yang bisa menjangkau port itu boleh
memakainya. Karena itu langkah 5 wajib, bukan opsional.

---

## 4. Jalankan sebagai service

```bash
cat >/etc/systemd/system/sing-box-exit.service <<'UNIT'
[Unit]
Description=sing-box socks exit
After=network-online.target
Wants=network-online.target

[Service]
ExecStart=/usr/local/bin/sing-box run -c /etc/sing-box/exit.json
Restart=always
RestartSec=5
LimitNOFILE=65535

[Install]
WantedBy=multi-user.target
UNIT

systemctl daemon-reload
systemctl enable --now sing-box-exit
systemctl status sing-box-exit --no-pager
ss -lntp | grep 1080
```

---

## 5. Kunci firewall ke IP rumah saja

```bash
ufw default deny incoming
ufw default allow outgoing
ufw allow 22/tcp
ufw allow from IP_RUMAH to any port 1080 proto tcp
ufw --force enable
ufw status verbose
```

Tanpa baris `allow from IP_RUMAH`, port 1080 terbuka untuk seluruh internet dan
VPS-mu jadi exit gratis untuk orang asing dalam hitungan jam.

Kalau IP rumah dinamis, ada dua pilihan: perbarui aturan berkala, atau pakai
`ufw allow 1080` dan tambahkan `users` di config (tapi ingat: seed launcher
belum bisa membawa kredensial — jadi pilih yang pertama, atau minta patch
seed-auth).

---

## 6. Pastikan negaranya benar

Di VPS:

```bash
curl -s https://www.cloudflare.com/cdn-cgi/trace | grep -E '^ip=|^loc='
```

`loc=` harus dua huruf negara target. Kalau meleset, VPS-nya di region lain —
ganti VPS, bukan config.

---

## 7. Daftarkan di launcher (Windows)

Di `proxies.seed.txt`:

```
CA IP_VPS:1080 socks5
```

Lalu di aplikasi: **Settings → Tarik config baru**, cek kolom `cfg` untuk CA,
klik **Uji** di baris CA. Yang benar muncul seperti:

```
203.0.113.44 · CA cocok · 412 ms
```

Kalau `tidak ada config CA yang menjawab`:

1. `Test-NetConnection IP_VPS -Port 1080` dari Windows — kalau gagal, firewall
   atau IP rumah salah.
2. `systemctl status sing-box-exit` di VPS.
3. `journalctl -u sing-box-exit -n 50 --no-pager` untuk error config.

Uji cepat dari Windows tanpa aplikasi:

```powershell
curl.exe -s -x socks5h://IP_VPS:1080 https://www.cloudflare.com/cdn-cgi/trace
```

Kalau `loc=` benar di situ, launcher juga akan benar.

---

## 8. Beberapa negara

Satu VPS = satu negara. Untuk CA + US + GB: tiga VPS, tiga baris seed:

```
CA 203.0.113.44:1080 socks5
US 198.51.100.7:1080 socks5
GB 192.0.2.19:1080 socks5
```

Core sing-box per negara di launcher hanya dipakai kalau ada config langganan
untuk negara itu. Seed tetap dicek lebih dulu, jadi IP sendiri selalu menang
atas config publik yang mati.

Tagihan realistis: 3 × $4 ≈ $12/bulan untuk tiga exit tetap. Lebih murah
daripada satu bulan provider residential, dan IP-nya tidak dipakai ratusan
orang lain.
