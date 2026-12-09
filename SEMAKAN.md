# SEMAKAN HalaTuju — keadaan berbanding Waze / Google Maps

**Tarikh:** Disember 2026 · **Skop:** enjin navigasi (`app.js`), UI (`index.html`, `style.css`,
`ui.js`), worker Cloudflare.

Dokumen ini jawab satu soalan: *sejauh mana HalaTuju sekarang berbanding Waze/Google Maps,
dan apa yang sudah dibuat untuk menutup jurang itu.* Anggaran peratus di bawah ialah
penilaian kejujuran, bukan angka pemasaran — setiap baris ada sebab.

---

## 1. Ringkasan: apa yang berubah dalam pusingan ini

Sebelum ini, HalaTuju ialah **enjin navigasi yang berfungsi** dengan UI nipis: ketik peta →
terus mula memandu, tiada kad tempat, tiada panduan lorong, tiada maklum balas trafik pada
laluan, tiada kad ketibaan. Pusingan ini menambah lapisan pengalaman yang memisahkan
"aplikasi peta" daripada "aplikasi pandu arah".

| # | Masalah yang dijumpai | Pembaikan |
|---|---|---|
| 1 | Ketik peta terus memulakan navigasi — tiada peluang untuk lihat butiran tempat | **Kad tempat** (`#placecard`): Pandu / Simpan / Kongsi / Telefon / Laman web. `HT.tap()` ganti tingkah laku pandu-terus |
| 2 | Tiada warna trafik pada laluan | Sumber `route-traffic` + `buildRouteTraffic()` — segmen kuning/merah digabung jadi LineString di atas laluan ungu |
| 3 | Tiada ringkasan kesesakan | `S._trafficSummary` → `HT.onTraffic()` → nota "🔴 Jam 2.8 km di laluan ini" dalam panel |
| 4 | Tiada panduan lorong | `lanes` diambil dari OSRM (`st.intersections[0].lanes`) → `HT.guidance()` → `#lanebar` (tersembunyi bila tiada data) |
| 5 | Amaran komuniti (polis/kemalangan) hanya tompok pada peta | `updateHazardAlerts()` → `HT.alerts()` → chip "🚔 Polis 200 m" untuk bahaya dalam 800 m di hadapan |
| 6 | Tiada kawalan utara/3D/pitch | `#navtools`: `#northbtn`, `#pitchbtn` (2D/3D), `#mutebtn`; disimpan dalam `localStorage` |
| 7 | Tiada kad ketibaan | `HT.arrive()` → ringkasan jarak / masa / km/j purata + Kongsi & Selesai |
| 8 | Auto siang/malam menimpa pilihan manual setiap ~60 s | Flag `S._darkManual` + `localStorage['halaTuju.darkManual']` |
| 9 | Laluan hilang selepas tukar gaya peta | `once('style.load')` + jaring `setTimeout(2000)` + `on('idle')` penyembuh |
| 10 | Bar kemajuan perjalanan tiada; baki masa tidak dipaparkan | `#navprogfill` (`scaleX`) + `#navleft` ("8 min") dikemas kini setiap tik |
| 11 | Carian boleh "mati" sepenuhnya bila satu pelayan lambat | `fetchJSON()` dengan `AbortController` (3.5–4.5 s) + carian inkremental: hasil tempatan serta-merta, setiap sumber tambah hasil bila tiba |
| 12 | Tiada kategori berdekatan | Helaian `#catsheet` — 12 kategori, ikon SVG seragam, hasil disusun ikut jarak |
| 13 | Chip amaran bertindih dengan alat peta | Susun atur: amaran kiri, alat kanan, kedua-duanya pada `bottom: 96px` |
| 14 | Kawalan zoom & atribusi MapLibre bertindih dengan bar navigasi | `body.navigating` menyembunyikan kedua-duanya semasa memandu |
| 15 | Progres boleh "melompat" ke hujung laluan bila GPS drift | Had kemajuan 40 titik/tik + had ekstrapolasi 150 m dari fix terakhir |

---

## 2. Perbandingan ciri (jujur)

