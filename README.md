# 🚗 HalaTuju

**© 2026 Ashraf** — aplikasi pandu arah ringan untuk Malaysia.

## Apa yang ada
- 🗺️ Peta OpenStreetMap **terkini** (dikemas kini harian oleh komuniti)
- 🔍 Cari tempat (sekolah, masjid, kedai, jalan…) — hasil dibiaskan ke Malaysia
- 🛣️ Pandu arah turn-by-turn (enjin Valhalla)
- 🚀 **Paling pantas** / 📏 **Paling dekat** (pilihan mod)
- 🚧 **Elak tol** & 🛣️ **Elak lebuh raya** (suis togol)
- 🔀 **Laluan alternatif** (sehingga 3, pilih & banding jarak/masa)
- 🧭 Pandu arah sebenar: ikut bearing, peta berputar automatik, anak panah arah belok
- 🔊 Arahan suara Bahasa Melayu (TTS terbina dalam telefon)
- 📍 GPS lokasi semasa (anak panah ikut arah pergerakan)
- ⚡ Ringan (~50 KB kod, bukan ratusan MB seperti Waze/Google Maps)

### Ciri baharu (Tahap 1 & 2)
- ⭐ **Simpan tempat kegemaran** (Rumah, Sekolah, pejabat) — tersimpan dalam telefon
- 🕌 **Butang POI pantas**: Masjid, Stesen minyak, Klinik, ATM, Sekolah, Hospital
- 🚶 **Mod berjalan kaki** & 🚲 **mod basikal** (bukan kereta sahaja)
- 🌙 **Mod malam** (peta gelap untuk pandu waktu malam)
- 🔁 **Kira semula laluan automatik** bila tersasar dari laluan
- 🚗 **Paparan kelajuan** masa nyata
- 🛑 **Had laju** (dari data OpenStreetMap)

### Ciri baharu (Tahap 3 — lapisan UI `ui.js`)
- 🟣 **Warna trafik pada laluan** — segmen kuning/merah dilukis di atas laluan ungu;
  nota kesesakan dalam panel ("🔴 Jam 2.8 km di laluan ini")
- 📋 **Kad tempat** — ketik peta → kad bawah dengan Pandu / Simpan / Kongsi / Telefon /
  Laman web (bukan lagi terus mula navigasi)
- 🏷️ **Helaian kategori** — 12 kategori (Minyak, Parkir, Makan, Kafe, Pasaraya, Masjid,
  Klinik, Hospital, Farmasi, ATM, Hotel, Tandas) dengan ikon SVG seragam
- 🚦 **Panduan lorong** — lorong betul ditonjolkan bila enjin pulangkan data lorong
  (OSRM); tersembunyi bila tiada data (Valhalla), bukan direka
- ⚠️ **Chip amaran di hadapan** — "Polis 200 m", "Kemalangan 350 m" dari laporan komuniti
- 🧭 **Kawalan 2D/3D & utara-di-atas** — butang 3D dan kompas, pilihan disimpan
- 🏁 **Kad ketibaan** — ringkasan jarak / masa / kelajuan purata + Kongsi & Selesai
- ⏱️ **Bar kemajuan perjalanan** di atas bar navigasi + baki masa ("8 min")
- ⌨️ **Carian papan kekunci** — ↑ ↓ Enter Esc dalam senarai hasil

## Cara install di Android

### Cara paling mudah — terus jadi app (PWA)
1. Host folder ini ke internet (GitHub Pages / Netlify / Vercel — semua percuma).
2. Buka URL tu dalam **Chrome Android**.
3. Ketik menu ⋮ → **"Tambahkan ke skrin utama"**.
4. Siap — jadi app penuh dengan ikon sendiri.

