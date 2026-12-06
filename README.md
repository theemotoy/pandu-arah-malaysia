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
- **Trafik/keseesakan masa nyata**: ada (crowd-source anonim melalui worker traffic, TTL 10 minit).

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
index.html     — UI utama
app.js         — logik peta, carian, routing (Valhalla), navigasi, suara
style.css      — gaya
manifest.json  — konfigurasi PWA (boleh install)
sw.js          — service worker (offline shell)
icon-192/512   — ikon aplikasi
```

## Penambahbaikan akan datang
- [ ] Simpan tempat kegemaran & sejarah
- [ ] Trafik / kesesakan (perlu backend)
- [ ] POI kategori cepat (stesen minyak, klinik, ATM, masjid)
- [ ] Mod berjalan kaki / basikal