| Keupayaan | Waze | Google Maps | HalaTuju | Nota |
|---|---|---|---|---|
| Peta vektor, putar ikut bearing | ✅ | ✅ | ✅ | MapLibre + OpenFreeMap |
| Turn-by-turn + TTS BM | ✅ | ✅ | ✅ | Valhalla/OSRM, suara `speechSynthesis` |
| Pilih laluan alternatif & banding | ✅ | ✅ | ✅ | sehingga 3 |
| Elak tol / lebuh raya | ✅ | ✅ | ✅ | |
| Kesesakan pada laluan (warna) | ✅ | ✅ | ⚠️ | Berasaskan laporan pengguna sahaja; tiada feed trafik komersial |
| Kemas kini trafik masa nyata | ✅ | ✅ | ⚠️ | TTL 10 min, crowd-source |
| Panduan lorong | ✅ | ✅ | ⚠️ | Hanya bila enjin pulangkan `lanes` (OSRM) |
| Amaran polis / kemalangan / bahaya | ✅ | ✅ | ✅ | Laporan komuniti, 30 min |
| Lapor insiden dari app | ✅ | ⚠️ | ✅ | `#reportbtn` |
| Kad tempat (jam buka, telefon, ulasan) | ✅ | ✅ | ⚠️ | Nama/jarak/telefon/laman web dari OSM; tiada ulasan |
| Cari kategori berdekatan | ✅ | ✅ | ✅ | 12 kategori |
| Cari sepanjang laluan | ✅ | ✅ | ✅ | `searchAlongRoute` |
| Simpan tempat & sejarah | ✅ | ✅ | ✅ | `localStorage` |
| Mod malam automatik + manual | ✅ | ✅ | ✅ | Manual tidak lagi ditimpa auto |
| 2D / 3D / utara-di-atas | ✅ | ✅ | ✅ | |
| Kad ketibaan & ringkasan | ✅ | ✅ | ✅ | |
| Peta offline | ✅ | ✅ | ❌ | Cache tile ada; "muat turun kawasan" belum |
| Laluan bas/transit | ✅ | ✅ | ❌ | Hanya kereta / jalan kaki / basikal |
| Carpool, harga minyak, tempat letak kereta | ✅ | ✅ | ❌ | Di luar skop |
| Ulasan & foto tempat | ✅ | ✅ | ❌ | Perlu backend + data pihak ketiga |

**Anggaran keseluruhan:** ~**75–80%** untuk pengalaman pandu arah kereta di Malaysia.
Sebelum pusingan ini, angka itu lebih dekat 55–60%.

---

## 3. Apa yang masih menghalang 90%

Tiga perkara, dan hanya tiga:

1. **Data trafik sebenar** (bukan laporan pengguna). Waze/Google ada beribu-ribu probe GPS
   setiap minit. HalaTuju hanya tahu apa yang dilaporkan. Untuk menutup ini: samakan
   telemetri kelajuan yang sudah dikumpul worker (`/telemetry`) dengan segmen jalan OSM,
   atau langgan feed (HERE/TomTom/Google) — berbayar.
2. **Kualiti data tempat** (jam buka, harga, ulasan, foto). OSM bagus untuk geometri dan
   nama, lemah untuk atribut kedai. Perlu sumber kedua (Foursquare/Places API).
3. **Pengalaman luar talian.** Cache tile sudah wujud di `sw.js`; belum ada antara muka
   "muat turun kawasan untuk perjalanan ini".

Ketiga-tiganya ialah kerja **data dan infrastruktur**, bukan lagi kerja UI. Bahagian yang
boleh disiapkan dalam kod aplikasi sahaja sudah hampir habis.

---

## 4. Cara uji sendiri (5 minit)

```bash
# 1. Hidangkan folder ini
python -m http.server 8123
# atau: npx serve .

# 2. Buka http://127.0.0.1:8123/index.html
```

1. **Carian** — taip `KLCC`. Hasil tempatan muncul serta-merta, hasil OSM menyusul dalam
   1–4 s. ↑ ↓ Enter berfungsi.
2. **Kad tempat** — ketik mana-mana hasil atau ketik peta. Kad bawah muncul; butang Pandu
   memulakan navigasi, bukan ketikan itu sendiri.
3. **Laluan + trafik** — pilih destinasi → Pandu. Panel tunjuk jarak/masa. Bila ada laporan
   trafik berhampiran laluan, segmen jadi kuning/merah dan nota kesesakan muncul.
4. **Navigasi** — semasa memandu: bar atas (manuver + "KEMUDIAN"), bar kemajuan, baki masa,
   kelajuan, had laju, alat kanan (kompas / 2D-3D / senyap), chip amaran bila bahaya
   di hadapan.
5. **Ketibaan** — bila tiba, kad ringkasan muncul dengan jarak / masa / purata km/j.
6. **Kategori** — butang grid dalam bar carian → 12 kategori → hasil ikut jarak.

Untuk ujian tanpa memandu: buka konsol dan jalankan `simStart()` (simulasi perjalanan) atau
`drawTraffic([{lat,lng,speed,level}])` untuk suntik segmen trafik sintetik.

---

## 5. Nota penyelenggaraan

- **Versi cache:** naikkan `style.css?v=`, `app.js?v=`, `ui.js?v=` dalam `index.html` **dan**
  `CACHE` dalam `sw.js` untuk setiap perubahan. Telefon yang sudah install akan terus guna
  fail lama tanpa ini.
- **`ui.js` boleh dimatikan** — padam tag skripnya, dan `app.js` kembali kepada tingkah laku
  lama (setiap hook `HT.*` ada semakan `if (window.HT && …)`).
- **Ujian worker:** `node --test tests/workers.test.mjs` sebelum sentuh `wrangler.toml`.
- **Had `compatibility_date`:** `2026-10-30` (workerd terbundle `1.20261201.1`).