### Cara dapat fail .apk (untuk install macam APK biasa)
1. Host dulu ke internet (dapatkan URL HTTPS).
2. Buka **[pwabuilder.com](https://www.pwabuilder.com/)** — percuma, tak perlu install apa-apa.
3. Tampal URL aplikasi → pilih platform **Android** → muat turun `.apk`.
4. Install `.apk` di telefon (benarkan "install dari sumber tidak diketahui").
   > PWABuilder bungkus PWA jadi APK sebenar tanpa perlu Java/Android Studio di PC kau.

## Nota teknikal (kejujuran)
- **Peta**: OpenStreetMap + gaya "Liberty" (OpenFreeMap) — terkini & percuma. Data tile dibina semula berkala; app ambil build baharu secara automatik.
- **Routing**: berlapis dengan failover — Valhalla (`valhalla1.openstreetmap.de`) → OSRM FOSSGIS → OSRM project-osrm. Sokong elak tol/lebuhraya, terpendek & alternatif. Semua pelayan demo awam; untuk trafik tinggi perlu self-host.
- **Server**: 4 Cloudflare Worker (AI, geocode, places, traffic) + D1. Hosting fail statik di GitHub Pages.
- **"100% tepat"**: tiada peta yang 100%. OSM Malaysia antara paling terperinci, sentiasa dikemaskini.
- **Trafik/keseesakan masa nyata**: ada (crowd-source anonim melalui worker traffic, TTL 10 minit). Warna pada laluan hanya muncul bila ada laporan pengguna berhampiran laluan — tanpa data, laluan kekal ungu (bukan hijau palsu).
- **Lorong**: bergantung pada enjin. OSRM pulangkan `lanes`; Valhalla tidak — jadi panduan lorong muncul hanya bila data ada.

### Dua lapisan kod
- `app.js` — **enjin**: peta, routing, navigasi, suara, trafik, laporan.
- `ui.js` — **lapisan UI**: kad tempat, helaian kategori, panduan lorong, chip amaran,
  kad ketibaan, carian bergabung. Berkomunikasi melalui `window.HT`:

| Hook | Bila dipanggil |
|---|---|
| `HT.tap(lng,lat)` / `HT.longPress(lng,lat)` | ketik / tekan lama peta → kad tempat |
| `HT.search(q)` | carian → hasil gabungan (OSM + Photon + worker awan) |
| `HT.guidance(step, ctx)` | setiap maneuver → panduan lorong |
| `HT.alerts(list)` | bahaya di hadapan → chip amaran |
| `HT.arrive(summary)` | tiba → kad ringkasan perjalanan |
| `HT.onTraffic(summary)` | segmen trafik siap → nota kesesakan |
| `HT.onRoute(route, all)` | laluan siap → bersihkan keadaan kad |
| `HT.hideCard()` | mula pandu → tutup kad tempat |

Pemisahan ini sengaja: gelung `arrowFrame` 60 fps dan failover routing tidak berisiko
dicampur dengan perubahan UI, dan `ui.js` boleh dimatikan tanpa memecahkan navigasi.

## Worker Cloudflare

Empat worker dalam `cloudflare-*/`. Setiap satu ada `package.json` sendiri (wrangler dipin).

```bash
cd cloudflare-traffic
npm install
npm run dev      # uji setempat (workerd + D1 setempat)
npm run deploy   # deploy ke Cloudflare (perlu `wrangler login`)
```

### Ujian sebelum deploy

```bash
node --test tests/workers.test.mjs
```

Menguji keempat-empat worker hujung-ke-hujung guna **SQLite sebenar** (`node:sqlite`) dengan `schema.sql` asal — bukan mock. Jalankan ini **sebelum** naik `wrangler` atau `compatibility_date`.

### Naik taraf wrangler / compatibility_date

1. Kemas `compatibility_date` dalam `wrangler.toml`.
2. `cd <worker> && npx wrangler deploy --dry-run` — sahkan bundle.
3. `npx wrangler dev` — sahkan runtime **benar-benar** start. Tarikh melebihi had workerd terbundle akan gagal di sini (bukan di produksi, tapi anda takkan tahu tanpa ujian ini).
4. `node --test tests/workers.test.mjs`
5. Baru `npm run deploy`.

**Had semasa:** `compatibility_date = "2026-10-30"` — maksimum yang disokong workerd terbundle (`1.20261201.1`). Tarikh `2026-12-01` gagal start setempat.


## Struktur fail
```
index.html       — UI utama (shell DOM)
app.js           — enjin: peta, carian, routing, navigasi, suara, trafik
ui.js            — lapisan UI v2: kad tempat, kategori, lorong, amaran, ketibaan
style.css        — gaya
manifest.json    — konfigurasi PWA (boleh install)
sw.js            — service worker (offline shell, cache tile peta)
places-johor.js  — tempat tambahan (luar indeks OSM)
rnr-johor.js     — R&R / plaza tol untuk perjalanan jauh
tests/           — ujian worker (node:test + node:sqlite)
cloudflare-*/    — 4 worker Cloudflare
```

### Versi cache
Setiap perubahan aset **mesti** naikkan `?v=` dalam `index.html` (`style.css`, `app.js`,
`ui.js`) dan `CACHE` dalam `sw.js`. Tanpa ini, telefon yang sudah install akan terus
guna fail lama dari cache service worker.

## Penambahbaikan akan datang
- [x] Simpan tempat kegemaran & sejarah
- [x] Trafik / kesesakan (worker + warna pada laluan)
- [x] POI kategori cepat (stesen minyak, klinik, ATM, masjid)
- [x] Mod berjalan kaki / basikal
- [x] Kad tempat, panduan lorong, amaran bahaya, kad ketibaan
- [ ] Trafik masa nyata daripada feed pihak ketiga (sekarang crowd-source sahaja)
- [ ] Panduan lorong untuk Valhalla (perlu enjin/data tambahan)
- [ ] Muat turun peta offline (cache tile ada, "muat turun kawasan" belum)
