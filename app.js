/* ============ HALATUJU — aplikasi pandu arah ringan untuk Malaysia ============ */
/* Enjin routing: Valhalla (elak tol/lebuh raya, terpendek, alternatif, mod jalan) */
'use strict';

// ---- Telemetry (anonim): rekod ralat & peristiwa untuk pemantauan ----
// Hantar ke worker (tanpa identiti). Gagal = senyap (telemetry tak boleh ganggu app).
function telLog(type, detail) {
  try {
    const body = { type, detail: String(detail || '').slice(0, 400) };
    if (S && S.userPos) { body.lat = S.userPos[1]; body.lng = S.userPos[0]; }
    fetch(TRAFFIC_ENDPOINT + '/telemetry', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      keepalive: true,
    }).catch(() => {});
  } catch (e) {}
}

// ---- Keadaan global ----
const S = {
  map: null,
  userMarker: null,
  userPos: null,          // [lng, lat]
  speed: 0,               // km/j
  watchId: null,
  dest: null,             // {lng, lat, name}
  stops: [],              // hentian tambahan (multi-stop) [{lng,lat,name}]
  addStopMode: false,     // bila true, hasil carian jadi hentian (bukan destinasi)
  trafficSegments: [],    // data trafik semasa untuk warna laluan
  speedCameras: [],       // kamera had laju berdekatan (untuk amaran)
  darkStyle: 'dark',      // 'dark' atau 'fiord' (mod malam)
  dayStyle: 'liberty',    // 'liberty' | 'bright' | 'positron' (mod siang)
  buildings3D: true,      // bangunan 3D semasa navigasi
  route: null,            // laluan dipilih {shape, steps, distance, duration}
  allRoutes: [],          // semua laluan (utama + alternatif)
  steps: [],
  stepIdx: 0,
  navigating: false,
  firstFix: false,
  destinationMarker: null,
  darkMode: false,
  lastSpeedCheck: 0,
};

// ---- Pemetaan jenis maneuver Valhalla -> [teks Melayu, arah ikon] ----
const MANEUVER = {
  0:  ['', 'straight'],
  1:  ['Bergerak', 'straight'],
  2:  ['Bergerak ke kanan', 'right'],
  3:  ['Bergerak ke kiri', 'left'],
  4:  ['Anda telah tiba', 'arrive'],
  5:  ['Destinasi di kanan', 'arrive'],
  6:  ['Destinasi di kiri', 'arrive'],
  7:  ['Terus ke hadapan', 'straight'],
  8:  ['Terus ke hadapan', 'straight'],
  9:  ['Belok sedikit ke kanan', 'slight-right'],
  10: ['Belok ke kanan', 'right'],
  11: ['Belok tajam ke kanan', 'sharp-right'],
  12: ['Pusing balik ke kanan', 'uturn'],
  13: ['Pusing balik ke kiri', 'uturn'],
  14: ['Belok tajam ke kiri', 'sharp-left'],
  15: ['Belok ke kiri', 'left'],
  16: ['Belok sedikit ke kiri', 'slight-left'],
  17: ['Ambil susur terus', 'straight'],
  18: ['Ambil susur ke kanan', 'right'],
  19: ['Ambil susur ke kiri', 'left'],
  20: ['Keluar ke kanan', 'right'],
  21: ['Keluar ke kiri', 'left'],
  22: ['Kekal ke hadapan', 'straight'],
  23: ['Kekal ke kanan', 'keep-right'],
  24: ['Kekal ke kiri', 'keep-left'],
  25: ['Bercantum', 'merge'],
  26: ['Masuk bulatan', 'roundabout'],
  27: ['Keluar bulatan', 'exit-roundabout'],
  37: ['Bercantum ke kanan', 'merge'],
  38: ['Bercantum ke kiri', 'merge'],
};

// ---- Util ----
const $ = id => document.getElementById(id);
function toast(msg, ms=2600, onClick) {
  const t = $('toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(t._t); t._t = setTimeout(()=>t.classList.remove('show'), ms);
  // Ketik toast = jalankan tindakan (cth: tukar ke laluan lebih laju)
  t.onclick = onClick ? () => { t.classList.remove('show'); onClick(); } : null;
  t.style.pointerEvents = onClick ? 'auto' : 'none';
  t.style.cursor = onClick ? 'pointer' : 'default';
}
function fmtDist(m) {
  if (m < 1000) return Math.round(m/10)*10 + ' m';
  return (m/1000).toFixed(m<10000?1:0) + ' km';
}
function fmtTime(s) {
  const min = Math.round(s/60);
  if (min < 60) return min + ' min';
  return Math.floor(min/60) + ' j ' + (min%60) + ' m';
}
function escapeHtml(s){return s.replace(/[&<>"']/g, c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}

// ---- Decode polyline Valhalla (precision 6) ----
function decodePolyline6(str) {
  const coords=[]; let idx=0, lat=0, lon=0;
  while(idx<str.length){
    let b, shift=0, result=0;
    do{ b=str.charCodeAt(idx++)-63; result|=(b&0x1f)<<shift; shift+=5; }while(b>=0x20);
    lat += (result&1)? ~(result>>1) : (result>>1);
    shift=0; result=0;
    do{ b=str.charCodeAt(idx++)-63; result|=(b&0x1f)<<shift; shift+=5; }while(b>=0x20);
    lon += (result&1)? ~(result>>1) : (result>>1);
    coords.push([lon/1e6, lat/1e6]);
  }
  return coords;
}

// ---- Geometri ----
function haversine(lat1, lon1, lat2, lon2) {
  const R=6371000, dLat=(lat2-lat1)*Math.PI/180, dLon=(lon2-lon1)*Math.PI/180;
  const a=Math.sin(dLat/2)**2 + Math.cos(lat1*Math.PI/180)*Math.cos(lat2*Math.PI/180)*Math.sin(dLon/2)**2;
  return R*2*Math.atan2(Math.sqrt(a), Math.sqrt(1-a));
}
function segDist(p1, p2) { return haversine(p1[1],p1[0],p2[1],p2[0]); }
function distanceAlong(shape, fromIdx, toIdx) {
  let d=0;
  for(let i=fromIdx; i<toIdx && i<shape.length-1; i++) d += segDist(shape[i], shape[i+1]);
  return d;
}
function bearingTo(a, b) {
  const [lon1,lat1]=a, [lon2,lat2]=b;
  const y=Math.sin((lon2-lon1)*Math.PI/180)*Math.cos(lat2*Math.PI/180);
  const x=Math.cos(lat1*Math.PI/180)*Math.sin(lat2*Math.PI/180) -
          Math.sin(lat1*Math.PI/180)*Math.cos(lat2*Math.PI/180)*Math.cos((lon2-lon1)*Math.PI/180);
  return (Math.atan2(y,x)*180/Math.PI + 360) % 360;
}

// ---- Penanda arah (anak panah kenderaan gaya Google Maps/Waze) ----
// Kon arah lutsinar + anak panah dengan bayang dalam (drop-shadow) — nampak "hidup".
function arrowSVG() {
  return `<svg viewBox="0 0 64 64" width="100%" height="100%">
    <!-- kon arah lutsinar memancut ke hadapan -->
    <path d="M32 4 L52 52 L32 42 L12 52 Z" fill="#2f9ee0" fill-opacity="0.18"/>
    <!-- anak panah utama -->
    <path d="M32 8 L48 50 L32 41 L16 50 Z" fill="#1a73e8" stroke="#ffffff" stroke-width="2.4" stroke-linejoin="round"/>
  </svg>`;
}
function maneuverSVG(dir) {
  // Bendera untuk ketibaan — bukan anak panah.
  if (dir === 'arrive') {
    return '<svg viewBox="0 0 24 24"><path d="M6.4 2.2h2.1v19.6H6.4z"/><path d="M9.3 3.2h9.8L16.7 6.8l2.4 3.6H9.3z"/></svg>';
  }
  // Setiap jenis manuver ada BENTUK SENDIRI (bukan satu anak panah diputar).
  // Ini penting: "kekal ke kiri" dan "belok ke kiri" dahulu kelihatan hampir sama.
  // Semua laluan direka dalam viewBox 24x24 dan DISAHKAN secara visual.
  const IC = {
    straight:
      '<path d="M12 2.2 18.8 11H15v10.8H9V11H5.2z"/>',
    'slight-left':
      '<path d="M12 2.2 18.8 11H15v10.8H9V11H5.2z" transform="rotate(-26 12 12)"/>',
    'slight-right':
      '<path d="M12 2.2 18.8 11H15v10.8H9V11H5.2z" transform="rotate(26 12 12)"/>',
    left:
      '<path d="M15.2 21.8v-7.3c0-1.7-1.4-3-3-3H7.6v3.4L1.8 9.5 7.6 4.2v3.3H12.2c2.9 0 5.2 2.3 5.2 5.2v9.1z"/>',
    right:
      '<path d="M8.8 21.8v-7.3c0-1.7 1.4-3 3-3h4.6v3.4l5.8-5.4-5.8-5.3v3.3H11.8c-2.9 0-5.2 2.3-5.2 5.2v9.1z"/>',
    'sharp-left':
      '<path d="M15 21.8V10c0-2.9-1.7-4.4-3.7-4.4-.7 0-1.3.2-1.9.5l2.2 3-6.6 1.6-.3-6.9 2.6 1.7c1-.9 2.4-1.4 3.9-1.4 3.7 0 6.5 2.8 6.5 6.9v10.8z"/>',
    'sharp-right':
      '<path d="M9 21.8V10c0-2.9 1.7-4.4 3.7-4.4.7 0 1.3.2 1.9.5l-2.2 3 6.6 1.6.3-6.9-2.6 1.7c-1-.9-2.4-1.4-3.9-1.4-3.7 0-6.5 2.8-6.5 6.9v10.8z"/>',
    uturn:
      '<path d="M7 21.8V11c0-4.8 3-7.6 6.4-7.6 3.4 0 6.2 2.8 6.2 7.4v2.8h3.2L17.4 19.4l-5.4-5.8h3.6V11c0-2.3-1.1-3.6-2.2-3.6-1.1 0-2.2 1.3-2.2 3.6v10.8z"/>',
    roundabout:
      '<path fill-rule="evenodd" d="M12 4.4a5 5 0 1 0 0 10 5 5 0 0 0 0-10zm0 2.9a2.1 2.1 0 1 1 0 4.2 2.1 2.1 0 0 1 0-4.2z"/>' +
      '<path d="M10.7 13.4h2.6v5.2h2.5L12 23.8 8.2 18.6h2.5z"/>',
    'exit-roundabout':
      '<path fill-rule="evenodd" d="M9.4 6.6a4.8 4.8 0 1 0 0 9.6 4.8 4.8 0 0 0 0-9.6zm0 2.9a1.9 1.9 0 1 1 0 3.8 1.9 1.9 0 0 1 0-3.8z"/>' +
      '<path d="M13.6 10.2h3.8V7.4l4.6 4-4.6 4v-2.8h-3.8z"/>',
    'keep-left':
      '<path d="M8.9 2 12.6 6.7h-2.1v15.1H7.3V6.7H5.2z"/>' +
      '<rect x="14.6" y="6.7" width="3.5" height="15.1" rx="1.3" fill="none" stroke="#fff" stroke-width="1.7"/>',
    'keep-right':
      '<path d="M15.1 2 11.4 6.7h2.1v15.1h3.2V6.7h2.1z"/>' +
      '<rect x="5.9" y="6.7" width="3.5" height="15.1" rx="1.3" fill="none" stroke="#fff" stroke-width="1.7"/>',
    merge:
      '<path d="M12 2.4 16.6 8.6h-2.7v3.3c0 1.5.7 2.4 1.9 3.3 1.1.8 1.7 2 1.7 3.4v3.5h-2.6v-3.3c0-.9-.4-1.6-1.1-2.1l-1.8-1.2-1.8 1.2c-.7.5-1.1 1.2-1.1 2.1v3.3H6.5v-3.5c0-1.4.6-2.6 1.7-3.4 1.2-.9 1.9-1.8 1.9-3.3V8.6H7.4z"/>',
  };
  const body = IC[dir] || IC.straight;
  return '<svg viewBox="0 0 24 24">' + body + '</svg>';
}

// ---- Kongsi ETA (gaya Waze/Maps "share drive") ----
// Bina satu mesej ringkas + pautan peta, guna Web Share (telefon),
// sandaran: salin ke papan klip.
function shareTrip() {
  if (!S.route || !S.navigating) return;
  const curIdx = S._curIdx != null ? S._curIdx : 0;
  const sec = remainingTimeSec(curIdx);
  const tiba = sec > 0 ? formatTimeBM(new Date(Date.now() + sec * 1000)) : '';
  const baki = S.route.distance != null
    ? Math.max(0, S.route.distance - distanceAlong(S.route.shape, 0, curIdx)) : null;
  const dest = S.dest || {};
  const destName = dest.name || 'destinasi';
  const lat = dest.lat != null ? dest.lat : S.route.shape[S.route.shape.length - 1][1];
  const lng = dest.lng != null ? dest.lng : S.route.shape[S.route.shape.length - 1][0];
  const link = 'https://www.openstreetmap.org/?mlat=' + lat.toFixed(5) +
               '&mlon=' + lng.toFixed(5) + '#map=17/' + lat.toFixed(5) + '/' + lng.toFixed(5);

  let msg = 'Saya dalam perjalanan ke ' + destName + '.';
  if (tiba) msg += ' Dijangka tiba ' + tiba;
  if (baki != null) msg += ' (baki ' + fmtDist(baki) + ')';
  msg += '. Lokasi: ' + link;

  if (navigator.share) {
    navigator.share({ title: 'HalaTuju', text: msg }).catch(() => {});
    return;
  }
  const done = () => toast('📋 ETA disalin — tampal ke WhatsApp/SMS');
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(msg).then(done, () => toast('❌ Tidak dapat salin'));
  } else {
    const t = document.createElement('textarea');
    t.value = msg; document.body.appendChild(t); t.select();
    try { document.execCommand('copy'); done(); } catch (e) { toast('❌ Tidak dapat salin'); }
    t.remove();
  }
}

// ---- Senarai langkah (turn list) ----
// Helaian penuh: semua simpang perjalanan, langkah semasa ditonjolkan.
// Dibuka dengan mengetik banner navigasi (lihat initNav).
function renderStepList() {
  const box = $('steplist'); if (!box) return;
  if (!S.steps || !S.steps.length) { box.innerHTML = ''; return; }
  const cur = S.stepIdx || 0;
  const shape = (S.route && S.route.shape) || [];
  const curIdx = S._curIdx != null ? S._curIdx : 0;
  const rows = S.steps.map((st, i) => {
    const cls = i < cur ? 'step-item past' : (i === cur ? 'step-item now' : 'step-item');
    const nm = st.name ? escapeHtml(st.name) : '';
    let d = '';
    if (i === cur) {
      d = S._distToManeuver != null ? fmtDist(S._distToManeuver) : '';
    } else if (i > cur && st.beginIndex != null && shape.length) {
      d = fmtDist(Math.max(0, distanceAlong(shape, curIdx, st.beginIndex)));
    }
    return '<div class="' + cls + '">' +
      '<div class="step-ic">' + maneuverSVG(st.dir) + '</div>' +
      '<div class="step-tx"><div class="step-main">' + escapeHtml(st.text) + '</div>' +
      (nm ? '<div class="step-road">' + nm + '</div>' : '') + '</div>' +
      '<div class="step-d">' + d + '</div></div>';
  });
  box.innerHTML = rows.join('');
  const sum = $('stepsummary');
  if (sum) {
    // Masa baki = jumlah tempoh langkah dari posisi kini; jam ketibaan dikira terus
    // (etaText perlukan curIdx, jadi tidak sesuai di sini).
    const remSec = S.steps.slice(cur).reduce((a, st) => a + (st.time || 0), 0) ||
      (S.route ? S.route.duration : 0);
    const tiba = remSec > 0 ? formatTimeBM(new Date(Date.now() + remSec * 1000)) : '';
    sum.textContent = S.steps.length + ' langkah · ' +
      fmtDist(S.route ? S.route.distance : 0) +
      (tiba ? ' · Tiba ' + tiba : '');
  }
  const now = box.querySelector('.step-item.now');
  if (now && now.scrollIntoView) now.scrollIntoView({ block: 'center' });
}
function openStepList() {
  if (!S.steps || !S.steps.length) return;
  renderStepList();
  $('stepmodal').classList.remove('hidden');
}
function closeStepList() { $('stepmodal').classList.add('hidden'); }

// ---- Inisialisasi peta ----
// Gaya peta (semua dari OpenFreeMap, dihidangkan langsung jadi sentiasa terkini):
//   siang  : liberty | bright | positron
//   malam  : dark | fiord
const DAY_STYLES = ['liberty', 'bright', 'positron'];
function mapStyleURL() {
  if (S.darkMode) return 'https://tiles.openfreemap.org/styles/' +
    (S.darkStyle === 'fiord' ? 'fiord' : 'dark');
  return 'https://tiles.openfreemap.org/styles/' +
    (DAY_STYLES.includes(S.dayStyle) ? S.dayStyle : 'liberty');
}

function initMap() {
  const style = mapStyleURL();
  S.map = new maplibregl.Map({
    container: 'map',
    style: style,
    center: [101.6942, 3.1390], // Kuala Lumpur
    zoom: 12,
    fadeDuration: 250, // fade halus tile
    maxTileCount: 512, // cache lebih banyak tile (default 256) -> kurang re-fetch semasa kamera bergerak
    maxPitch: 60,
    // Gestur mudah alih: dua jari untuk putar, TIDAK seret-satu-jari-tilt
    // (elak peta senget tidak sengaja semasa skrol dengan ibu jari).
    touchPitch: false,
    dragRotate: true,
    pitchWithRotate: true,
    // Garisan laluan anti-alias: lengkung licin, bukan tangga piksel.
    canvasContextAttributes: { antialias: true },
  });
  S.map.addControl(new maplibregl.NavigationControl({ showCompass: true, visualizePitch: true }), 'bottom-left');

  const el = document.createElement('div');
  el.className = 'user-arrow';
  el.innerHTML = arrowSVG();
  el.style.width = '48px'; el.style.height = '48px';
  el.style.filter = 'drop-shadow(0 1px 5px rgba(0,0,0,.45))';
  // anchor 'center' + rotationAlignment 'map' — putar ikut arah, pusat tepat pada koordinat
  S.userMarker = new maplibregl.Marker({ element: el, rotationAlignment:'map', anchor:'center' })
    .setLngLat([0,0]).addTo(S.map);

  S.map.on('load', () => {
    addRouteLayers();
  });

  // Jaring keselamatan: bila peta tenang, pastikan lapisan laluan wujud.
  // (Perubahan style / pemulihan selepas rangkaian perlahan boleh
  // meninggalkan peta tanpa sumber 'route'.)
  S.map.on('idle', () => {
    if (!S.map.isStyleLoaded() || S.map.getSource('route')) return;
    try { addRouteLayers(); } catch (e) {}
  });

  // Ketik peta: buka kad tempat (gaya Google Maps), bukan terus pandu.
  S.map.on('click', e => {
    if (S.navigating) return;
    if (window.HT && HT.tap) { HT.tap(e.lngLat.lng, e.lngLat.lat); return; }
    setDestination(e.lngLat.lng, e.lngLat.lat, 'Titik dipilih');
  });

  // Tekan lama (550ms) = letak pin tanpa pandu — sama seperti Maps.
  let pressTimer = null, pressStart = null;
  const cancelPress = () => { if (pressTimer) { clearTimeout(pressTimer); pressTimer = null; } pressStart = null; };
  S.map.on('touchstart', e => {
    if (S.navigating || !e.lngLat) return;
    pressStart = { x: e.point.x, y: e.point.y, lng: e.lngLat.lng, lat: e.lngLat.lat };
    cancelPress();
    pressTimer = setTimeout(() => {
      pressTimer = null;
      if (!pressStart) return;
      if (navigator.vibrate) navigator.vibrate(15);
      if (window.HT && HT.longPress) HT.longPress(pressStart.lng, pressStart.lat);
    }, 550);
  });
  S.map.on('touchmove', e => {
    if (!pressStart) return;
    // gerak > 12px = ini seret peta, bukan tekan lama
    if (Math.hypot(e.point.x - pressStart.x, e.point.y - pressStart.y) > 12) cancelPress();
  });
  S.map.on('touchend', cancelPress);
  S.map.on('touchcancel', cancelPress);
  S.map.on('dragstart', cancelPress);

  // Waze-style follow: bila pengguna seret peta, berhenti ikut;
  // selepas 5 saat tanpa interaksi semasa navigasi, kembali ikut anak panah.
  let autoRecenterTimer = null;
  const pauseFollow = () => {
    if (!S.navigating) return;
    followMode = false;
    lastMapInteraction = Date.now();
    if (autoRecenterTimer) clearTimeout(autoRecenterTimer);
    autoRecenterTimer = setTimeout(() => {
      // hanya kembali ikut jika tiada interaksi susulan
      if (Date.now() - lastMapInteraction >= 4500 && S.navigating) {
        followMode = true;
        // kekalkan bearing semasa, center ke lokasi
        S.map.easeTo({ center: S.userPos, bearing: S.map.getBearing(), zoom: 17, pitch: 45, padding: { top: Math.round(window.innerHeight * 0.52), bottom: Math.round(window.innerHeight * 0.08), left: 60, right: 80 }, duration: 600 });
      }
    }, 5000);
  };
  S.map.on('mousedown', pauseFollow);
  S.map.on('touchstart', pauseFollow);
  S.map.on('dragstart', pauseFollow);

  getLocation();
}

function emptyLine() {
  return { type:'FeatureCollection', features:[{ type:'Feature',
    geometry:{ type:'LineString', coordinates:[] }, properties:{} }] };
}

// Tambah (atau ganti) sumber & lapisan laluan pada style semasa.
// Dipanggil setiap kali style berubah (init + tukar mod malam) kerana
// setStyle() buang SEMUA source/layer yang sedia ada.
function addRouteLayers() {
  // buang layer lama jika ada (untuk elak konflik id)
  ['route-line','route-casing','route-travelled','route-travelled-casing','route-traffic',
   'traffic-layer','building-3d-custom'].forEach(id => {
    if (S.map.getLayer(id)) S.map.removeLayer(id);
  });
  ['route','route-travelled','route-traffic'].forEach(id => {
    if (S.map.getSource(id)) S.map.removeSource(id);
  });

  // Bulatan ketepatan GPS (ketepatan mendatar) — paling bawah, di bawah laluan.
  if (!S.map.getSource('accuracy')) {
    S.map.addSource('accuracy', { type:'geojson', data: emptyLine() });
    S.map.addLayer({ id:'accuracy', type:'fill', source:'accuracy',
      paint:{ 'fill-color':'#1a73e8', 'fill-opacity':0.10 } });
    S.map.addLayer({ id:'accuracy-line', type:'line', source:'accuracy',
      paint:{ 'line-color':'#1a73e8', 'line-opacity':0.30, 'line-width':1 } });
  }

  const lineData = (S.route) ? { type:'FeatureCollection', features:[{ type:'Feature',
    geometry:{ type:'LineString', coordinates: S.route.shape }, properties:{} }] } : emptyLine();
  S.map.addSource('route', { type:'geojson', data: lineData });
  S.map.addSource('route-travelled', { type:'geojson', data: emptyLine() });
  // Trafik: segmen berwarna (hijau/kuning/merah) di ATAS garisan laluan asas.
  S.map.addSource('route-traffic', { type:'geojson', data: S._routeTrafficData || emptyLine() });
  // Baki laluan (ungu) — asas
  S.map.addLayer({ id:'route-casing', type:'line', source:'route',
    layout:{'line-join':'round','line-cap':'round'},
    paint:{'line-color':'#ffffff','line-width':11} });
  S.map.addLayer({ id:'route-line', type:'line', source:'route',
    layout:{'line-join':'round','line-cap':'round'},
    paint:{'line-color':'#713cc7','line-width':7} });
  // Warna trafik pada laluan (Waze): hanya segmen yang ada data trafik.
  S.map.addLayer({ id:'route-traffic', type:'line', source:'route-traffic',
    layout:{'line-join':'round','line-cap':'round'},
    paint:{ 'line-color':['coalesce', ['get','c'], '#713cc7'], 'line-width':7,
            'line-opacity':0.95 } });

  // Laluan dah dilalui (kelabu) — ATAS trafik, supaya bahagian lepas tidak berwarna.
  S.map.addLayer({ id:'route-travelled-casing', type:'line', source:'route-travelled',
    layout:{'line-join':'round','line-cap':'round'},
    paint:{'line-color':'#ffffff','line-width':11} });
  S.map.addLayer({ id:'route-travelled', type:'line', source:'route-travelled',
    layout:{'line-join':'round','line-cap':'round'},
    paint:{'line-color':'#b8b3c4','line-width':7} });

  // Sumber trafik (bulatan warna) — tambah semula selepas style berubah
  if (!S.map.getSource('traffic')) {
    S.map.addSource('traffic', { type:'geojson', data: { type:'FeatureCollection', features: [] } });
    S.map.addLayer({
      id: 'traffic-layer', type: 'circle', source: 'traffic',
      paint: { 'circle-radius': 18, 'circle-opacity': 0.35, 'circle-color': ['get', 'color'] },
    });
  }

  // Bangunan 3D (tambah semula selepas style berubah)
  addBuilding3DLayer();
}

// ---- Mod malam ----
function toggleDark(manual) {
  S.darkMode = !S.darkMode;
  if (manual === true) {
    // Pilihan manual: hentikan auto day/night daripada menimpanya kemudian.
    S._darkManual = true;
    localStorage.setItem('halaTuju.darkManual', '1');
  }
  localStorage.setItem('halaTuju.dark', S.darkMode ? '1' : '0');
  document.body.classList.toggle('night', S.darkMode);
  const style = mapStyleURL();
  // setStyle() buang SEMUA source/layer. 'style.load' ialah satu-satunya
  // peristiwa yang DIJAMIN selepas style baharu siap dipasang. Versi lama
  // bergantung pada isStyleLoaded() + 'idle' — 'idle' tidak semestinya tiba
  // (tile sentiasa mengejar), jadi lapisan laluan hilang selepas tukar mod.
  S.map.setStyle(style, { diff: false });
  S.map.once('style.load', () => {
    addRouteLayers();
    addBuilding3DLayer();
  });
  // Jaring keselamatan kalau 'style.load' terlepas.
  setTimeout(() => {
    if (S.map && S.map.isStyleLoaded() && !S.map.getSource('route')) addRouteLayers();
  }, 2000);
}

// ---- Bangunan 3D (dramatik semasa navigasi) ----
// OpenFreeMap liberty dah ada 'building-3d' tapi warna pucat & banyak bangunan
// Malaysia tiada data ketinggian (render_height=0 → flat). Tambah lapisan sendiri
// dengan fallback ketinggian supaya bangunan sentiasa nampak timbul.
// Label malam OpenFreeMap terlalu gelap (kelabu 37-80 atas hitam) — tak sesuai untuk pemandu.
// Naikkan kontras teks pada semua layer symbol selepas style dimuat.
function boostNightLabels() {
  if (!S.darkMode) return;
  const st = S.map.getStyle();
  if (!st || !st.layers) return;
  for (const l of st.layers) {
    if (l.type !== 'symbol' || !l.layout || !l.layout['text-field']) continue;
    if (!S.map.getLayer(l.id)) continue;
    // kekalkan hierarki: nama jalan/place lebih terang, oneway/ref ikut sama
    S.map.setPaintProperty(l.id, 'text-color', '#e8e6e3');
    if (l.paint && 'text-halo-color' in l.paint) S.map.setPaintProperty(l.id, 'text-halo-color', 'rgba(0,0,0,0.9)');
  }
}

function addBuilding3DLayer() {
  // Guna sumber 'openmaptiles' yang dah ada dalam style liberty/dark
  const srcName = 'openmaptiles';
  if (!S.map.getSource(srcName)) return;
  boostNightLabels();
  if (S.map.getLayer('building-3d-custom')) S.map.removeLayer('building-3d-custom');
  // Sembunyikan layer 3D asal (pucat) — kita guna lapisan sendiri yang lebih jelas
  if (S.map.getLayer('building-3d')) {
    S.map.setLayoutProperty('building-3d', 'visibility', 'none');
  }
  if (!S.buildings3D) return;
  // Ketinggian: guna render_height; kalau tiada/0, fallback 12m (tengok timbul)
  const heightExpr = ['case',
    ['>', ['coalesce', ['get', 'render_height'], 0], 0],
      ['*', ['get', 'render_height'], 1.4],
      12
  ];
  S.map.addLayer({
    id: 'building-3d-custom',
    type: 'fill-extrusion',
    source: srcName,
    'source-layer': 'building',
    minzoom: 14,
    paint: {
      'fill-extrusion-color': S.darkMode ? '#55606d' : '#d8d4cc',
      'fill-extrusion-height': heightExpr,
      'fill-extrusion-base': ['get', 'render_min_height'],
      'fill-extrusion-opacity': S.darkMode ? 0.7 : 1.0,
    },
  });
}

// ---- Lokasi semasa ----
function getLocation() {
  if (!navigator.geolocation) { toast('GPS tidak disokong'); return; }
  toast('Mengesan lokasi…', 4000);
  if (S.watchId != null) navigator.geolocation.clearWatch(S.watchId);
  S.watchId = navigator.geolocation.watchPosition(
    pos => onPosition(pos),
    err => {
      telLog('gps_error', err.code + ': ' + err.message);
      toast('Gagal mengesan lokasi: ' + err.message);
    },
    { enableHighAccuracy: true, maximumAge: 1000, timeout: 20000 }
  );
}
function onPosition(pos) {
  // Simulator aktif: GPS sebenar TIDAK boleh overwrite posisi maya (elak sim statik)
  if (simTimer) return;
  const c = pos.coords;
  S.userPos = [c.longitude, c.latitude];
  S.accuracy = (c.accuracy != null && isFinite(c.accuracy)) ? c.accuracy : null;
  updateAccuracyCircle();
  // Reset kelajuan bila GPS tak beri speed (elak tunjuk nilai lama semasa GPS hilang)
  if (c.speed == null) {
    S.speed = 0;
  } else {
    S.speed = c.speed * 3.6; // m/s -> km/j
  }
  // Arah: heading GPS hanya bila laju (bila berhenti heading tak stabil, kekal arah lama).
  // smoothMoveTo menganimasikan 60fps + snap ke laluan: anak panah lancar, melekat jalan.
  const headOk = c.heading != null && !isNaN(c.heading) && S.speed > 15;
  if (headOk) S.heading = c.heading;   // simpan untuk map-matching & reroute
  smoothMoveTo(S.userPos, headOk ? c.heading : null, { instant: !S.firstFix });
  if (!S.firstFix) {
    S.firstFix = true;
    S.map.easeTo({ center: S.userPos, zoom: 15 });
  }
  if (S.navigating) {
    updateNavigation();
    updateSpeedDisplay();
    checkSpeedLimit();
    checkSpeedCameras();
    warnSpeedCameras();
    checkPrayerAlert();
    reportTraffic();
  }
}

// Bulatan ketepatan GPS (radius mendatar) — menunjukkan betapa "yakin" GPS.
// Muncul hanya bila ketepatan sederhana (8–2000 m). Lebih 2000 m = buang.
function circlePolygon(center, radiusM, steps = 48) {
  const [lng, lat] = center;
  const dLat = radiusM / 110540;
  const dLng = radiusM / (111320 * Math.cos(lat * Math.PI / 180) || 1);
  const coords = [];
  for (let i = 0; i <= steps; i++) {
    const a = (i / steps) * 2 * Math.PI;
    coords.push([lng + Math.cos(a) * dLng, lat + Math.sin(a) * dLat]);
  }
  return coords;
}
function updateAccuracyCircle() {
  if (!S.map) return;
  const src = S.map.getSource('accuracy');
  if (!src) return;
  if (!S.userPos || !S.accuracy || S.accuracy < 8 || S.accuracy > 2000) {
    src.setData(emptyLine());
    return;
  }
  src.setData({ type:'FeatureCollection', features:[{ type:'Feature',
    geometry:{ type:'Polygon', coordinates:[circlePolygon(S.userPos, S.accuracy)] },
    properties:{} }] });
}

const TRAFFIC_ENDPOINT = 'https://halatuju-traffic.the-emotoy.workers.dev';
let lastTrafficReport = 0;

// Hantar lokasi + kelajuan setiap 15s semasa navigasi (ANONIM, tiada identiti)
function reportTraffic() {
  if (!S.userPos) return;
  const now = Date.now();
  if (now - lastTrafficReport < 15000) return;
  lastTrafficReport = now;
  const [lng, lat] = S.userPos;
  fetch(TRAFFIC_ENDPOINT + '/report', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      lat, lng,
      speed: Math.round(S.speed),
      heading: Math.round(S.map.getBearing() || 0),
    }),
  }).catch(() => {}); // senyap — trafik optional
}

// Tarik trafik sekitar & papar warna pada peta (bulatan separa lutsinar)
function fetchTraffic() {
  if (!S.userPos) return;
  const [lng, lat] = S.userPos;
  const d = 0.05; // ~5km
  const url = `${TRAFFIC_ENDPOINT}/traffic?minLat=${lat-d}&maxLat=${lat+d}&minLng=${lng-d}&maxLng=${lng+d}`;
  fetch(url).then(r => r.json()).then(data => {
    if (!data.ok || !data.segments) return;
    drawTraffic(data.segments);
  }).catch(() => {});
}

function drawTraffic(segments) {
  // Simpan untuk rujukan (mungkin guna kemudian)
  S.trafficSegments = segments;
  // Sumber 'traffic' ditambah oleh addRouteLayers(). Kalau style sedang
  // bertukar, sumber itu mungkin belum ada — tetap kira warna laluan supaya
  // ia muncul sebaik lapisan siap (jangan buang data hanya kerana source tiada).
  const src = S.map && S.map.getSource('traffic');
  if (src) {
    const features = segments.map(s => ({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [s.lng, s.lat] },
      properties: { color: s.level === 'red' ? '#e53935' : s.level === 'yellow' ? '#f9a825' : '#43a047' },
    }));
    src.setData({ type: 'FeatureCollection', features });
  }
  buildRouteTraffic();
}

// =====================================================================
// TRAFIK PADA LALUAN (gaya Waze)
// Data crowd-source datang dalam grid ~1 km (lajur worker: ROUND(lat*100)).
// Untuk setiap titik laluan kita ambil tahap trafik titik terdekat (<1.2 km),
// kemudian gabungkan titik berturutan yang sama warna jadi satu LineString.
// Hanya "kuning" & "merah" dilukis: bahagian lancar kekal ungu (kurang bising
// secara visual, sama seperti Google Maps yang hanya tonjolkan kesesakan).
// =====================================================================
const TRAFFIC_LEVEL_COLOR = { yellow: '#f9a825', red: '#e53935', green: null };

function buildRouteTraffic() {
  const src = S.map && S.map.getSource('route-traffic');
  const shape = S.route && S.route.shape;
  const segs = S.trafficSegments || [];
  const feats = [];
  S._trafficSummary = { redM: 0, yellowM: 0, worst: null };

  if (shape && shape.length >= 2 && segs.length) {
    const G = 0.02; // bucket ~2 km
    const grid = new Map();
    for (const s of segs) {
      const k = Math.floor(s.lat / G) + ',' + Math.floor(s.lng / G);
      if (!grid.has(k)) grid.set(k, []);
      grid.get(k).push(s);
    }
    const nearest = (pt) => {
      const gx = Math.floor(pt[1] / G), gy = Math.floor(pt[0] / G);
      let best = null, bd = Infinity;
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          const arr = grid.get((gx + dx) + ',' + (gy + dy));
          if (!arr) continue;
          for (const s of arr) {
            const d = haversine(pt[1], pt[0], s.lat, s.lng);
            if (d < bd) { bd = d; best = s; }
          }
        }
      }
      return (best && bd < 1200) ? best : null;
    };

    let run = null;
    let runLen = 0;
    const flush = () => {
      if (run && run.coords.length >= 2) {
        feats.push({ type: 'Feature',
          geometry: { type: 'LineString', coordinates: run.coords },
          properties: { c: run.color, lvl: run.level } });
        if (run.level === 'red') S._trafficSummary.redM += runLen;
        else if (run.level === 'yellow') S._trafficSummary.yellowM += runLen;
        const order = { green: 0, yellow: 1, red: 2 };
        if (!S._trafficSummary.worst || order[run.level] > order[S._trafficSummary.worst]) {
          S._trafficSummary.worst = run.level;
        }
      }
      run = null; runLen = 0;
    };

    for (let i = 0; i < shape.length; i++) {
      const near = nearest(shape[i]);
      const col = near ? TRAFFIC_LEVEL_COLOR[near.level] : null;
      if (!col) {
        if (run) { run.coords.push(shape[i]); flush(); }
        continue;
      }
      if (run && run.color === col) {
        run.coords.push(shape[i]);
        runLen += segDist(shape[i - 1], shape[i]);
      } else {
        if (run) { run.coords.push(shape[i]); flush(); }
        run = { color: col, level: near.level, coords: [shape[i]] };
        runLen = 0;
      }
    }
    if (run) { run.coords.push(shape[shape.length - 1]); flush(); }
  }

  S._routeTrafficData = { type: 'FeatureCollection', features: feats };
  if (src) src.setData(S._routeTrafficData);
  if (window.HT && HT.onTraffic) HT.onTraffic(S._trafficSummary);
}

// ---- Lapor insiden (kemalangan/jam/bahaya/polis) ----
const INCIDENT_ICONS = {
  accident: '💥', jam: '🚗', hazard: '⚠️', police: '🚔',
};
function openReportModal() {
  $('reportmodal').classList.remove('hidden');
}
function reportIncident(type) {
  if (!S.userPos) { toast('Lokasi belum dikesan'); return; }
  const [lng, lat] = S.userPos;
  fetch(TRAFFIC_ENDPOINT + '/incident', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ lat, lng, type }),
  }).then(r => r.json()).then(d => {
    if (d.ok) {
      toast('✅ Insiden dilaporkan — terima kasih!');
      $('reportmodal').classList.add('hidden');
      fetchIncidents(); // papar segera di peta
    } else {
      toast('❌ ' + (d.error || 'Gagal melapor'));
    }
  }).catch(() => toast('❌ Gagal melapor'));
}

// Tarik & papar insiden sekitar di peta (marker emoji)
function fetchIncidents() {
  if (!S.userPos) return;
  const [lng, lat] = S.userPos;
  const d = 0.08;
  const url = `${TRAFFIC_ENDPOINT}/incidents?minLat=${lat-d}&maxLat=${lat+d}&minLng=${lng-d}&maxLng=${lng+d}`;
  fetch(url).then(r => r.json()).then(data => {
    if (!data.ok) return;
    S.incidents = data.incidents || [];
    drawIncidents(S.incidents);
    if (window.HT && HT.onIncidents) HT.onIncidents(S.incidents);
  }).catch(() => {});
}

function drawIncidents(incidents) {
  // buang marker lama
  if (S.incidentMarkers) { S.incidentMarkers.forEach(m => m.remove()); }
  S.incidentMarkers = [];
  incidents.forEach(inc => {
    const el = document.createElement('div');
    el.className = 'incident-marker';
    el.textContent = INCIDENT_ICONS[inc.type] || '⚠️';
    el.style.fontSize = '22px';
    el.style.filter = 'drop-shadow(0 1px 2px rgba(0,0,0,.4))';
    const m = new maplibregl.Marker({ element: el })
      .setLngLat([inc.lng, inc.lat]).addTo(S.map);
    S.incidentMarkers.push(m);
  });
}

// ---- Carian tempat (Nominatim) ----
let searchTimer;
function setupSearch() {
  const q = $('q'), res = $('results'), clear = $('clear');
  q.addEventListener('input', () => {
    clear.style.display = q.value ? 'block' : 'none';
    clearTimeout(searchTimer);
    if (q.value.trim().length < 3) { res.classList.remove('show'); return; }
    searchTimer = setTimeout(() => {
      if (window.HT && HT.search) HT.search(q.value.trim());
      else search(q.value.trim());
    }, 300);
  });
  clear.addEventListener('click', () => {
    q.value=''; clear.style.display='none'; res.classList.remove('show');
  });
}
function search(text) {
  // 0) semak "Tempat Johor" (data terbina dalam — tempat belum ada dalam OSM)
  const extra = (typeof EXTRA_PLACES !== 'undefined' ? EXTRA_PLACES : []).filter(p =>
    p.name.toLowerCase().includes(text.toLowerCase()) ||
    (p.alt || []).some(a => a.toLowerCase().includes(text.toLowerCase()))
  );
  if (extra.length) {
    renderResults(extra.map(p => ({
      display_name: p.name + ', ' + p.addr,
      lon: String(p.lng), lat: String(p.lat),
    })));
    return;
  }
  // 1) semak "Tempat saya" dulu (tempat yang pengguna simpan sendiri)
  const myPlaces = getMyPlaces().filter(p => p.name.toLowerCase().includes(text.toLowerCase()));
  if (myPlaces.length) {
    renderResults(myPlaces.map(p => ({
      display_name: p.name + ', Tempat saya',
      lon: String(p.lng), lat: String(p.lat),
    })));
    return;
  }
  // 1.5) semak pangkalan tempat berkongsi (cloud) — tempat ditambah mana-mana pengguna
  searchCloudPlaces(text);
  // 2) Carian pintar AI — jika ayat lebih dari satu perkataan (niat semula jadi)
  if (text.split(' ').length >= 3 && AI_ENDPOINT) {
    aiSearch(text).then(() => {}).catch(() => {});
    // masih teruskan carian biasa sebagai sandaran selari
  }
  const url = `https://nominatim.openstreetmap.org/search?format=json&limit=7&countrycodes=my&q=${encodeURIComponent(text)}&accept-language=ms`;
  fetch(url, { headers:{ 'Accept':'application/json', 'User-Agent':'HalaTuju/1.0' } })
    .then(r => r.json())
    .then(rs => {
      renderResults(rs);
      // Jika OSM tak jumpa hasil, guna OpenCage (geocoder komersial) sebagai sandaran
      if (!rs || !rs.length) searchGeocode(text);
    })
    .catch(() => searchGeocode(text));
}

// Sandaran: OpenCage (proxy worker, key tersembunyi) — liputan lebih penuh
const GEOCODE_ENDPOINT = 'https://halatuju-geocode.the-emotoy.workers.dev';
function searchGeocode(text) {
  const [lng, lat] = S.userPos || [null, null];
  let url = GEOCODE_ENDPOINT + '/search?q=' + encodeURIComponent(text);
  if (lat && lng) url += '&lat=' + lat + '&lng=' + lng;
  fetch(url).then(r => r.json()).then(d => {
    const places = d.places || [];
    if (!places.length) {
      const res = $('results');
      if (!res.querySelector('.res-item')) {
        res.innerHTML = '<div class="res-item">Tiada hasil</div>';
        res.classList.add('show');
      }
      return;
    }
    renderResults(places.map(p => ({
      display_name: p.formatted || p.name,
      lon: String(p.lng), lat: String(p.lat),
    })));
  }).catch(() => {});
}

// Cari dalam pangkalan tempat berkongsi (cloud) — gabung hasil ke UI
function searchCloudPlaces(text) {
  fetch(PLACES_ENDPOINT + '/search?q=' + encodeURIComponent(text))
    .then(r => r.json())
    .then(d => {
      const places = d.places || [];
      if (!places.length) return;
      // Papar sebagai hasil (gabung dengan hasil OSM nanti)
      const res = $('results');
      // Jika hasil OSM belum tiba, tunjuk tempat cloud dulu
      places.forEach(p => {
        const div = document.createElement('div');
        div.className = 'res-item';
        div.innerHTML = `<div class="name">${escapeHtml(p.name)}</div>
                         <div class="sub">🌐 Pangkalan berkongsi · tekan lama untuk padam</div>`;
        div.onclick = () => {
          setDestination(p.lng, p.lat, p.name);
          res.classList.remove('show');
        };
        // Tekan lama = padam (admin)
        div.addEventListener('contextmenu', e => { e.preventDefault(); askDeletePlace(p); });
        let longPressTimer = null;
        div.addEventListener('touchstart', () => {
          longPressTimer = setTimeout(() => askDeletePlace(p), 700);
        });
        div.addEventListener('touchend', () => clearTimeout(longPressTimer));
        div.addEventListener('touchmove', () => clearTimeout(longPressTimer));
        res.appendChild(div);
      });
      if (!res.classList.contains('show')) res.classList.add('show');
    })
    .catch(() => {}); // senyap
}

// Minta kunci admin & padam tempat salah
function askDeletePlace(p) {
  const key = prompt('Padam "' + p.name + '"?\nMasukkan kunci admin:');
  if (!key) return;
  fetch(PLACES_ENDPOINT + '/delete', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: p.id, key: key.trim() }),
  }).then(r => r.json()).then(d => {
    if (d.ok) {
      toast('🗑️ "' + p.name + '" dipadam');
      // segarkan hasil
      const res = $('results');
      res.classList.remove('show');
    } else {
      toast('❌ ' + (d.error || 'Gagal padam'));
    }
  }).catch(() => toast('❌ Gagal padam'));
}

// ---- Carian pintar AI (Cloudflare Workers) ----
// URL worker (AI tersembunyi server-side). Kosong = AI dimatikan.
const AI_ENDPOINT = 'https://halatuju-ai.the-emotoy.workers.dev/smartsearch';

async function aiSearch(text) {
  const [lng, lat] = S.userPos || [null, null];
  const body = { text };
  if (lat && lng) { body.lat = lat; body.lng = lng; }
  try {
    const resp = await fetch(AI_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const d = await resp.json();
    if (!d.ok || !d.result) return;
    const r = d.result;
    // laksana tindakan berdasarkan hasil AI
    switch (r.action) {
      case 'navigate_home':
        goHome();
        return;
      case 'park_car':
        toggleParking();
        return;
      case 'find_car':
        toggleParking();
        return;
      case 'search':
      default: {
        // Jika query kosong tapi category/amenity ada, guna amenity sebagai kata kunci
        let query = r.query;
        if (!query && r.amenity) {
          query = r.amenity.replace(/_/g, ' ');
        }
        if (!query && r.category) {
          const catMap = { fuel:'stesen minyak', food:'restoran', worship:'masjid', health:'klinik', school:'sekolah', atm:'atm', shopping:'kedai', tourism:'tempat menarik' };
          query = catMap[r.category] || r.category;
        }
        if (query) {
          toast('🤖 "' + query + '"', 2000);
          searchPOIByText(query, r.amenity);
        }
        return;
      }
    }
  } catch(e) {
    // AI gagal — senyap, carian biasa dah jadi sandaran
  }
}

// Carian berasaskan teks (guna Photon + filter amenity kalau ada)
function searchPOIByText(query, amenity) {
  const [lng, lat] = S.userPos || [null, null];
  const url = `https://photon.komoot.io/api/?q=${encodeURIComponent(query)}${lat && lng ? `&lat=${lat}&lon=${lng}` : ''}&limit=8`;
  fetch(url, { headers:{ 'Accept':'application/json', 'User-Agent':'HalaTuju/1.0' } })
    .then(r => r.json())
    .then(d => {
      let feats = d.features || [];
      if (amenity) feats = feats.filter(f => (f.properties || {}).osm_value === amenity);
      const res = $('results');
      res.innerHTML = '';
      if (!feats.length) { res.innerHTML = '<div class="res-item">Tiada hasil</div>'; }
      feats.slice(0, 8).forEach(f => {
        const p = f.properties || {};
        // Photon kadang pulangkan geometry null — skip untuk elak crash
        if (!f.geometry || !f.geometry.coordinates) return;
        const [lon, lat2] = f.geometry.coordinates;
        if (lon == null || lat2 == null) return;
        const name = p.name || query;
        const div = document.createElement('div');
        div.className = 'res-item';
        div.innerHTML = `<div class="name">${escapeHtml(name)}</div>
                         <div class="sub">${escapeHtml(p.street || p.city || p.country || '')}</div>`;
        div.onclick = () => {
          setDestination(lon, lat2, name);
          res.classList.remove('show');
        };
        res.appendChild(div);
      });
      res.classList.add('show');
    })
    .catch(() => toast('Carian gagal. Cuba lagi.'));
}
function renderResults(rs) {
  const res = $('results');
  res.innerHTML = '';
  if (!rs.length) { res.innerHTML = '<div class="res-item">Tiada hasil</div>'; }
  rs.forEach(r => {
    const div = document.createElement('div');
    div.className = 'res-item';
    const sub = r.display_name.split(',').slice(0,3).join(',');
    div.innerHTML = `<div class="name">${escapeHtml(r.display_name.split(',')[0])}</div>
                     <div class="sub">${escapeHtml(sub)}</div>`;
    div.onclick = () => {
      const lng = parseFloat(r.lon), lat = parseFloat(r.lat), nm = r.display_name.split(',')[0];
      if (S.addStopMode && S.dest) {
        addStop(lng, lat, nm);
        S.addStopMode = false;
        toast('+ Hentian: ' + nm);
      } else {
        setDestination(lng, lat, nm);
      }
      res.classList.remove('show'); $('q').value = ''; $('clear').style.display='none';
    };
    res.appendChild(div);
  });
  res.classList.add('show');
  // Auto-index: senyap simpan hasil carian yang jumpa ke pangkalan berkongsi
  // supaya kawasan (cth. Senai/Kulai/Skudai) makin lengkap untuk pengguna lain.
  autoIndexResults(rs);
}

// Hantar hasil carian berjaya ke pangkalan berkongsi (dedup di server)
function autoIndexResults(rs) {
  const places = rs
    .filter(r => r.lat && r.lon)
    .map(r => ({
      name: r.display_name.split(',')[0].trim(),
      lat: parseFloat(r.lat),
      lng: parseFloat(r.lon),
    }))
    .slice(0, 7); // maks 7
  if (!places.length) return;
  fetch(PLACES_ENDPOINT + '/index', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ places }),
  }).catch(() => {}); // senyap
}

// ---- POI cepat (Photon + tapisan kategori) ----
// Pemetaan: kunci butang -> [kata kunci carian Photon, osm_value yang diterima]
const POI_MAP = {
  masjid:  { q: 'masjid', value: 'place_of_worship' },
  fuel:    { q: 'stesen minyak', value: 'fuel' },
  clinic:  { q: 'klinik', value: 'clinic' },
  atm:     { q: 'atm', value: 'atm' },
  school:  { q: 'sekolah', value: 'school' },
  hospital:{ q: 'hospital', value: 'hospital' },
};

// Warna & ikon jenama stesen minyak (untuk paparan berjenama)
const FUEL_BRANDS = [
  { match: /petronas/i,    name: 'Petronas',  color: '#00a651' },
  { match: /shell/i,       name: 'Shell',     color: '#fdd116' },
  { match: /petron/i,      name: 'Petron',    color: '#d2232a' },
  { match: /bhp/i,         name: 'BHPetrol',  color: '#f7901e' },
  { match: /caltex/i,      name: 'Caltex',    color: '#e31e24' },
  { match: /petronas|mesra/i, name: 'Petronas', color: '#00a651' },
];
function fuelBrand(name) {
  const n = name || '';
  for (const b of FUEL_BRANDS) if (b.match.test(n)) return b;
  return null;
}
function searchPOI(key) {
  if (!S.userPos) { toast('Lokasi belum dikesan. Tunggu isyarat GPS…'); return; }
  const [lng, lat] = S.userPos;
  const def = POI_MAP[key] || { q: key, value: key };
  const url = `https://photon.komoot.io/api/?q=${encodeURIComponent(def.q)}&lat=${lat}&lon=${lng}&limit=20`;
  toast('Mencari…', 6000);
  fetch(url, { headers:{ 'Accept':'application/json', 'User-Agent':'HalaTuju/1.0' } })
    .then(r => r.json())
    .then(d => {
      const features = (d.features || []).filter(f => {
        const p = f.properties || {};
        return p.osm_value === def.value || (def.value === 'place_of_worship' && p.osm_value === 'place_of_worship');
      });
      const res = $('results');
      res.innerHTML = '';
      if (!features.length) { res.innerHTML = '<div class="res-item">Tiada hasil berdekatan</div>'; }
      features.slice(0, 8).forEach(f => {
        const p = f.properties;
        if (!f.geometry || !f.geometry.coordinates) return;
        const [lon, lat2] = f.geometry.coordinates;
        if (lon == null || lat2 == null) return;
        const name = p.name || def.q;
        const dist = fmtDist(haversine(lat, lng, lat2, lon));
        const div = document.createElement('div');
        div.className = 'res-item';
        // Stesen minyak: papar ikon berjenama berwarna
        let brandIcon = '';
        if (key === 'fuel') {
          const b = fuelBrand(name);
          if (b) brandIcon = `<span class="brand-dot" style="background:${b.color}"></span>`;
        }
        div.innerHTML = `<div class="name">${brandIcon}${escapeHtml(name)}</div>
                         <div class="sub">${dist} dari lokasi anda</div>`;
        div.onclick = () => {
          setDestination(lon, lat2, name);
          res.classList.remove('show');
        };
        res.appendChild(div);
      });
      res.classList.add('show');
    })
    .catch(() => toast('Carian POI gagal. Cuba lagi.'));
}

// ---- Berhenti sepanjang laluan (stesen minyak / surau / R&R) ----
// Cari POI berdekatan laluan aktif (bukan cuma lokasi semasa), papar jarak
// lencongan dari laluan supaya pengguna pilih yang paling sesuai.
function searchAlongRoute(category) {
  if (!S.route || !S.route.shape.length) { toast('Tiada laluan aktif'); return; }
  const [clng, clat] = S.userPos || [null, null];
  // Ambil titik tengah laluan sebagai pusat carian (lebih luas dari lokasi)
  const shape = S.route.shape;
  const mid = shape[Math.floor(shape.length / 2)];
  const [mlng, mlat] = mid;
  const def = POI_MAP[category] || { q: category, value: category };
  const url = `https://photon.komoot.io/api/?q=${encodeURIComponent(def.q)}&lat=${mlat}&lon=${mlng}&limit=30`;
  toast('Mencari sepanjang laluan…', 6000);
  fetch(url, { headers:{ 'Accept':'application/json', 'User-Agent':'HalaTuju/1.0' } })
    .then(r => r.json())
    .then(d => {
      const feats = (d.features || []).filter(f => {
        const p = f.properties || {};
        return (p.osm_value === def.value) || (def.value === 'place_of_worship' && p.osm_value === 'place_of_worship');
      });
      // Kira jarak dari laluan (garis) untuk setiap POI
      const res = $('results');
      res.innerHTML = '';
      if (!feats.length) { res.innerHTML = '<div class="res-item">Tiada hasil sepanjang laluan</div>'; }
      const withDetour = feats
        .filter(f => f.geometry && f.geometry.coordinates)
        .map(f => {
          const [lon, lat2] = f.geometry.coordinates;
          const detour = distToShape([lon, lat2], shape); // meter lencongan
          return { f, lon, lat2, name: (f.properties.name || def.q), detour };
        })
        .sort((a, b) => a.detour - b.detour)
        .slice(0, 10);
      withDetour.forEach(item => {
        const div = document.createElement('div');
        div.className = 'res-item';
        div.innerHTML = `<div class="name">${escapeHtml(item.name)}</div>
                         <div class="sub">+${fmtDist(item.detour)} lencongan · ${fmtDist(haversine(clat||mlat, clng||mlng, item.lat2, item.lon))} dari sini</div>`;
        div.onclick = () => {
          addStop(item.lon, item.lat2, item.name);
          res.classList.remove('show');
        };
        res.appendChild(div);
      });
      res.classList.add('show');
    })
    .catch(() => toast('Carian gagal. Cuba lagi.'));
}

// Jarak terdekat dari titik ke garisan laluan (meter)
function distToShape(pt, shape) {
  let min = Infinity;
  for (let i = 0; i < shape.length - 1; i++) {
    const d = distToSegment(pt, shape[i], shape[i+1]);
    if (d < min) min = d;
  }
  return min;
}
function distToSegment(p, a, b) {
  const [x, y] = p, [x1, y1] = a, [x2, y2] = b;
  const dx = x2 - x1, dy = y2 - y1;
  const len2 = dx*dx + dy*dy;
  let t = len2 ? ((x - x1)*dx + (y - y1)*dy) / len2 : 0;
  t = Math.max(0, Math.min(1, t));
  const px = x1 + t*dx, py = y1 + t*dy;
  return haversine(y, x, py, px);
}

// ---- Carian suara (Web Speech API) ----
let recognition = null;
function setupVoiceSearch() {
  const mic = $('micbtn');
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) { mic.style.display = 'none'; return; }
  recognition = new SR();
  recognition.lang = 'ms-MY';
  recognition.interimResults = false;
  recognition.maxAlternatives = 1;

  recognition.onresult = (event) => {
    const text = event.results[0][0].transcript;
    $('q').value = text;
    $('clear').style.display = 'block';
    if (text.trim().length >= 2) {
      if (window.HT && HT.search) HT.search(text.trim());
      else search(text.trim());
    }
    mic.classList.remove('recording');
  };
  recognition.onerror = () => {
    mic.classList.remove('recording');
    toast('Carian suara gagal. Cuba lagi.');
  };
  recognition.onend = () => mic.classList.remove('recording');

  mic.addEventListener('click', () => {
    if (mic.classList.contains('recording')) {
      recognition.stop();
      mic.classList.remove('recording');
      return;
    }
    mic.classList.add('recording');
    toast('🎤 Bercakap sekarang…', 4000);
    try { recognition.start(); } catch(e) {}
  });
}

// ---- Kegemaran (localStorage) ----
function getFavs() {
  try { return JSON.parse(localStorage.getItem('halaTuju.favs') || '[]'); }
  catch(e) { return []; }
}
function saveFavs(favs) { localStorage.setItem('halaTuju.favs', JSON.stringify(favs)); }
function addFav() {
  if (!S.dest) { toast('Tiada destinasi untuk disimpan'); return; }
  let favs = getFavs();
  const exists = favs.some(f => f.lat === S.dest.lat && f.lng === S.dest.lng);
  if (exists) { toast('Sudah ada dalam kegemaran'); return; }
  favs.push({ name: S.dest.name, lat: S.dest.lat, lng: S.dest.lng });
  if (favs.length > 20) favs = favs.slice(-20);
  saveFavs(favs);
  renderFavs();
  toast('⭐ Disimpan ke kegemaran');
}
function removeFav(idx) {
  let favs = getFavs();
  favs.splice(idx, 1);
  saveFavs(favs);
  renderFavs();
}
function renderFavs() {
  const favs = getFavs();
  const bar = $('favbar');
  const list = $('favlist');
  if (!favs.length) { bar.classList.add('hidden'); return; }
  bar.classList.remove('hidden');
  list.innerHTML = '';
  favs.forEach((f, i) => {
    const div = document.createElement('div');
    div.className = 'fav-item';
    div.innerHTML = `<span>⭐ ${escapeHtml(f.name)}</span><span class="del" data-i="${i}">✕</span>`;
    div.addEventListener('click', e => {
      if (e.target.classList.contains('del')) { removeFav(i); return; }
      setDestination(f.lng, f.lat, f.name);
    });
    list.appendChild(div);
  });
}

// ---- Rumah (satu ketik) ----
function getHome() {
  try { return JSON.parse(localStorage.getItem('halaTuju.home') || 'null'); }
  catch(e) { return null; }
}
function goHome() {
  const home = getHome();
  if (!home) {
    // belum set -> set lokasi semasa sebagai rumah (tanpa dialog yang menghalang)
    if (!S.userPos) { toast('Lokasi belum dikesan. Tunggu isyarat GPS…'); return; }
    localStorage.setItem('halaTuju.home', JSON.stringify({ lat: S.userPos[1], lng: S.userPos[0], name: 'Rumah' }));
    toast('🏠 Rumah disimpan (tekan sekali lagi untuk pandu balik)');
    return;
  }
  setDestination(home.lng, home.lat, home.name);
}

// ---- Parkir (ingat lokasi kereta) ----
function getParking() {
  try { return JSON.parse(localStorage.getItem('halaTuju.parking') || 'null'); }
  catch(e) { return null; }
}
function toggleParking() {
  const park = getParking();
  if (park) {
    // sudah ada parkir -> pandu ke kereta
    setDestination(park.lng, park.lat, 'Kereta saya');
  } else {
    // belum ada -> simpan lokasi semasa
    if (!S.userPos) { toast('Lokasi belum dikesan. Tunggu isyarat GPS…'); return; }
    localStorage.setItem('halaTuju.parking', JSON.stringify({ lat: S.userPos[1], lng: S.userPos[0] }));
    toast('🅿️ Lokasi kereta disimpan');
  }
}

// ---- Sejarah (auto-simpan destinasi terakhir) ----
function getHistory() {
  try { return JSON.parse(localStorage.getItem('halaTuju.history') || '[]'); }
  catch(e) { return []; }
}
function addHistory(name, lat, lng) {
  let hist = getHistory();
  hist = hist.filter(h => !(Math.abs(h.lat-lat) < 0.0001 && Math.abs(h.lng-lng) < 0.0001));
  hist.unshift({ name, lat, lng });
  if (hist.length > 5) hist = hist.slice(0, 5);
  localStorage.setItem('halaTuju.history', JSON.stringify(hist));
  renderHistory();
}
function renderHistory() {
  const hist = getHistory();
  const bar = $('histbar');
  const list = $('histlist');
  if (!hist.length) { bar.classList.add('hidden'); return; }
  bar.classList.remove('hidden');
  list.innerHTML = '';
  hist.forEach(h => {
    const div = document.createElement('div');
    div.className = 'hist-item';
    div.textContent = '🕘 ' + h.name;
    div.onclick = () => setDestination(h.lng, h.lat, h.name);
    list.appendChild(div);
  });
}

// ---- Tambah tempat (Tempat saya + sumbang ke OSM) ----
let addPlacePos = null; // [lng, lat] lokasi dipilih untuk tambah

// Endpoint pangkalan tempat berkongsi (cloud)
const PLACES_ENDPOINT = 'https://halatuju-places.the-emotoy.workers.dev';

function getMyPlaces() {
  try { return JSON.parse(localStorage.getItem('halaTuju.myplaces') || '[]'); }
  catch(e) { return []; }
}
function saveMyPlaces(places) { localStorage.setItem('halaTuju.myplaces', JSON.stringify(places)); }

function openAddPlace(lng, lat) {
  addPlacePos = [lng, lat];
  $('addplace-coords').textContent = 'Lokasi: ' + lat.toFixed(5) + ', ' + lng.toFixed(5);
  $('addplace-name').value = '';
  // Isi kotak koordinat dengan lokasi semasa (boleh diedit pengguna)
  $('addplace-latlng').value = lat.toFixed(6) + ', ' + lng.toFixed(6);
  // reset dropdown & input custom
  $('addplace-type').value = 'shop';
  $('addplace-custom-type').value = '';
  $('addplace-custom-type').classList.add('hidden');
  $('addplacemodal').classList.remove('hidden');
  setTimeout(() => $('addplace-name').focus(), 100);
}
function closeAddPlace() {
  $('addplacemodal').classList.add('hidden');
  addPlacePos = null;
}

// Parse koordinat dari kotak input (sokong "lat, lng" atau "lat lng")
function parseLatLng(str) {
  if (!str) return null;
  const parts = str.split(/[,;\s]+/).map(s => parseFloat(s.trim())).filter(n => !isNaN(n));
  if (parts.length < 2) return null;
  const lat = parts[0], lng = parts[1];
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
  return { lat, lng };
}

function saveMyPlace() {
  const name = $('addplace-name').value.trim();
  if (!name) { toast('Sila masukkan nama tempat'); return; }
  if (!addPlacePos) { toast('Tiada lokasi dipilih'); return; }
  const type = resolveType();

  // Guna koordinat manual jika pengguna isi kotak
  let lat = addPlacePos[1], lng = addPlacePos[0];
  const manual = parseLatLng($('addplace-latlng').value);
  if (manual) {
    lat = manual.lat; lng = manual.lng;
    addPlacePos = [lng, lat];
    $('addplace-coords').textContent = 'Lokasi: ' + lat.toFixed(5) + ', ' + lng.toFixed(5);
  }

  // 1) simpan lokal (offline)
  let places = getMyPlaces();
  places.push({ name, lat, lng, type });
  saveMyPlaces(places);

  // 2) simpan ke cloud (semua pengguna dapat)
  fetch(PLACES_ENDPOINT + '/add', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, lat, lng, type }),
  }).then(r => r.json()).then(d => {
    if (d.duplicate) {
      toast('ℹ️ "' + name + '" sudah wujud dalam pangkalan');
    } else if (d.ok) {
      toast('✅ "' + name + '" disimpan — boleh dicari semua orang');
    }
  }).catch(() => {
    toast('✅ "' + name + '" disimpan (lokal sahaja)');
  });

  closeAddPlace();
}

// Dapatkan jenis tempat; kalau "custom", guna teks yang ditaip pengguna
function resolveType() {
  const sel = $('addplace-type').value;
  if (sel === 'custom') {
    const custom = $('addplace-custom-type').value.trim();
    return custom ? ('custom:' + custom) : 'other';
  }
  return sel;
}

function contributeToOSM() {
  if (!addPlacePos) { toast('Tiada lokasi dipilih'); return; }
  const name = $('addplace-name').value.trim();
  const type = $('addplace-type').value;
  // Buka editor OSM rasmi di koordinat tepat (iD editor) — pengguna login & simpan di sana
  const url = `https://www.openstreetmap.org/edit?editor=id#map=19/${addPlacePos[1]}/${addPlacePos[0]}`;
  window.open(url, '_blank');
  toast('Editor OSM dibuka — lengkapkan & simpan di sana', 6000);
  closeAddPlace();
}

function setupAddPlace() {
  $('addplacebtn').addEventListener('click', () => {
    if (!S.userPos) { toast('Lokasi belum dikesan. Tunggu isyarat GPS…'); return; }
    // guna lokasi semasa sebagai titik awal
    openAddPlace(S.userPos[0], S.userPos[1]);
  });
  $('addplace-save').addEventListener('click', saveMyPlace);
  $('addplace-osm').addEventListener('click', contributeToOSM);
  $('addplace-cancel').addEventListener('click', closeAddPlace);
  // Tunjuk/sembunyi input custom bila pilih "Custom"
  $('addplace-type').addEventListener('change', () => {
    const isCustom = $('addplace-type').value === 'custom';
    $('addplace-custom-type').classList.toggle('hidden', !isCustom);
    if (isCustom) $('addplace-custom-type').focus();
  });
  // tutup bila ketik luar modal
  $('addplacemodal').addEventListener('click', e => {
    if (e.target === $('addplacemodal')) closeAddPlace();
  });
}

// ---- Tetapkan destinasi ----
function setDestination(lng, lat, name) {
  S.dest = { lng, lat, name };
  if (window.HT && HT.hideCard) HT.hideCard();
  if (S.destinationMarker) S.destinationMarker.remove();
  S.destinationMarker = new maplibregl.Marker({ color:'#e53935' })
    .setLngLat([lng, lat]).addTo(S.map);
  // auto-simpan sejarah (kecuali "Rumah"/"Kereta saya" yang bukan carian sebenar)
  if (name && name !== 'Rumah' && name !== 'Kereta saya' && name !== 'Titik dipilih') {
    addHistory(name, lat, lng);
  }
  if (!S.userPos) { toast('Lokasi belum dikesan. Tunggu isyarat GPS…'); return; }
  fetchRoute(S.userPos, [lng, lat]);
  renderStops();
}

// ---- Multi-stop: papar & urus hentian ----
function renderStops() {
  const bar = $('stopsbar');
  if (!bar) return;
  bar.innerHTML = '';
  if (!S.stops.length) { bar.classList.add('hidden'); return; }
  bar.classList.remove('hidden');
  S.stops.forEach((st, i) => {
    const chip = document.createElement('div');
    chip.className = 'stop-chip';
    chip.innerHTML = `<span class="stop-num">${i+1}</span><span class="stop-name">${escapeHtml(st.name || 'Hentian')}</span><button class="stop-del" data-i="${i}">×</button>`;
    chip.querySelector('.stop-del').onclick = () => {
      S.stops.splice(i, 1);
      renderStops();
      if (S.dest && S.userPos) fetchRoute(S.userPos, [S.dest.lng, S.dest.lat]);
    };
    bar.appendChild(chip);
  });
}

// Tambah hentian: pengguna cari destinasi seterusnya (masuk sebagai hentian)
function addStop(lng, lat, name) {
  S.stops.push({ lng, lat, name });
  renderStops();
  if (S.dest && S.userPos) fetchRoute(S.userPos, [S.dest.lng, S.dest.lat]);
  else toast('Tetapkan destinasi akhir dulu');
}

// ---- Baca pilihan routing dari UI ----
function getRouteOptions() {
  const modeEl = document.querySelector('input[name="mode"]:checked');
  const travelEl = document.querySelector('.travel.active');
  return {
    mode: modeEl ? modeEl.value : 'fastest',
    travel: travelEl ? travelEl.dataset.travel : 'auto',
    avoidToll: $('avoidToll').checked,
    avoidHighway: $('avoidHighway').checked,
  };
}

// =====================================================================
// #1  ROUTING BERLAPIS (FAILOVER)
// Valhalla awam ialah server demo komuniti: tiada SLA, ada rate limit,
// boleh mati bila-bila. Satu titik kegagalan = seluruh navigasi mati.
// Rantaian: Valhalla -> OSRM FOSSGIS -> OSRM project-osrm.
// =====================================================================
async function fetchWithTimeout(url, opts, ms) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  try { return await fetch(url, Object.assign({}, opts, { signal: ctl.signal })); }
  finally { clearTimeout(t); }
}

// Valhalla: arahan paling kaya (exit number, toward, verbal post-instruction)
async function routeValhalla(locations, costing, costOpts) {
  const body = {
    locations: locations,
    costing: costing,
    costing_options: { [costing]: costOpts },
    directions_options: { units: 'kilometers' },
    alternates: (costing === 'auto' || costing === 'auto_shorter') ? 2 : 0,
  };
  const resp = await fetchWithTimeout('https://valhalla1.openstreetmap.de/route', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }, 9000);
  if (!resp.ok) throw new Error('HTTP ' + resp.status);
  const d = await resp.json();
  if (!d.trip) throw new Error('NO_ROUTE');
  const routes = [d.trip];
  if (d.alternates) d.alternates.forEach(a => routes.push(a.trip));
  return routes.map(parseTrip);
}

// OSRM: fallback. Tiada exit number, tapi geometri + masa per-step tepat.
const OSRM_MOD = {
  'uturn': 12, 'sharp right': 11, 'right': 10, 'slight right': 9,
  'straight': 7, 'slight left': 16, 'left': 15, 'sharp left': 14,
};
function parseOsrmTrip(r) {
  const shape = r.geometry.coordinates.map(c => [c[0], c[1]]);
  const steps = [];
  let cursor = 0;
  r.legs.forEach(leg => {
    (leg.steps || []).forEach(st => {
      const m = st.maneuver || {};
      let type;
      if (m.type === 'arrive') type = 4;
      else if (m.type === 'depart') type = 1;
      else if (m.type === 'roundabout' || m.type === 'rotary') type = 26;
      else if (m.type === 'exit roundabout' || m.type === 'exit rotary') type = 27;
      else if (m.type === 'merge') type = 25;
      else if (m.type === 'on ramp' || m.type === 'off ramp') type = 17;
      else if (m.type === 'fork' || m.type === 'end of road' || m.type === 'continue' || m.type === 'new name') type = OSRM_MOD[m.modifier] || 7;
      else type = OSRM_MOD[m.modifier] || 7;
      // beginIndex: titik shape terdekat dengan lokasi maneuver (cari ke depan sahaja)
      let bi = cursor;
      if (m.location) {
        let bd = Infinity;
        const lim = Math.min(shape.length, cursor + 600);
        for (let i = cursor; i < lim; i++) {
          const d = segDist([m.location[0], m.location[1]], shape[i]);
          if (d < bd) { bd = d; bi = i; }
        }
      }
      steps.push({
        type: type,
        text: (MANEUVER[type] || ['Terus','straight'])[0],
        dir: (MANEUVER[type] || ['Terus','straight'])[1],
        beginIndex: bi,
        endIndex: bi,
        time: st.duration || 0,
        distance: st.distance || 0,
        location: shape[bi] || shape[0],
        name: st.name || '',
        exitNumber: null,
        toward: m.exit ? String(m.exit) : null,
        postInstr: '',
        // Panduan lorong (lane guidance): OSRM pulangkan 'lanes' pada persimpangan
        // pertama langkah bila data jalan tersedia. Tiada data = null (UI sembunyi).
        lanes: (st.intersections && st.intersections[0] && st.intersections[0].lanes) || null,
      });
      cursor = bi;
    });
  });
  for (let i = 0; i < steps.length - 1; i++) steps[i].endIndex = steps[i + 1].beginIndex;
  if (steps.length) steps[steps.length - 1].endIndex = shape.length - 1;
  return { shape: shape, steps: steps, distance: r.distance, duration: r.duration };
}

function routeOsrm(base, locations, costing) {
  const profile = costing === 'pedestrian' ? 'foot' : costing === 'bicycle' ? 'bike' : 'driving';
  const coords = locations.map(l => l.lon + ',' + l.lat).join(';');
  const url = base + '/route/v1/' + profile + '/' + coords +
    '?overview=full&geometries=geojson&steps=true&alternatives=true';
  return fetchWithTimeout(url, {}, 9000).then(resp => {
    if (!resp.ok) throw new Error('HTTP ' + resp.status);
    return resp.json();
  }).then(d => {
    if (d.code !== 'Ok' || !d.routes || !d.routes.length) throw new Error(d.code || 'NO_ROUTE');
    return d.routes.map(parseOsrmTrip);
  });
}

const ROUTE_PROVIDERS = [
  { name: 'valhalla',     run: (loc, c, o) => routeValhalla(loc, c, o) },
  { name: 'osrm-fossgis', run: (loc, c, o) => routeOsrm('https://routing.openstreetmap.de/routed-car', loc, c) },
  { name: 'osrm-project', run: (loc, c, o) => routeOsrm('https://router.project-osrm.org', loc, c) },
];

async function routeWithFailover(locations, costing, costOpts) {
  const errors = [];
  for (let i = 0; i < ROUTE_PROVIDERS.length; i++) {
    const pr = ROUTE_PROVIDERS[i];
    try {
      const t0 = Date.now();
      const routes = await pr.run(locations, costing, costOpts);
      if (routes && routes.length) {
        const ms = Date.now() - t0;
        if (i > 0) telLog('route_failover', pr.name + ' ganti selepas ' + errors.join('|') + ' (' + ms + 'ms)');
        S._routeProvider = pr.name;
        return { routes: routes, reason: null };
      }
      errors.push(pr.name + ':empty');
    } catch (e) {
      const msg = (e && e.name === 'AbortError') ? 'timeout' : ((e && e.message) || 'error');
      errors.push(pr.name + ':' + msg);
    }
  }
  telLog('route_all_failed', errors.join(' | '));
  return { routes: [], reason: 'Semua pelayan laluan tidak dapat dihubungi. Semak internet & cuba lagi.' };
}

// ---- Fetch route — sokong multi-stop (waypoints) ----
async function fetchRoute(from, to) {
  const opts = getRouteOptions();
  // pemetaan mod perjalanan -> costing Valhalla
  // NOTA: Valhalla TIADA "shortest". Paling dekat = "auto_shorter".
  let costing = 'auto';
  if (opts.travel === 'pedestrian') costing = 'pedestrian';
  else if (opts.travel === 'bicycle') costing = 'bicycle';
  else if (opts.mode === 'shortest') costing = 'auto_shorter';

  const costOpts = {};
  if (costing === 'auto' || costing === 'auto_shorter') {
    if (opts.avoidToll) costOpts.use_tolls = 0.0;
    if (opts.avoidHighway) costOpts.use_highways = 0.0;
  }

  // Bina senarai lokasi: asal -> hentian (ikut turutan) -> destinasi
  const locations = [{ lat: from[1], lon: from[0] }];
  S.stops.forEach(st => locations.push({ lat: st.lat, lon: st.lng }));
  locations.push({ lat: to[1], lon: to[0] });

  // Semasa navigasi, jangan tunjuk toast (reroute senyap)
  if (!S.navigating) toast('Mengira laluan…', 6000);
  try {
    // #1 Failover berlapis: Valhalla -> OSRM FOSSGIS -> OSRM project-osrm
    const res = await routeWithFailover(locations, costing, costOpts);
    if (!res.routes.length) {
      telLog('route_status', res.reason || 'NO_ROUTE_FOUND');
      toast(res.reason || 'Tiada laluan ditemui ke destinasi ini');
      return;
    }
    S.allRoutes = res.routes;
    S.route = S.allRoutes[0];
    S.steps = S.route.steps;
    S.stepIdx = 0;
    // Route baru (termasuk reroute) — reset progres monotonik
    S._maxShapeIdx = null;
    S._lastBoundF = null;
    drawRoute(S.route);
    // Warna trafik pada laluan baharu (data crowd-source sedia ada).
    buildRouteTraffic();
    // Semasa navigasi (reroute), JANGAN buka panel laluan / zoom keluar —
    // gerak kerja Waze/Maps: reroute senyap di latar, paparan kekal pada anak panah.
    if (S.navigating) {
      // PENTING: reset interpolasi anak panah. Tanpa ini arrowPrev/arrowCur masih
      // pegang posisi laluan LAMA -> anak panah terbang merentas peta dan
      // sempadan kelabu/ungu jadi "terabur" selepas reroute.
      resetArrowForNewRoute();
      if (S.userPos) smoothMoveTo(S.userPos, S.heading, { instant: true });
      updateNavigation();
    } else {
      showRouteSummary();
      showAlternates();
      if (window.HT && HT.onRoute) HT.onRoute(S.route, S.allRoutes);
    }
  } catch(e) {
    telLog('route_fail', (e && e.message) || 'fetchRoute gagal');
    toast('Gagal mendapatkan laluan. Semak sambungan internet.');
  }
}

function parseTrip(trip) {
  const shape = decodePolyline6(trip.legs[0].shape);
  const steps = trip.legs[0].maneuvers.map(m => ({
    type: m.type,
    text: (MANEUVER[m.type] || ['Terus','straight'])[0],
    dir: (MANEUVER[m.type] || ['Terus','straight'])[1],
    beginIndex: m.begin_shape_index,
    endIndex: m.end_shape_index,
    time: m.time || 0,             // saat Valhalla anggap untuk segmen ini (ikut had jalan)
    location: shape[m.begin_shape_index] || shape[0],
    name: (m.street_names && m.street_names[0]) || '',
    // Panduan susur (exit number) + arah papan tanda (toward)
    exitNumber: m.sign && m.sign.exit_branch_elements ? m.sign.exit_branch_elements[0].text : null,
    toward: m.sign && m.sign.exit_toward_elements ? m.sign.exit_toward_elements.map(e => e.text).join('/') : null,
    postInstr: m.verbal_post_transition_instruction || '',
    // Valhalla tidak menyertakan data lorong dalam respons standard.
    lanes: null,
  }));
  return {
    shape, steps,
    distance: trip.summary.length * 1000,   // km -> m
    duration: trip.summary.time,            // saat
  };
}

// Jalankan fn bila source 'route' benar-benar wujud.
// Tanpa ini: kalau laluan dikira SEBELUM style selesai dimuat (rangkaian
// perlahan / sejurus buka app), drawRoute() senyap gagal dan pengguna
// nampak peta kosong tanpa laluan walaupun laluan sudah dikira.
function whenRouteReady(fn) {
  if (!S.map) return;
  if (S.map.getSource('route')) { fn(); return; }
  if (S.map.loaded()) {
    addRouteLayers();
    if (S.map.getSource('route')) fn();
    return;
  }
  S.map.once('load', () => {
    addRouteLayers();
    if (S.map.getSource('route')) fn();
  });
}

function drawRoute(route) {
  whenRouteReady(() => {
    const src = S.map.getSource('route');
    const travelledSrc = S.map.getSource('route-travelled');
    const shape = route.shape;
    // Baki laluan (ungu) + laluan dah dilalui (kelabu)
    if (src) src.setData(lineGeoJSON(shape, 0));
    if (travelledSrc) travelledSrc.setData(emptyLine());
    // Semasa navigasi, jangan fitBounds (akan zoom keluar dari anak panah)
    if (S.navigating) return;
    const bounds = shape.reduce((b,c)=>b.extend(c),
      new maplibregl.LngLatBounds(shape[0], shape[0]));
    S.map.fitBounds(bounds, { padding: 80 });
  });
}

function lineGeoJSON(shape, fromIdx) {
  const coords = shape.slice(fromIdx);
  return { type:'FeatureCollection', features: coords.length >= 2 ? [{ type:'Feature',
    geometry:{ type:'LineString', coordinates: coords }, properties:{} }] : [] };
}

// Kemaskini warna laluan masa navigasi: bahagian dah dilalui → kelabu
// Indeks PECAHAN di sepanjang laluan: pos diproyeksikan ke segmen terhampir.
// Dipakai untuk sempadan kelabu/ungu yang BERLUNCUR licin (bukan lompat per-titik).
function fracIdxAlong(shape, pos) {
  let best = 0, bd = Infinity;
  for (let i = 0; i < shape.length - 1; i++) {
    const ax = shape[i][0], ay = shape[i][1], bx = shape[i+1][0], by = shape[i+1][1];
    const dx = bx - ax, dy = by - ay;
    const len2 = dx*dx + dy*dy || 1e-12;
    let t = ((pos[0]-ax)*dx + (pos[1]-ay)*dy) / len2;
    t = Math.max(0, Math.min(1, t));
    const px = ax + dx*t, py = ay + dy*t;
    const d = (pos[0]-px)*(pos[0]-px) + (pos[1]-py)*(pos[1]-py);
    if (d < bd) { bd = d; best = i; }
  }
  const ax = shape[best][0], ay = shape[best][1], bx = shape[best+1][0], by = shape[best+1][1];
  const dx = bx-ax, dy = by-ay, len2 = dx*dx+dy*dy || 1e-12;
  let t = ((pos[0]-ax)*dx + (pos[1]-ay)*dy) / len2;
  t = Math.max(0, Math.min(1, t));
  return best + t;
}

// Sempadan kelabu/ungu dengan POSISI PECAHAN: kedua-dua garisan bertemu tepat
// pada titik sama (tiada jurang), dan sempadan meluncur licin ikut anak panah.
function updateTravelledRouteF(f) {
  const shape = S.route ? S.route.shape : [];
  if (shape.length < 2) return;
  const i = Math.max(0, Math.min(shape.length - 2, Math.floor(f)));
  const t = f - i;
  const bx = shape[i][0] + (shape[i+1][0]-shape[i][0]) * t;
  const by = shape[i][1] + (shape[i+1][1]-shape[i][1]) * t;
  const bpt = [bx, by];
  const travPts = shape.slice(0, i+1); travPts.push(bpt);
  const remPts = [bpt].concat(shape.slice(i+1));
  const mk = pts => ({ type:'FeatureCollection', features: pts.length >= 2 ?
    [{ type:'Feature', geometry:{ type:'LineString', coordinates: pts }, properties:{} }] : [] });
  const remainSrc = S.map.getSource('route');
  const travSrc = S.map.getSource('route-travelled');
  if (remainSrc) remainSrc.setData(mk(remPts));
  if (travSrc) travSrc.setData(mk(travPts));
}

function updateTravelledRoute(curIdx) {
  const shape = S.route ? S.route.shape : [];
  if (shape.length < 2) return;
  const idx = Math.max(0, Math.min(curIdx, shape.length - 1));
  const remainSrc = S.map.getSource('route');
  const travelledSrc = S.map.getSource('route-travelled');
  if (remainSrc) remainSrc.setData(lineGeoJSON(shape, idx));
  if (travelledSrc) travelledSrc.setData(lineGeoJSON(shape.slice(0, idx + 1), 0));
}

function showRouteSummary() {
  const r = S.route;
  $('routesummary').innerHTML =
    `<div class="big">${fmtTime(r.duration)}</div>
     <div class="meta">${fmtDist(r.distance)} · ke ${escapeHtml(S.dest.name)}</div>`;
  $('routepanel').classList.remove('hidden');
  // Reset kepada expanded bila laluan baru dikira
  $('routepanel').classList.remove('collapsed');
  const cb = $('collapsebtn');
  if (cb) { cb.classList.remove('expanded'); }
}

function showAlternates() {
  const box = $('alternates');
  if (S.allRoutes.length <= 1) { box.innerHTML=''; box.classList.remove('show'); return; }
  box.innerHTML = '';
  S.allRoutes.forEach((r, i) => {
    const div = document.createElement('div');
    div.className = 'alt-item' + (i===0 ? ' active' : '');
    div.innerHTML = `<span class="alt-label">Laluan ${i+1}</span>
      <span class="alt-time">${fmtTime(r.duration)}</span>
      <span class="alt-dist">${fmtDist(r.distance)}</span>`;
    div.onclick = () => {
      S.route = r; S.steps = r.steps; S.stepIdx = 0;
      drawRoute(r);
      showRouteSummary();
      box.querySelectorAll('.alt-item').forEach((e,k)=>e.classList.toggle('active', k===i));
    };
    box.appendChild(div);
  });
  box.classList.add('show');
}

// ---- Navigasi turn-by-turn ----

// ===== Keep Screen On (konsep SDK: ensure screen stays on during nav) =====
// Skrin tak padam semasa navigasi — Safety-critical, 1 ciri wajib Waze/Maps.
let wakeLock = null;
async function keepScreenOn(on) {
  try {
    if (on && 'wakeLock' in navigator) {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => { wakeLock = null; });
      telLog('wake_lock', 'skrin dikekalkan hidup');
    } else if (!on && wakeLock) {
      await wakeLock.release();
      wakeLock = null;
    }
  } catch(e) { telLog('wake_lock_err', e.message || 'gagal'); }
}
// Re-acquire lepas visibility berubah (browser buang lock bila tab hidden)
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && S.navigating && !wakeLock) keepScreenOn(true);
});


// ===== Background guidance (konsep SDK: NavInfoReceivingService) =====
// Araahan bunyi terus keluar walaupun skrin padam / app di latar.
// Teknik PWA: Web Audio "silent keepalive" — audio loop senyap supaya browser
// anggap app sedang memainkan media (kebenaran background audio), plus
// Media Session metadata supaya arahan TTS boleh main di latar.
let keepAliveCtx = null;

function startBackgroundAudio() {
  try {
    if (!('AudioContext' in window)) return;
    if (!keepAliveCtx) keepAliveCtx = new AudioContext();
    if (keepAliveCtx.state === 'suspended') keepAliveCtx.resume();
    // Buffer senyap 1 saat, loop tanpa henti — browser benarkan audio di latar
    const ctx = keepAliveCtx;
    const buf = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    const src = ctx.createBufferSource();
    src.buffer = buf; src.loop = true;
    const gain = ctx.createGain();
    gain.gain.value = 0.0001; // hampir senyap, tapi "aktif"
    src.connect(gain); gain.connect(ctx.destination);
    src.start();
    S._keepAliveSrc = src;
    // Media Session: tunjuk "sedang navigasi" di notification bar Android
    if ('mediaSession' in navigator) {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: 'HalaTuju — Pandu Arah',
        artist: 'Pandu arah aktif',
        album: 'Navigasi',
      });
      navigator.mediaSession.playbackState = 'playing';
    }
    telLog('bg_audio', 'latar belakang aktif');
  } catch(e) { telLog('bg_audio_err', e.message || 'gagal'); }
}

function stopBackgroundAudio() {
  try {
    if (S._keepAliveSrc) { S._keepAliveSrc.stop(); S._keepAliveSrc = null; }
    if ('mediaSession' in navigator) {
      navigator.mediaSession.playbackState = 'paused';
    }
    telLog('bg_audio_stop', 'dihentikan');
  } catch(e) {}
}
// Perlu "unlock" audio dari interaksi pengguna pertama (dasar autoplay)
document.addEventListener('click', function unlock() {
  startBackgroundAudio();
  document.removeEventListener('click', unlock);
}, { once: true });


// ===== 4 ciri daripada OsmAnd =====

// 1) Auto-zoom ikut kelajuan: kini dihaluskan setiap frame dalam arrowFrame (zoomForSpeed).
//    Tiada jumpTo mendadak -> tiada lompatan zoom semasa memandu.

// 2) Auto day/night ikut waktu (19:00-07:00 gelap)
//    Hormati pilihan MANUAL pengguna: kalau dia tekan butang malam/siang sendiri,
//    auto tidak lagi campur tangan (dulu auto menolak pilihan pengguna setiap 60s).
function autoDayNight() {
  if (S._darkManual) return;
  const h = new Date().getHours();
  const wantDark = (h >= 19 || h < 7);
  if (S._autoDarkApplied === wantDark) return;
  S._autoDarkApplied = wantDark;
  // toggleDark() handle style reload + rebuild lapisan laluan/3D
  try {
    if (wantDark && !S.darkMode) toggleDark();
    else if (!wantDark && S.darkMode) toggleDark();
  } catch(e) {}
}
setInterval(autoDayNight, 60000);

// ---- Prefetch tile DEPAN kamera (fix flicker) ----
// Punca flicker: tile server openfreemap lambat (270-870ms). Bila kamera bergerak,
// tile baru (belum pernah load) pop-in lepas 270-870ms = berkelip. Service worker
// dah cache tile, tapi tile BARU tak ada dalam cache. Penyelesaian: prefetch tile
// untuk kawasan DEPAN kamera (500-1200m), supaya tile dah load (masuk cache) SEBELUM
// arrow sampai. Bila arrow sampai, tile dah dalam cache (<50ms) = tak pop-in.
function lngLatToTile(lng, lat, z) {
  const n = Math.pow(2, z);
  const x = Math.floor((lng + 180) / 360 * n);
  const latRad = lat * Math.PI / 180;
  const y = Math.floor((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2 * n);
  return [x, y];
}
let prefetchTimer = null;
function prefetchTilesAhead() {
  if (!S.navigating || !S.map || !S.route) return;
  const cam = S.map.getCenter();
  const zoom = Math.round(S.map.getZoom());
  const bearing = S.map.getBearing();
  const br = bearing * Math.PI / 180;
  const cosLat = Math.cos(cam.lat * Math.PI / 180);
  // Jarak depan untuk prefetch (m): lebih jauh = lebih banyak masa untuk load
  const dists = [400, 700, 1000, 1300];
  const toLoad = new Set();
  for (const d of dists) {
    const lat = cam.lat + (d * Math.cos(br)) / 110540;
    const lng = cam.lng + (d * Math.sin(br)) / (111320 * cosLat);
    // grid 3x3 sekeliling titik (cover lebar viewport)
    const [cx, cy] = lngLatToTile(lng, lat, zoom);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        toLoad.add(`${zoom}/${cx + dx}/${cy + dy}`);
      }
    }
  }
  // fetch (service worker akan cache). Elak spam: max 12 tile/panggilan.
  let count = 0;
  for (const t of toLoad) {
    if (count >= 12) break;
    const [z, x, y] = t.split('/').map(Number);
    if (x < 0 || y < 0) continue;
    fetch(`https://tiles.openfreemap.org/planet/${z}/${x}/${y}.pbf`).catch(() => {});
    count++;
  }
}
function prefetchStart() {
  if (prefetchTimer) return;
  prefetchTimer = setInterval(prefetchTilesAhead, 1500);
  prefetchTilesAhead();
}
function prefetchStop() {
  if (prefetchTimer) { clearInterval(prefetchTimer); prefetchTimer = null; }
}

// 3) Amaran had laju: kotak jadi merah bila kelajuan melebihi had
function updateSpeedWarning() {
  const box = $('limitbox');
  if (!box || box.classList.contains('hidden')) return;
  const limit = parseInt($('limitval').textContent, 10);
  if (!limit) return;
  box.classList.toggle('speed-over', (S.speed || 0) > limit);
}

// 4) Trip recording (GPX)
let tripRecorder = null;
function startTripRecording() {
  tripRecorder = { points: [], started: Date.now() };
}
function recordTripPoint() {
  if (!tripRecorder || !S.userPos) return;
  const now = Date.now();
  const last = tripRecorder.points[tripRecorder.points.length - 1];
  if (last && now - last.t < 3000) return; // 1 titik / 3 saat
  const [lng, lat] = S.userPos;
  tripRecorder.points.push({ lat, lng, t: now });
}
function stopTripRecording() {
  if (!tripRecorder) return;
  const pts = tripRecorder.points;
  tripRecorder = null;
  if (pts.length < 2) return;
  const NL = String.fromCharCode(10);
  let gpx = '<?xml version="1.0" encoding="UTF-8"?>' + NL + '<gpx version="1.1" creator="HalaTuju">' + NL + '<trk><name>HalaTuju trip</name><trkseg>' + NL;
  for (const pt of pts) {
    gpx += '<trkpt lat="' + pt.lat.toFixed(7) + '" lon="' + pt.lng.toFixed(7) + '"><time>' + new Date(pt.t).toISOString() + '</time></trkpt>' + NL;
  }
  gpx += '</trkseg></trk>' + NL + '</gpx>';
  const blob = new Blob([gpx], { type: 'application/gpx+xml' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'halatuju-trip-' + new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-') + '.gpx';
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  toast('📁 Jejak trip disimpan (GPX)');
  telLog('trip_gpx', pts.length + ' titik');
}

function startNavigation() {
  prefetchStart();
  if (!S.route || !S.steps.length) return;
  S.navigating = true;
  document.body.classList.add('navigating');
  $('routepanel').classList.add('hidden');
  $('navbanner').classList.remove('hidden');
  // Ketik banner -> senarai langkah (butang 3D/north/mute dihentikan di atas).
  if (!$('navbanner')._stepWired) {
    $('navbanner')._stepWired = true;
    $('navbanner').addEventListener('click', (e) => {
      if (e.target.closest('button')) return;
      openStepList();
    });
    $('stepclose').addEventListener('click', closeStepList);
    const sb = $('sharebtn');
    if (sb && !sb._shareWired) { sb._shareWired = true; sb.addEventListener('click', shareTrip); }
    $('stepmodal').addEventListener('click', (e) => {
      if (e.target === $('stepmodal')) closeStepList();
    });
  }
  $('navtools').classList.remove('hidden');
  $('placecard').classList.add('hidden');
  $('searchbar').classList.add('hidden');
  $('fab-stack').classList.add('hidden');
  $('quickmenu').classList.add('hidden');
  $('navbottom').classList.remove('hidden');
  $('speedbox').classList.remove('hidden');
  // Had laju TIDAK ditunjuk di sini: checkSpeedLimit() akan munculkannya
  // hanya bila Overpass pulangkan nilai sebenar (elak lencana "—" palsu).
  followMode = true;
  // Kamera: zoom ikut kelajuan (bukan 17 tetap), lalu pastikan gelung pursuit (60fps) hidup
  S.map.jumpTo({ zoom: zoomForSpeed(S.speed), pitch: (S.pitch3d === false ? 0 : 45), padding: { top: Math.round(window.innerHeight * 0.52), bottom: Math.round(window.innerHeight * 0.08), left: 60, right: 80 } });
  arrowZoom = zoomForSpeed(S.speed);
  camState = null;  // reset kamera damped untuk trip baharu
  if (arrowCur && !arrowRafOn) { arrowRafOn = true; requestAnimationFrame(arrowFrame); }
  S._lastStep = -1;
  S._spokenRungs = 0;
  S._speedHist = [];      // reset sampel kelajuan (faktor trafik)
  S._lastAltCheck = 0;    // benarkan semakan laluan lebih laju awal
  S._matchIdx = null;     // reset map-matching untuk laluan baharu
  S._navStart = null; // reset ETA baseline untuk trip baru
  S._maxShapeIdx = null; // reset progres monotonik untuk trip baru
  S._lastBoundF = null;
  S._offRouteSince = null; // reset pemasa reroute untuk trip baru
  S._offRouteLogged = false;
  S._arrived = false; // reset ArrivalListener untuk trip baru
  // Had laju: sembunyi sehingga Overpass pulangkan nilai (elak lencana "—"
  // merah yang kelihatan seperti ralat pada beberapa saat pertama).
  const lb0 = $('limitbox'); if (lb0) lb0.classList.add('hidden');
  keepScreenOn(true); // skrin kekal hidup semasa memandu
  startBackgroundAudio(); // audio latar: arahan bunyi walaupun skrin padam
  startTripRecording(); // rekod jejak GPX
  updateNavigation();
}
function stopNavigation() {
  prefetchStop();
  S.navigating = false;
  document.body.classList.remove('navigating');
  keepScreenOn(false); // lepas skrin pulih normal
  stopBackgroundAudio(); // henti audio latar
  stopTripRecording(); // simpan jejak GPX
  $('navbanner').classList.add('hidden');
  closeStepList();
  $('navtools').classList.add('hidden');
  $('alertsbar').classList.add('hidden');
  $('searchbar').classList.remove('hidden');
  $('fab-stack').classList.remove('hidden');
  $('navbottom').classList.add('hidden');
  $('speedbox').classList.add('hidden');
  $('limitbox').classList.add('hidden');
  $('poibar').classList.remove('hidden');
  const src = S.map.getSource('route');
  if (src) src.setData(emptyLine());
  if (S.destinationMarker) { S.destinationMarker.remove(); S.destinationMarker=null; }
  S._arrived = false;
  S.dest = null; S.route = null; S.steps = []; S.allRoutes = []; S.stops = []; S.addStopMode = false;
  renderStops();
  speak('');
  toast('Pandu arah ditamatkan');
}

// ===== Ketibaan: ringkasan perjalanan (gaya Waze "You have arrived") =====
function arriveAtDestination() {
  if (S._arrived || !S.navigating) return;
  S._arrived = true;
  telLog('arrive', 'tiba di destinasi');
  if (navigator.vibrate) navigator.vibrate([40, 80, 40]);
  speak('Anda telah tiba di destinasi');
  const started = (tripRecorder && tripRecorder.started) || null;
  const durSec = started
    ? Math.max(1, Math.round((Date.now() - started) / 1000))
    : (S.route ? Math.round(S.route.duration) : 0);
  const distM = S.route ? S.route.distance : 0;
  const summary = {
    name: (S.dest && S.dest.name) || 'Destinasi',
    distM,
    durSec,
    avgKmh: durSec > 0 ? (distM / durSec) * 3.6 : 0,
    arrival: new Date(),
  };
  S._lastTripSummary = summary;
  if (window.HT && HT.arrive) { HT.arrive(summary); return; }
  // Sandaran: tiada UI kad (ui.js tidak dimuat)
  toast('🎉 Anda telah tiba!', 5000);
  setTimeout(() => { if (S.navigating && S._arrived) stopNavigation(); }, 4000);
}

// ===== Amaran bahaya DI HADAPAN (polis / kemalangan / kamera) =====
const HAZARD_LABEL = { accident: 'Kemalangan', jam: 'Jam', hazard: 'Bahaya', police: 'Polis' };
const HAZARD_ICON  = { accident: '💥', jam: '🚗', hazard: '⚠️', police: '🚔' };

// Cari insiden/kamera yang betul-betul berada di atas laluan dalam jarak maxM
// di hadapan. Bukan sekadar radius dari pengguna: titik mesti hampir (<80 m)
// dengan garisan laluan DAN di hadapan progres semasa — jika tidak, Waze akan
// menjerit "polis di hadapan" untuk kereta polis di jalan sebelah.
function hazardsAhead(maxM) {
  const shape = S.route && S.route.shape;
  if (!shape || !S.userPos || shape.length < 2) return [];
  const cur = Math.max(0, Math.floor(S._maxShapeIdx || 0));
  const hi = Math.min(shape.length - 1, cur + 300); // ~1.5-3 km ikut ketumpatan titik
  const out = [];

  const consider = (id, icon, label, lat, lng, warn) => {
    // Pra-tapis murah: kalau lurus pun dah jauh, tak perlu imbas laluan.
    if (haversine(S.userPos[1], S.userPos[0], lat, lng) > maxM * 1.5) return;
    let best = -1, bd = Infinity;
    for (let i = cur; i <= hi; i++) {
      const d = haversine(lat, lng, shape[i][1], shape[i][0]);
      if (d < bd) { bd = d; best = i; }
    }
    if (best < 0 || bd > 80) return;
    const along = distanceAlong(shape, cur, best);
    if (along <= 5 || along > maxM) return;
    out.push({ id, icon, label, along, lat, lng, warn: !!warn });
  };

  for (const inc of (S.incidents || [])) {
    if (inc.lat == null || inc.lng == null) continue;
    const id = 'inc:' + (inc.ts || 0) + ':' + inc.lat.toFixed(4) + ',' + inc.lng.toFixed(4);
    consider(id, HAZARD_ICON[inc.type] || '⚠️', HAZARD_LABEL[inc.type] || 'Bahaya',
      inc.lat, inc.lng, inc.type === 'police' || inc.type === 'accident');
  }
  for (const cam of (S.speedCameras || [])) {
    if (!cam || cam[0] == null) continue;
    consider('cam:' + cam[0].toFixed(4) + ',' + cam[1].toFixed(4),
      '📸', 'Kamera had laju', cam[0], cam[1], true);
  }
  out.sort((a, b) => a.along - b.along);
  return out;
}

function updateHazardAlerts() {
  if (!S.navigating) return;
  const now = Date.now();
  if (now - (S._lastHazardAt || 0) < 1500) return;
  S._lastHazardAt = now;
  const list = hazardsAhead(1200);
  S._hazardList = list;
  if (window.HT && HT.alerts) HT.alerts(list);
  const nearest = list[0];
  if (!nearest) return;
  S._hazardSaid = S._hazardSaid || {};
  if (now - (S._hazardSaid[nearest.id] || 0) < 600000) return; // ulang hanya selepas 10 min
  S._hazardSaid[nearest.id] = now;
  const d = nearest.along >= 1000
    ? (nearest.along / 1000).toFixed(1) + ' kilometer'
    : Math.round(nearest.along / 50) * 50 + ' meter';
  speak(nearest.label + ' di hadapan dalam ' + d);
  if (navigator.vibrate) navigator.vibrate(30);
}

// Map matching ringan: jarak minimum dari GPS ke mana-mana titik laluan
// dalam window ±radius sekitar progres semasa. Lebih toleran dari 1 titik.
function minDistToShapeWindow(pos, shape, curIdx, window) {
  const lo = Math.max(0, curIdx - window);
  const hi = Math.min(shape.length - 1, curIdx + window);
  let min = Infinity;
  for (let i = lo; i <= hi; i++) {
    const d = haversine(pos[1], pos[0], shape[i][1], shape[i][0]);
    if (d < min) min = d;
  }
  return min;
}

function nearestShapeIndex(shape, pos) {
  let min=Infinity, idx=0;
  for(let i=0;i<shape.length;i++){
    const d = haversine(pos[1],pos[0], shape[i][1], shape[i][0]);
    if(d<min){min=d;idx=i;}
  }
  return idx;
}

function updateNavigation() {
  if (S.navigating) { updateSpeedWarning(); recordTripPoint(); recordSpeedSample(); }
  if (!S.navigating || !S.userPos || !S.route) return;
  const shape = S.route.shape;
  // Map-matching (bukan titik terdekat mentah) — kurangkan salah indeks
  // akibat GPS drift, jadi distToManeuver & ETA lebih tepat.
  let curIdx;
  const _m = matchRoutePosition(S.userPos, S.heading, S._maxShapeIdx);
  if (_m && _m.conf > 0) { curIdx = Math.floor(_m.idx); S._matchIdx = _m.idx; }
  else curIdx = nearestShapeIndex(shape, S.userPos);

  // Kekal monotonic: posisi sepanjang laluan hanya boleh naik (ke hadapan).
  // GPS drift ke belakang (biasa di simpang rapat / berhenti) TIDAK boleh
  // undurkan progres — ini elak TTS "pusing2" (keliru terus vs patah balik).
  if (S._maxShapeIdx == null) S._maxShapeIdx = curIdx;
  else if (curIdx > S._maxShapeIdx) S._maxShapeIdx = Math.min(curIdx, S._maxShapeIdx + 40);
  // Clamp: progres tak boleh melebihi hujung laluan (elak undefined selepas reroute)
  curIdx = Math.floor(Math.min(S._maxShapeIdx, shape.length - 1)); // floor: _maxShapeIdx kini boleh pecahan (sempadan licin)

  // Warnakan laluan yang dah dilalui (kelabu), baki kekal ungu
  // (sempadan kelabu/ungu kini dikemas kini dalam arrowFrame - 60fps, licin)

  // Reroute: map matching ringan + dua syarat.
  // Semasa SIMULATOR aktif, reroute DIMATIKAN — sim ikut laluan sebenar,
  // dan reroute akan kira laluan baru dari posisi maya (kacau sim).
  if (!simTimer) {
  // Telemetry semalam: GPS telefon lazim ~80-99m dari garisan even bila pandu betul
  // (akurasi GPS bandar). Jadi guna MIN jarak ke window titik laluan, bukan 1 titik.
  const offRouteDist = minDistToShapeWindow(S.userPos, shape, curIdx, 12);
  // Ambang 180m: GPS telefon di bandar lazim 80-150m dari garisan walaupun pandu betul.
  // Log hanya bila TERSARAS SEBENAR (8s berturut), bukan pada detik pertama.
  if (offRouteDist > 180) {
    if (!S._offRouteSince) S._offRouteSince = Date.now();
    if (Date.now() - S._offRouteSince > 8000 && !S._offRouteLogged) {
      S._offRouteLogged = true;
      telLog('off_route', 'tersasar ' + Math.round(offRouteDist) + 'm selama 8s');
    }
    const offRouteFor = Date.now() - S._offRouteSince;
    // cooldown 30s (dulu 15s) — elak 4x reroute dalam 1 minit macam telemetry semalam
    if (offRouteFor > 8000 && S.dest && Date.now() - (S._lastReroute||0) > 30000) {
      S._lastReroute = Date.now();
      S._offRouteSince = null;
      telLog('reroute', 'tersasar ' + Math.round(offRouteDist) + 'm selama ' + Math.round(offRouteFor/1000) + 's');
      toast('🔄 Laluan dikira semula', 2500); // RouteChangedListener (SDK)
      fetchRoute(S.userPos, [S.dest.lng, S.dest.lat]).then(() => {
        if (S.navigating) updateNavigation();
      });
      return;
    }
  } else {
    // kembali ke laluan — reset pemasa
    S._offRouteSince = null;
    S._offRouteLogged = false;
  }
  } // (reroute dilangkau semasa simulator)

  // maneuver seterusnya = pertama dengan beginIndex > curIdx
  let next = null, nextStepNum = 0;
  for (let i=0;i<S.steps.length;i++) {
    if (S.steps[i].beginIndex > curIdx) { next = S.steps[i]; nextStepNum = i; break; }
  }
  // Jangan undurkan stepIdx (monotonik) — elak ulang arahan lama
  if (nextStepNum < (S.stepIdx || 0) && S.steps[S.stepIdx]) {
    next = S.steps[S.stepIdx]; nextStepNum = S.stepIdx;
  }
  if (!next) {
    // ArrivalListener (Navigation SDK): beritahu sekali, tamatkan pandu arah auto
    arriveAtDestination();
    $('navinstruction').textContent = 'Anda telah tiba di destinasi';
    $('navdistance').textContent = '—';
    $('navmaneuver').innerHTML = maneuverSVG('arrive');
    $('navremaining').textContent = '';
    $('naveta').textContent = 'Tiba';
    $('lightbar').classList.add('hidden');
    return;
  }

  S.stepIdx = nextStepNum;
  const distToManeuver = distanceAlong(shape, curIdx, next.beginIndex);

  // (Papan tanda susur dipaparkan sebagai chip berasingan di bawah — exitInfo
  //  tidak lagi dicantum ke baris jarak supaya teks tidak berdesak.)

  $('navinstruction').textContent = next.text;
  // Jarak ialah maklumat PALING kritikal semasa memandu -> jadikan BESAR.
  // Nama jalan kecil di sebelah supaya tak mengalahkan jarak.
  $('navdistance').innerHTML =
    '<span class="nd-big">' + fmtDist(distToManeuver) + '</span>' +
    (next.name ? '<span class="nd-name">' + escapeHtml(next.name) + '</span>' : '');
  $('navmaneuver').innerHTML = maneuverSVG(next.dir);

  // Papan tanda susur / arah (gaya Waze): hanya bila data ada.
  const signEl = $('navsign');
  if (signEl) {
    if (next.exitNumber || next.toward) {
      signEl.innerHTML =
        (next.exitNumber ? `<span class="ns-shield">${escapeHtml(String(next.exitNumber))}</span>` : '') +
        (next.toward ? `<span class="ns-toward">${escapeHtml(next.toward)}</span>` : '');
      signEl.classList.remove('hidden');
    } else {
      signEl.classList.add('hidden');
    }
  }

  // Bar kemajuan ke maneuver: penuh bila simpang hampir (400 m -> 0 m).
  const progFill = $('navprogfill');
  if (progFill) {
    const p = Math.max(0, Math.min(1, 1 - distToManeuver / 400));
    progFill.style.transform = 'scaleX(' + p.toFixed(3) + ')';
  }

  // Light bar (gaya Waze): preview maneuver seterusnya dalam banner
  const nextNext = S.steps[nextStepNum + 1];
  const lb = $('lightbar');
  if (nextNext) {
    $('lightbar-next').textContent = nextNext.text + (nextNext.name ? ' ke ' + nextNext.name : '');
    lb.classList.remove('hidden');
  } else {
    lb.classList.add('hidden');
  }

  // Panduan lorong (lane guidance) + isyarat tambahan — dikendalikan ui.js.
  if (window.HT && HT.guidance) {
    HT.guidance(next, { dist: distToManeuver, next: nextNext, curIdx: curIdx, shape: shape });
  }
  // navremaining kini bebas — guna untuk baki jarak
  S._curIdx = curIdx; S._distToManeuver = distToManeuver;
  $('navremaining').textContent = 'Baki ' + fmtDist(Math.max(0, S.route.distance - distanceAlong(shape, 0, curIdx)));

  // =====================================================================
  // #4  PANDUAN SUARA BERTANGGA (gaya Maps/Waze)
  // Dulu: SATU sebutan sahaja (80m / 150m). Kalau radio kuat atau tumpuan
  // hilang, pengguna terlepas simpang dan tiada peluang kedua.
  // Sekarang 3 peringkat: jauh (persediaan) -> dekat (tindakan) -> sekarang.
  // Ditambah chaining: "Belok kanan, kemudian belok kiri" bila dua simpang
  // rapat (< 300m) — sama macam Maps.
  // =====================================================================
  const nm = (next.name || '').toLowerCase();
  const isHighway = nm.includes('lebuh') || nm.includes('highway') || nm.includes('expressway');
  const ladder = isHighway ? [1500, 500, 150] : [800, 200, 40];

  if (S._lastStep !== S.stepIdx) {
    S._lastStep = S.stepIdx;
    S._spokenRungs = 0;   // tangga baharu untuk maneuver baharu
  }
  if (S._spokenRungs == null) S._spokenRungs = 0;

  // Ambil tangga TERDALAM yang sudah dilalui tetapi belum disebut.
  // (Elak sebut dua kali bila GPS melompat 900m -> 150m dalam satu tik.)
  let rung = -1;
  // Langkah "tiba" ada pengumuman sendiri di bawah — jangan ulang dalam tangga
  // (jika tidak: "Dalam 800 meter, anda telah tiba" — pelik dan keliru).
  if (next.dir !== 'arrive') {
    for (let i = ladder.length - 1; i >= 0; i--) {
      if (distToManeuver <= ladder[i] && i >= S._spokenRungs) { rung = i; break; }
    }
  }
  if (rung >= 0) {
    const d = ladder[rung];
    let say;
    if (rung === ladder.length - 1) {
      say = next.text + ' sekarang';
    } else {
      const dTxt = d >= 1000 ? (d / 1000) + ' kilometer' : d + ' meter';
      say = 'Dalam ' + dTxt + ', ' + next.text.toLowerCase();
    }
    // Chaining: maneuver seterusnya rapat (< 300m) -> sebut sekali gus
    if (rung === 0 && nextNext && nextNext.beginIndex > next.beginIndex) {
      const gap = distanceAlong(shape, next.beginIndex, nextNext.beginIndex);
      if (gap > 0 && gap < 300) say += ', kemudian ' + nextNext.text.toLowerCase();
    }
    speak(say);
    S._spokenRungs = rung + 1;
  }

  // ArrivalListener: step terakhir ialah "tiba" + kita dah sampai (< 30m) → trigger
  if (next.type === 4 || next.text === 'Anda telah tiba' || next.dir === 'arrive') {
    if (distToManeuver <= 30) arriveAtDestination();
  }

  const remaining = S.route.distance - distanceAlong(shape, 0, curIdx);
  $('naveta').textContent = etaText(remaining, curIdx);
  // Baki masa dalam bar (navleft) — dikira semula setiap tik supaya pengguna
  // nampak "8 min" berubah, bukan hanya jam ketibaan.
  const remSec = remainingTimeSec(curIdx);
  $('navleft').textContent = remSec > 0 ? fmtTime(remSec) : '';

  // Amaran bahaya di hadapan (polis / kemalangan / kamera)
  updateHazardAlerts();

  // Bearing = arah jalan SEMASA (titik shape sekarang → titik seterusnya),
  // bukan arah ke simpang. Ini elak peta "berpusing" menghala simpang
  // dan kekal ikut arah jalan seperti Waze/Maps.
  // PENTING: simpan dalam S.roadBearing sahaja — kamera damped (arrowFrame)
  // akan guna ini. TIDAK panggil followBearing di sini: dua sistem kawal kamera
  // (ini + arrowFrame) dengan parameter berbeza = kamera lompat = FLICKER.
  const nextShapePt = shape[Math.min(curIdx + 3, shape.length - 1)];
  S.roadBearing = bearingTo(shape[curIdx], nextShapePt);

  // #5 Semakan laluan lebih laju (dithrottle 120s dalam fungsi itu sendiri)
  checkFasterRoute();
}

// ETA stabil: guna tempoh laluan (Valhalla) sebagai asas, bukan kelajuan semasa.
// Kelajuan GPS berubah-ubah (berhenti di lampu, dsb) sebab tu ETA lama melompat.
// =====================================================================
// #2  ETA BERASASKAN SEGMEN + TRAFIK
// Versi lama: remainSec = duration_asal x (baki jarak / jarak asal).
// Itu 100% JARAK, sifar masa -> kalau tersangkut 20 min dalam jam, ETA
// TIDAK bergerak langsung. Maps kira dari baki jarak / kelajuan hidup.
// Di sini: setiap step ada kelajuan tersirat sendiri (jarak/masa Valhalla),
// didarab faktor trafik dari kelajuan sebenar 60 saat lepas.
// =====================================================================
function recordSpeedSample() {
  if (!S.navigating) return;
  const now = Date.now();
  if (!S._speedHist) S._speedHist = [];
  const last = S._speedHist[S._speedHist.length - 1];
  if (last && now - last.t < 900) return;
  S._speedHist.push({ t: now, v: Math.max(0, (S.speed || 0) / 3.6) });
  if (S._speedHist.length > 90) S._speedHist.shift();
}

function stepSpeedMps(step, shape) {
  const d = (step.distance != null && step.distance > 0)
    ? step.distance : distanceAlong(shape, step.beginIndex, step.endIndex);
  if (d > 3 && step.time > 0) return d / step.time;   // m/s
  return 13.9;                                        // 50 km/j lalai
}

// Nisbah kelajuan sebenar vs jangkaan sepanjang 60s lepas.
// Tersangkut -> ETA dipanjangkan. Laju lancar -> kekal.
function liveTrafficFactor() {
  const h = S._speedHist;
  if (!h || h.length < 4) return 1;
  const now = Date.now();
  const recent = h.filter(p => now - p.t < 60000);
  if (recent.length < 4) return 1;
  const avg = recent.reduce((a, p) => a + p.v, 0) / recent.length;
  if (avg < 1.5) return 1.6;
  if (avg < 4) return 1.35;
  if (avg < 8) return 1.15;
  return 1;
}

function remainingTimeSec(curIdx) {
  const shape = S.route && S.route.shape;
  const steps = S.steps || [];
  if (!shape || shape.length < 2) return 0;
  const end = shape.length - 1;
  if (curIdx == null || curIdx >= end) return 0;
  // Faktor trafik HANYA untuk zon sesak di hadapan (2 km), bukan seluruh
  // baki laluan. Kalau tidak: tersangkut 2 minit di lampu merah menjadikan
  // ETA 20 minit naik 7 minit — jauh lebih teruk daripada Maps.
  const jamF = liveTrafficFactor();
  const JAM_M = 2000;
  let t = 0, covered = curIdx, travelled = 0;
  const addSeg = (d, speed) => {
    if (d <= 0) return;
    const f = travelled < JAM_M ? jamF : 1;
    t += (d / speed) * f;
    travelled += d;
  };
  for (let i = 0; i < steps.length; i++) {
    const st = steps[i];
    const from = Math.max(curIdx, st.beginIndex);
    const to = Math.min(end, st.endIndex);
    if (to <= from) continue;
    const d = distanceAlong(shape, from, to);
    if (d <= 0) continue;
    addSeg(d, stepSpeedMps(st, shape));
    if (to > covered) covered = to;
  }
  if (covered < end) {
    addSeg(distanceAlong(shape, Math.max(curIdx, covered), end), 13.9);
  }
  return t;
}

function etaText(remainingM, curIdx) {
  const sec = remainingTimeSec(curIdx);
  if (!(sec > 0)) return '—';
  const arr = new Date(Date.now() + sec * 1000);
  // Hanya jam ketibaan — "Tiba" & tempoh baki ada di tempat lain, dan ruang
  // dalam bar sempit pada telefon 390px (teks panjang akan terpotong "3:2…").
  return formatTimeBM(arr);
}

// =====================================================================
// #5  SEMAKAN LALUAN LEBIH LAJU (PROAKTIF)
// Maps semak setiap ~2 min sama ada ada laluan lebih laju. Kita hanya
// reroute bila tersasar — jadi kita sentiasa terlekat pada laluan pertama.
// =====================================================================
async function checkFasterRoute() {
  if (!S.navigating || !S.route || !S.dest || simTimer) return;
  if (!S.userPos) return;
  if (Date.now() - (S._lastAltCheck || 0) < 120000) return;
  S._lastAltCheck = Date.now();
  const locations = [{ lat: S.userPos[1], lon: S.userPos[0] }];
  S.stops.forEach(st => locations.push({ lat: st.lat, lon: st.lng }));
  locations.push({ lat: S.dest.lat, lon: S.dest.lng });
  try {
    const res = await routeWithFailover(locations, 'auto', {});
    if (!res.routes || res.routes.length < 2) return;
    const curIdx = S._maxShapeIdx != null ? S._maxShapeIdx : 0;
    const curRemain = remainingTimeSec(curIdx);
    if (!(curRemain > 60)) return;
    let best = null, bestDur = Infinity;
    for (let i = 1; i < res.routes.length; i++) {
      const r = res.routes[i];
      if (r.duration > 0 && r.duration < bestDur) { bestDur = r.duration; best = r; }
    }
    if (!best) return;
    const save = curRemain - bestDur;
    if (save < 90) return;
    telLog('faster_route', 'jimat ' + Math.round(save) + 's');
    toast('⚡ Laluan lebih laju dijumpai — jimat ' + Math.round(save / 60) + ' min. Ketik untuk tukar.', 9000, () => {
      if (!S.navigating) return;
      S.route = best;
      S.steps = best.steps;
      S.stepIdx = 0;
      S._lastStep = -1;
      S._spokenRungs = 0;
      resetArrowForNewRoute();
      drawRoute(best);
      if (S.userPos) smoothMoveTo(S.userPos, S.heading, { instant: true });
      updateNavigation();
      toast('Laluan ditukar', 2500);
    });
  } catch (e) {}
}

// Format masa Bahasa Melayu yang betul (beza pagi/tengah hari/petang/malam):
// 00:00–11:59 → pagi (PG); 12:00–13:59 → tengah hari (TGH);
// 14:00–18:59 → petang (PTG); 19:00–23:59 → malam (MLM).
function formatTimeBM(d) {
  let h = d.getHours(), m = d.getMinutes();
  let label;
  if (h < 12) label = 'pagi';
  else if (h < 14) label = 'tengah hari';
  else if (h < 19) label = 'petang';
  else label = 'malam';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  const mm = String(m).padStart(2, '0');
  return `${h12}:${mm} ${label}`;
}

// ---- Paparan kelajuan ----
function updateSpeedDisplay() {
  const box = $('speedbox');
  $('speedval').textContent = Math.round(S.speed);
  // Amaran guna HAD JALAN sebenar bila diketahui (bukan 120 keras: had
  // kebangsaan 110, dan jalan bandar 60-90). Tanpa had: ambang berhati-hati.
  const lim = parseInt($('limitval').textContent, 10);
  const over = lim ? S.speed > lim : S.speed > 120;
  box.classList.toggle('over', over);
}

// ---- Had laju (dari OSM via Overpass, graceful fallback) ----
function checkSpeedLimit() {
  if (Date.now() - S.lastSpeedCheck < 30000) return; // semak tiap 30s
  S.lastSpeedCheck = Date.now();
  if (!S.userPos) return;
  const [lng, lat] = S.userPos;
  const q = `[out:json][timeout:10];way(around:80,${lat},${lng})["maxspeed"];out tags 3;`;
  queryOverpass(q, (elements) => {
    const els = (elements || []).filter(e => e.tags && e.tags.maxspeed);
    if (!els.length) { $('limitbox').classList.add('hidden'); return; }
    let ms = els[0].tags.maxspeed;
    ms = String(ms).replace(/\D/g, '');
    if (!ms) { $('limitbox').classList.add('hidden'); return; }
    $('limitval').textContent = ms;
    $('limitbox').classList.remove('hidden');
  });
}

// ---- Kamera had laju (amaran) ----
// Tarik kamera dalam radius ~2km & amaran bila menghampiri (dalam 300m).
let lastCameraCheck = 0;
const OVERPASS_SERVERS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
];
function checkSpeedCameras() {
  if (!S.userPos || !S.navigating) return;
  if (Date.now() - lastCameraCheck < 30000) return;
  lastCameraCheck = Date.now();
  const [lng, lat] = S.userPos;
  // OSM tag: highway=speed_camera (nod)
  const q = `[out:json][timeout:10];node(around:2000,${lat},${lng})["highway"="speed_camera"];out;`;
  queryOverpass(q, (elements) => {
    S.speedCameras = (elements || []).map(e => [e.lat, e.lon]);
  });
}

// Cuba beberapa server Overpass (public server kadang sibuk/timeout)
function queryOverpass(query, cb) {
  let idx = 0;
  const tryNext = () => {
    if (idx >= OVERPASS_SERVERS.length) { cb([]); return; }
    const server = OVERPASS_SERVERS[idx++];
    fetch(server, {
      method:'POST', headers:{ 'User-Agent':'HalaTuju/1.0' },
      body: 'data=' + encodeURIComponent(query),
    })
      .then(r => r.json())
      .then(d => cb(d.elements || []))
      .catch(tryNext);
  };
  tryNext();
}

// Semak jarak ke kamera terdekat; amaran + suara bila <300m
function warnSpeedCameras() {
  if (!S.navigating || !S.userPos || !S.speedCameras.length) return;
  const [lng, lat] = S.userPos;
  for (const cam of S.speedCameras) {
    const d = haversine(lat, lng, cam[0], cam[1]);
    if (d < 300 && Date.now() - (S._lastCamWarn || 0) > 20000) {
      S._lastCamWarn = Date.now();
      speak('Awas, kamera had laju di hadapan');
      toast('📸 Kamera had laju di hadapan');
      return;
    }
  }
}

let followMode = true;
let lastMapInteraction = 0;
// Waze/Maps-style: anak panah duduk ~68-70% ke bawah skrin.
// Dalam MapLibre, padding.atas BESAR = center peta (anak panah) ditolak ke BAWAH.
// ---- Anak panah lancar (gaya Waze/Maps) ----
// GPS datang ~1x/saat. Penyelesaian klasik app navigasi: BUFFER SATU TIK + INTERPOLASI LINEAR.
// Setiap tik GPS menyimpan posisi dengan masa tiba. Marker bergerak DARI posisi tik lepas
// KE posasi tik semama pada HALAJU MALAR, sampai tepat bila tik seterusnya tiba.
// Tiada pengejaran, tiada pembetulan -> gerakan seragam, tiada judder, tiada tertinggal.
// Kos: paparan lembab ~1 tik (1 saat) - sama seperti Waze/Maps.
let arrowPrev = null;        // { pos, t }  titik tik lepas
let arrowCur = null;        // { pos, t }  titik tik semasa (sasaran)
let arrowRendered = null;   // posisi dipapar sekarang
let arrowHeadingRendered = 0;
let arrowHeadingFrom = null, arrowHeadingTo = null;
let arrowZoom = 17;
let camState = null;        // { lng, lat, bearing, zoom } - keadaan kamera DIALUSKAN
let arrowRafOn = false;
let arrowAvgTick = 1000;    // purata interval tik (ms), dikira sendiri
let arrowLastTickAt = 0;    // masa tik GPS terakhir datang
let arrowVel = [0, 0];      // halaju semasa (darjah/saat) - untuk extrapolate bila GPS lambat

// Sediakan tik GPS/sim baharu. Fungsi ini TIDAK melukis - gelung rAF yang melukis.
// =====================================================================
// #3  MAP-MATCHING
// nearestShapeIndex() ambil titik TERDEKAT mentah. GPS telefon dalam bandar
// ralat 30-80m, jadi anak panah lompat sisi jalan, dan pada kelajuan rendah
// ia goyang. Di sini kita skor setiap SEGMEN: jarak serenjang + penalti
// hala tuju. Segmen arah bertentangan (jalan dua hala) ditolak.
// Pulangkan indeks PECAHAN supaya gerakan licin, bukan lompat per-titik.
// =====================================================================
function matchRoutePosition(pos, heading, prevIdx) {
  const shape = S.route && S.route.shape;
  if (!shape || shape.length < 2) return null;
  const n = shape.length;
  const centre = (prevIdx == null || isNaN(prevIdx)) ? null : Math.floor(prevIdx);
  const lo = centre == null ? 0 : Math.max(0, centre - 40);
  const hi = centre == null ? n - 2 : Math.min(n - 2, centre + 40);
  let best = null;
  for (let i = lo; i <= hi; i++) {
    const a = shape[i], b = shape[i + 1];
    // unjuran ke satah tempatan (cukup tepat untuk < 2 km)
    const latRef = (a[1] + b[1]) * 0.5 * Math.PI / 180;
    const kx = Math.cos(latRef) * 111320, ky = 110540;
    const ax = a[0] * kx, ay = a[1] * ky;
    const dx = (b[0] * kx) - ax, dy = (b[1] * ky) - ay;
    const px = pos[0] * kx, py = pos[1] * ky;
    const len2 = dx * dx + dy * dy;
    let t = len2 > 0 ? ((px - ax) * dx + (py - ay) * dy) / len2 : 0;
    if (t < 0) t = 0; else if (t > 1) t = 1;
    const qx = ax + dx * t, qy = ay + dy * t;
    const dist = Math.hypot(px - qx, py - qy);
    let score = dist;
    if (heading != null && dist < 150) {
      const segBrg = bearingTo(a, b);
      const dh = Math.abs(((segBrg - heading + 540) % 360) - 180); // 0..180
      score += (dh / 180) * 45;   // 180 darjah = +45 m: tolak arah bertentangan
    }
    if (!best || score < best.score) {
      best = { score: score, dist: dist, idx: i + t,
               snapped: [qx / kx, qy / ky], segBrg: bearingTo(a, b) };
    }
  }
  if (!best) return null;
  best.conf = best.dist < 25 ? 1 : best.dist < 60 ? 0.7 : best.dist < 120 ? 0.4 : 0;
  return best;
}

// Reset interpolasi anak panah bila laluan BERTUKAR (reroute / tukar alternatif).
// Tanpa ini arrowPrev/arrowCur masih pegang posisi laluan lama -> anak panah
// terbang merentas peta dan sempadan kelabu/ungu jadi "terabur".
function resetArrowForNewRoute() {
  arrowCur = null;
  arrowPrev = null;
  arrowRendered = null;
  arrowHeadingFrom = null;
  arrowHeadingTo = null;
  arrowVel = [0, 0];
  arrowLastTickAt = 0;
  camState = null;
  S._matchIdx = null;
  S._maxShapeIdx = null;
  S._lastBoundF = null;
}

function smoothMoveTo(pos, headingDeg, opts) {
  opts = opts || {};
  let to = pos;
  // Snap ke laluan semasa navigasi: anak panah melekat pada jalan.
  // Guna map-matching (jarak + hala tuju), bukan titik terdekat mentah.
  if (S.navigating && S.route && S.route.shape && S.route.shape.length) {
    const m = matchRoutePosition(pos, headingDeg != null ? headingDeg : S.heading, S._matchIdx);
    if (m && m.conf > 0) {
      S._matchIdx = m.idx;
      to = m.snapped;
      // Berhenti/bergerak perlahan: heading GPS tak stabil -> ikut bearing segmen
      if (headingDeg == null && (S.speed || 0) < 12) headingDeg = m.segBrg;
    } else {
      S._matchIdx = null;
    }
  }
  const now = performance.now();
  if (!arrowRendered || opts.instant) {
    // kali pertama / mula sim / selepas reroute: letak terus
    arrowRendered = to;
    arrowHeadingRendered = headingDeg != null ? headingDeg : 0;
    arrowPrev = { pos: to, t: now };
    // arrowCur dipegang pada titik sama (bukan null): gelung arrowFrame terus
    // hidup supaya kamera damped + sempadan kelabu/ungu tak mati menunggu tik.
    arrowCur = { pos: to, t: now };
    arrowHeadingFrom = arrowHeadingRendered;
    arrowHeadingTo = arrowHeadingRendered;
    arrowVel = [0, 0];
    arrowLastTickAt = now;
    if (S.userMarker) { S.userMarker.setLngLat(to); S.userMarker.setRotation(arrowHeadingRendered); }
    arrowZoom = zoomForSpeed(S.speed);
    if (followMode && S.navigating) followBearing(arrowHeadingRendered, to, arrowZoom);
    if (!arrowRafOn) { arrowRafOn = true; requestAnimationFrame(arrowFrame); }
    return;
  }
  // Tik baharu -> sasaran. ASAL mesti POSISI YANG DIPAPAR SEKARANG (bukan tik lepas),
  // jika tidak marker melompat ke tik lepas serta-merta bila tik tiba (lompatan kasar).
  if (arrowLastTickAt) {
    arrowAvgTick = arrowAvgTick * 0.7 + Math.max(200, now - arrowLastTickAt) * 0.3;
  }
  arrowLastTickAt = now;
  // Interpolasi MULA sekarang, SAMPAI sejurus sebelum tik seterusnya dijangka.
  // Asal = posisi dipapar sekarang (bukan tik lepas) -> tiada lompatan bila tik tiba.
  arrowPrev = { pos: arrowRendered, t: now };
  arrowCur = { pos: to, t: now + Math.max(300, arrowAvgTick * 0.96) };  // masa SAMPAI (bukan masa tik datang)
  arrowHeadingFrom = arrowHeadingRendered;
  if (headingDeg != null) arrowHeadingTo = headingDeg; else arrowHeadingTo = null;
  if (!arrowRafOn) { arrowRafOn = true; requestAnimationFrame(arrowFrame); }
}

// Zoom sasaran ikut kelajuan (Waze: laju -> nampak lebih jauh)
function zoomForSpeed(spd) {
  spd = spd || 0;
  if (spd > 90) return 15.2;
  if (spd > 70) return 15.6;
  if (spd > 45) return 16.1;
  if (spd > 25) return 16.5;
  return 17;
}

// Lerp mengikut masa supaya sama pada 30fps/60fps/120fps (kadar per saat)
function damp(current, target, rate, dt) {
  return current + (target - current) * (1 - Math.exp(-rate * dt));
}

function arrowFrame(now) {
  if (!arrowCur || !S.userMarker) { arrowRafOn = false; return; }
  if (!S.navigating && !simTimer) { arrowRafOn = false; return; }
  // Kemajuan 0..1 dari tik lepas ke tik semasa. Bila tik seterusnya lambat (GPS masih belum datang),
  // kekalkan di sasaran (jangan extrapolate melampaui GPS - elak arrow melayang).
  const span = Math.max(120, arrowCur.t - arrowPrev.t);
  let f = (now - arrowPrev.t) / span;
  const late = f >= 1;   // dah sampai sasaran tapi tik seterusnya belum datang (GPS lambat)
  if (f < 0) f = 0;
  if (late) {
    // JANGAN berhenti menunggu GPS - kereta tak berhenti. Extrapolate pada HALAJU terkini
    // tetapi semakin perlahan (redaman) supaya tak melampau jauh kalau GPS hilang lama.
    const over = now - arrowCur.t;                       // ms sejak sampai
    if (over > 4000) { arrowRafOn = false; return; }     // GPS hilang >4s - henti gelung
    const dtLate = Math.min(0.1, (now - (arrowFrame._lt || now)) / 1000) || 0.016;
    arrowFrame._lt = now;
    const decay = Math.exp(-over / 1200);                 // 1.2s: halaju susut ~50%
    const nextPos = [ arrowRendered[0] + (arrowVel[0] * dtLate) * decay,
                      arrowRendered[1] + (arrowVel[1] * dtLate) * decay ];
    // Had 150 m dari fix GPS terakhir. Tanpa had ini, satu tick yang
    // melompat (GPS glitch / halaju tidak stabil) boleh "menembak" anak panah
    // ke hujung laluan — dan kerana progres bersifat monotonik, navigasi
    // sepanjang trip akan tersasar serta-merta.
    if (haversine(arrowCur.pos[1], arrowCur.pos[0], nextPos[1], nextPos[0]) <= 150) {
      arrowRendered = nextPos;
    }
  } else {
    arrowFrame._lt = now;
    const vx = (arrowCur.pos[0] - arrowPrev.pos[0]) / (span / 1000);
    const vy = (arrowCur.pos[1] - arrowPrev.pos[1]) / (span / 1000);
    arrowVel = [vx, vy];
    arrowRendered = [ arrowPrev.pos[0] + (arrowCur.pos[0] - arrowPrev.pos[0]) * f,
                      arrowPrev.pos[1] + (arrowCur.pos[1] - arrowPrev.pos[1]) * f ];
  }
  S.userMarker.setLngLat(arrowRendered);
  if (arrowHeadingTo != null) {
    const dh = ((arrowHeadingTo - arrowHeadingFrom + 540) % 360) - 180;
    arrowHeadingRendered = (arrowHeadingFrom + dh * f + 360) % 360;
    S.userMarker.setRotation(arrowHeadingRendered);
  }
  const zt = zoomForSpeed(S.speed);
  arrowZoom = damp(arrowZoom, zt, 1.5, (now - (arrowFrame._t || now)) / 1000 || 0.016);
  arrowFrame._t = now;
  // ---- Kamera DIALUSKAN (damped) ----
  // Punca berkelip: jumpTo 60fps dengan bearing/center berubah setiap frame -> peta
  // berputar/re-proyeksi setiap frame -> SEMUA tile berkelip. Penyelesaian: kamera
  // mengejar sasaran dengan damping (licin), dan jumpTo HANYA bila berubah cukup besar
  // (epsilon). Ini elak re-proyeksi sia-sia dan buat tile sempat stabil.
  if (followMode && S.navigating) {
    const dtc = (now - (arrowFrame._t0 || now)) / 1000 || 0.016;
    arrowFrame._t0 = now;
    if (!camState) {
      camState = { lng: arrowRendered[0], lat: arrowRendered[1], bearing: arrowHeadingRendered, zoom: arrowZoom };
      followBearing(camState.bearing, [camState.lng, camState.lat], camState.zoom);
    } else {
      const kc = 1 - Math.exp(-9 * dtc);   // kamera mengejar pantas (9/s)
      camState.lng += (arrowRendered[0] - camState.lng) * kc;
      camState.lat += (arrowRendered[1] - camState.lat) * kc;
      // Guna ROAD bearing (S.roadBearing) — arah jalan, bukan heading kereta.
      // Ini sama dengan apa followBearing lama guna, tapi sekarang SATU sistem sahaja.
      const targetBearing = S.northUp ? 0 : ((S.roadBearing != null) ? S.roadBearing : arrowHeadingRendered);
      const db = ((targetBearing - camState.bearing + 540) % 360) - 180;
      camState.bearing = (camState.bearing + db * kc + 360) % 360;
      camState.zoom = damp(camState.zoom, arrowZoom, 1.5, dtc);
      // epsilon: hanya push ke map bila berubah > 0.4m atau > 0.4 darjah atau zoom > 0.02
      const dLng = Math.abs(camState.lng - (camState._pl ?? camState.lng));
      const dLat = Math.abs(camState.lat - (camState._pt ?? camState.lat));
      const movedM = Math.hypot(dLng * 111320 * Math.cos(camState.lat * Math.PI / 180), dLat * 110540);
      camState._acc = (camState._acc || 0) + movedM;  // accumulate pergerakan
      if (camState._acc > 1.0 || Math.abs(db) > 1.0 || Math.abs(camState.zoom - (camState._pz ?? camState.zoom)) > 0.03) {
        followBearing(camState.bearing, [camState.lng, camState.lat], camState.zoom);
        camState._acc = 0;
      }
      camState._pl = camState.lng; camState._pt = camState.lat; camState._pz = camState.zoom;
    }
  } else if (!followMode) {
    camState = null;  // reset bila follow dimatikan
  }
  // Sempadan kelabu/ungu: throttle 500ms. 150ms = setData 6.7/s = re-render penuh = flicker dasar peta.
  // -> garisan ungu meluncur licin, bukan lompat per-titik setiap tick GPS.
  if (S.navigating && S.route && S.route.shape.length > 2 && now - (arrowFrame._tb || 0) > 500) {
    arrowFrame._tb = now;
    const f = fracIdxAlong(S.route.shape, arrowRendered);
    // Hadkan kemajuan per langkah supaya lokasi melompat (GPS drift besar)
    // tidak mengheret progres terus ke hujung laluan. 40 titik ≈ 200–800 m.
    const capped = (S._maxShapeIdx == null) ? f : Math.min(f, S._maxShapeIdx + 40);
    if (S._maxShapeIdx == null || capped > S._maxShapeIdx) S._maxShapeIdx = capped;
    const ff = Math.min(S._maxShapeIdx, S.route.shape.length - 1);
    if (S._lastBoundF == null || Math.abs(ff - S._lastBoundF) > 0.02) {
      S._lastBoundF = ff;
      updateTravelledRouteF(ff);
    }
  }
  requestAnimationFrame(arrowFrame);
}

function followBearing(bearing, centerPos, zoom) {
  if (!followMode) return;
  const h = window.innerHeight;
  const topPad = Math.round(h * 0.52);      // seimbang: nampak jalan depan, arrow tak terlalu bawah
  const bottomPad = Math.round(h * 0.08);   // ruang bawah untuk bar navigasi
  // Utara-di-atas (pilihan pengguna) dan 2D/3D dikawal di sini juga — satu
  // tempat sahaja yang menentukan bearing & pitch, jadi tiada dua sistem
  // bergaduh (punca peta berputar sendiri).
  const brg = S.northUp ? 0 : bearing;
  const pitch = (S.pitch3d === false) ? 0 : 30;
  const cam = { center: centerPos || S.userPos, zoom: zoom || 17, pitch, bearing: brg,
    padding: { top: topPad, bottom: bottomPad, left: 60, right: 80 } };
  // Waze-style: posisi & sudut kamera JUMP serta-merta (tak bergegar bila
  // GPS update 1Hz). Animasi 800ms bertindih setiap panggilan = anak panah terapung.
  S.map.jumpTo(cam);
  // Rotation anak panah: guna bearing peta (stabil), bukan heading GPS yang bergegar
  if (S.userMarker && S.userMarker.setRotation) {
    S.userMarker.setRotation(brg === 0 && S.northUp ? (S.heading || bearing) : bearing);
  }
}

// ---- TTS (sebutan Melayu + pelbagai suara) ----
let voicePrefs = { voice: null, rate: 1.0, pitch: 1.0 };
try { voicePrefs = Object.assign(voicePrefs, JSON.parse(localStorage.getItem('halaTuju.voice') || '{}')); } catch(e) {}

// Senarai "watak suara" boleh pilih: gabungan suara + kadar + nada
const VOICE_PRESETS = [
  { id: 'auto',    name: '🗣️ Standard (BM)', rate: 1.0,  pitch: 1.0 },
  { id: 'male',    name: '👨 Lelaki tegas',  rate: 0.95, pitch: 0.8 },
  { id: 'female',  name: '👩 Perempuan',     rate: 1.0,  pitch: 1.15 },
  { id: 'cute',    name: '🐱 Comel (kucing)', rate: 1.05, pitch: 1.6 },
  { id: 'anime',   name: '✨ Anime',         rate: 1.1,  pitch: 1.8 },
  { id: 'slow',    name: '🐢 Perlahan jelas', rate: 0.8,  pitch: 1.0 },
];

// ---- Pemilih suara: Bahasa Melayu Malaysia sahaja ----
// Keutamaan: ms-MY > ms-* > en-* (sebut BM lebih hampir drp id) > tiada voice (biar lang ms-MY)
// Indonesia (id / in-ID) TIDAK PERNAH dipilih.
function pickMalayVoice() {
  if (!('speechSynthesis' in window)) return null;
  const voices = speechSynthesis.getVoices() || [];
  const norm = l => (l || '').toLowerCase().replace('_', '-');
  const isIndo = v => { const l = norm(v.lang); return l === 'id' || l.startsWith('id-') || l === 'in' || l.startsWith('in-'); };
  const score = (v) => {
    const l = norm(v.lang);
    if (l === 'ms-my') return 100;
    if (l === 'ms') return 90;
    if (l.startsWith('ms-')) return 80;
    if (l.startsWith('en-us') || l.startsWith('en-gb')) return 20; // fallback: Inggeris baca BM, bukan loghat Indonesia
    return -1;
  };
  let best = null, bestScore = -1;
  for (const v of voices) {
    if (isIndo(v)) continue;
    // elak suara "Google Indonesia" yang kadang dilabel salah
    if (/indones|bahasa indonesia|id-ID/i.test(v.name || '')) continue;
    const sc = score(v);
    if (sc > bestScore) { best = v; bestScore = sc; }
  }
  return bestScore >= 20 ? best : null;
}
// pra-muat senarai suara (Chrome/Android isi secara async)
if ('speechSynthesis' in window) {
  speechSynthesis.onvoiceschanged = () => { S._voices = speechSynthesis.getVoices(); };
  S._voices = speechSynthesis.getVoices();
}

function speak(text) {
  try {
    if (!('speechSynthesis' in window)) return;
    speechSynthesis.cancel();
    if (!text) return; // kosong = hentikan TTS
    if (S.muted) return; // senyap: pengguna matikan panduan suara
    const u = new SpeechSynthesisUtterance(text);
    u.lang = 'ms-MY';
    // watak suara: kadar + nada ubah untuk kesan anime/kucing/dll
    const preset = VOICE_PRESETS.find(p => p.id === (voicePrefs.preset || 'auto')) || VOICE_PRESETS[0];
    u.rate = preset.rate;
    u.pitch = preset.pitch;
    // Pilih suara Bahasa Melayu MALAYSIA sahaja. Indonesia (id-ID) DITOLAK keras:
    // Android sering jatuh ke suara id bila tiada ms-MY, dan loghatnya jauh berbeza.
    const v = pickMalayVoice();
    if (v) u.voice = v;
    speechSynthesis.speak(u);
  } catch(e) {}
}

// ---- Butang ----
function setupButtons() {
  $('myloc').addEventListener('click', () => {
    if (S.userPos) S.map.easeTo({ center:S.userPos, zoom:15 });
    else getLocation();
  });
  $('darkbtn').addEventListener('click', () => toggleDark(true));
  $('homebtn').addEventListener('click', () => { goHome(); $('quickmenu').classList.add('hidden'); });
  $('parkbtn').addEventListener('click', () => { toggleParking(); $('quickmenu').classList.add('hidden'); });
  // Menu "Lagi" toggle
  $('menubtn').addEventListener('click', () => $('quickmenu').classList.toggle('hidden'));
  $('gobtn').addEventListener('click', startNavigation);
  $('savefav').addEventListener('click', addFav);
  $('cancelroute').addEventListener('click', () => {
    $('routepanel').classList.add('hidden');
    const src = S.map.getSource('route');
    if (src) src.setData(emptyLine());
    if (S.destinationMarker){S.destinationMarker.remove();S.destinationMarker=null;}
    S.dest=null; S.route=null; S.allRoutes=[]; S.stops=[]; S.addStopMode=false;
    renderStops();
  });
  $('stopnav').addEventListener('click', stopNavigation);
  $('recenter').addEventListener('click', () => {
    followMode = true;
    arrowRendered = null; // biar gelung letak semula dengan lancar
    if (S.userPos) S.map.easeTo({ center:S.userPos, zoom: zoomForSpeed(S.speed), pitch:45,
      padding: { top: Math.round(window.innerHeight * 0.52), bottom: Math.round(window.innerHeight * 0.08), left: 60, right: 80 } });
  });

  // Butang POI
  document.querySelectorAll('.poi').forEach(btn => {
    btn.addEventListener('click', () => searchPOI(btn.dataset.amenity));
  });

  // Mod perjalanan (butang .travel)
  document.querySelectorAll('.travel').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.travel').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      if (S.dest && S.userPos) fetchRoute(S.userPos, [S.dest.lng, S.dest.lat]);
    });
  });

  // Bottom sheet: lipat / buka (butang + pemegang tarik)
  const collapseBtn = $('collapsebtn');
  const sheetHandle = $('sheethandle');
  function toggleSheet() {
    const panel = $('routepanel');
    const collapsed = panel.classList.toggle('collapsed');
    collapseBtn.classList.toggle('expanded', collapsed);
  }
  if (collapseBtn) collapseBtn.addEventListener('click', toggleSheet);
  if (sheetHandle) sheetHandle.addEventListener('click', toggleSheet);

  // Tukar pilihan routing -> kira semula
  document.querySelectorAll('input[name="mode"], #avoidToll, #avoidHighway').forEach(el => {
    el.addEventListener('change', () => {
      if (S.dest && S.userPos) fetchRoute(S.userPos, [S.dest.lng, S.dest.lat]);
    });
  });

  // ---- Lapor insiden ----
  $('reportbtn').addEventListener('click', openReportModal);
  $('report-cancel').addEventListener('click', () => $('reportmodal').classList.add('hidden'));
  document.querySelectorAll('.report-opt').forEach(btn => {
    btn.addEventListener('click', () => reportIncident(btn.dataset.type));
  });

  // ---- Tambah hentian (multi-stop) ----
  $('addstopbtn').addEventListener('click', () => {
    if (!S.dest) { toast('Tetapkan destinasi akhir dulu'); return; }
    S.addStopMode = true;
    $('routepanel').classList.add('collapsed');
    $('q').focus();
    toast('Cari hentian seterusnya…');
  });

  // ---- Berhenti sepanjang laluan (minyak/surau/klinik) ----
  document.querySelectorAll('.stopalong').forEach(btn => {
    btn.addEventListener('click', () => {
      $('routepanel').classList.add('collapsed');
      searchAlongRoute(btn.dataset.cat);
    });
  });

  // ---- Simulator (debug): papar butang hanya bila ?sim=1 ----
  if (new URLSearchParams(location.search).get('sim') === '1') {
    $('simbtn').classList.remove('hidden');
    $('simbtn').addEventListener('click', () => { simToggle(); $('quickmenu').classList.add('hidden'); });
  }

  // ---- Pemilih suara ----
  $('voicebtn').addEventListener('click', () => { openVoiceModal(); $('quickmenu').classList.add('hidden'); });
  $('voice-test').addEventListener('click', () => {
    // uji suara dengan ayat sampel
    const preset = VOICE_PRESETS.find(p => p.id === (voicePrefs.preset || 'auto')) || VOICE_PRESETS[0];
    const saved = voicePrefs.preset;
    speak('Belok kanan dalam dua ratus meter ke Jalan Tun Razak');
    voicePrefs.preset = saved;
  });
  $('voice-close').addEventListener('click', () => $('voicemodal').classList.add('hidden'));

  // Tutup modal bila ketik luar (konsisten untuk semua modal)
  ['voicemodal', 'reportmodal', 'mapmodal'].forEach(id => {
    $(id).addEventListener('click', e => {
      if (e.target === $(id)) $(id).classList.add('hidden');
    });
  });
}

// Buka modal suara, senarai preset
function openVoiceModal() {
  const list = $('voice-list');
  list.innerHTML = '';
  VOICE_PRESETS.forEach(p => {
    const div = document.createElement('div');
    div.className = 'voice-item' + ((voicePrefs.preset || 'auto') === p.id ? ' active' : '');
    div.textContent = p.name;
    div.onclick = () => {
      voicePrefs.preset = p.id;
      localStorage.setItem('halaTuju.voice', JSON.stringify(voicePrefs));
      document.querySelectorAll('.voice-item').forEach(el => el.classList.remove('active'));
      div.classList.add('active');
      // sebut nama watak segera sebagai pratonton
      speak('Suara ' + p.name.replace(/[^\w\s]/g,''));
    };
    list.appendChild(div);
  });
  $('voicemodal').classList.remove('hidden');
}


// ===== Simulator (konsep Navigation SDK: simulateLocationsAlongExistingRoute) =====
// "Memandu" laluan secara maya untuk uji navigasi tanpa drive sebenar.
// Aktif: URL ?sim=1 -> butang "Simulasi" muncul dalam menu Lagi.
let simTimer = null;

// Kelajuan simulasi untuk titik idx: cari maneuver yang merangkumi idx,
// km/j = panjang maneuver / tempoh maneuver (Valhalla dah kirakan ikut had jalan).
// + sikit variasi (±6%) supaya meter tak beku macam patung.
function simSpeedKmh(idx, fallbackStepMeters) {
  const steps = S.steps || [];
  for (let i = 0; i < steps.length; i++) {
    const st = steps[i];
    const b = st.beginIndex ?? 0;
    const e = st.endIndex ?? (i + 1 < steps.length ? steps[i+1].beginIndex : Infinity);
    if (idx >= b && idx < e && st.time > 0) {
      const len = distanceAlong(S.route.shape, b, Math.min(e, S.route.shape.length - 1));
      if (len > 0) return Math.max(0, Math.min(130, (len / st.time) * 3.6 * (0.94 + Math.random() * 0.12)));
    }
  }
  // fallback: 50 km/j bandar
  return 50 * (0.94 + Math.random() * 0.12);
}

function simStart() {
  if (!S.route || !S.route.shape.length) { toast('Kira laluan dulu'); return; }
  simStop();
  S.simIdx = 0;
  followMode = true;
  telLog('sim_start', 'simulasi bermula');
  // Mula sim: letak posisi di titik mula laluan & tunjuk paparan navigasi
  S.userPos = S.route.shape[0];
  arrowRendered = null; // mula bersih
  smoothMoveTo(S.userPos, null, { instant: true });
  if (!S.navigating) startNavigation();
  // Kadar tick: keseluruhan laluan dimainkan dalam 20-90 saat (ikut panjang laluan)
  const totalSecs = S.route.duration || 60;
  const playSecs = Math.max(20, Math.min(90, totalSecs * 0.25));
  const tickMs = Math.max(120, Math.round((playSecs * 1000) / Math.max(1, S.route.shape.length - 1)));
  simTimer = setInterval(() => {
    const shape = S.route.shape;
    if (S.simIdx >= shape.length - 1) {
      // pastikan update terakhir di titik akhir (trigger ArrivalListener) sebelum berhenti
      S.userPos = shape[shape.length - 1];
      updateNavigation();
      simStop();
      toast('🏁 Simulasi selesai');
      return;
    }
    S.simIdx += 1;
    const [lng, lat] = shape[S.simIdx];
    // Bearing dari titik sebelum -> semasa (untuk kelakuan realistik)
    const prev = shape[S.simIdx - 1];
    // Kelajuan SIM: jarak segmen ÷ masa yang sepatutnya diambil untuk segmen itu,
    // diambil dari TEMPOM laluan Valhalla (duration) — bukan rawak, bukan 400ms tetap.
    // Faktor pecutan sim (berapa kali lebih laju drp realiti) ditentukan di simStart.
    const stepMeters = segDist(prev, [lng, lat]);
    S.speed = simSpeedKmh(S.simIdx, stepMeters);
    // Salurkan melalui onPosition-like path (guna updateNavigation terus)
    S.userPos = [lng, lat];
    S.heading = bearingTo(prev, [lng, lat]);
    smoothMoveTo(S.userPos, S.heading);
    updateNavigation();
    updateSpeedDisplay();
  }, tickMs);
  toast('🧪 Simulasi dimulakan (kenderaan maya)', 4000);
}

function simStop() {
  if (simTimer) { clearInterval(simTimer); simTimer = null; telLog('sim_stop', 'dihentikan'); }
}

function simToggle() {
  if (simTimer) { simStop(); toast('Simulasi dihentikan'); }
  else simStart();
}

// ---- Butang ----
// ---- Daftar service worker + mula ----
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').then(reg => {
      // Auto-update: bila versi baru tersedia, aktifkan & muat semula
      reg.addEventListener('updatefound', () => {
        const newWorker = reg.installing;
        newWorker.addEventListener('statechange', () => {
          if (newWorker.state === 'installed' && navigator.serviceWorker.controller) {
            newWorker.postMessage('SKIP_WAITING');
            setTimeout(() => location.reload(), 300);
          }
        });
      });
    });
    // semak update setiap kali app dibuka
    navigator.serviceWorker.ready.then(reg => reg.update());
  });
}

// pulih mod malam + gaya peta + 3D
S.darkMode = localStorage.getItem('halaTuju.dark') === '1';
S.darkStyle = localStorage.getItem('halaTuju.darkStyle') || 'dark';
S.dayStyle = localStorage.getItem('halaTuju.dayStyle') || 'liberty';
S.buildings3D = localStorage.getItem('halaTuju.buildings3D') !== '0';
S._darkManual = localStorage.getItem('halaTuju.darkManual') === '1';
S.muted = localStorage.getItem('halaTuju.muted') === '1';
S.pitch3d = localStorage.getItem('halaTuju.pitch3d') !== '0';
S.northUp = false;
document.body.classList.toggle('night', S.darkMode);

// Telemetry: rakam semua ralat JS tak ditangkap (untuk pemantauan)
window.addEventListener('error', e => telLog('js_error', e.message + ' @' + (e.filename||'').split('/').pop() + ':' + e.lineno));
window.addEventListener('unhandledrejection', e => telLog('promise_reject', String(e.reason).slice(0, 300)));

// MapLibre dimuat sebagai module (async) — tunggu sedia sebelum init peta
function bootApp() {
initMap();
setupSearch();
setupVoiceSearch();
setupAddPlace();
setupButtons();
setupMapOptions();
setupRnR();
renderFavs();
renderHistory();
setupStats();
}
if (window.maplibregl) bootApp();
else document.addEventListener('maplibre:ready', bootApp, { once: true });

// Tarik trafik & insiden sekitar setiap 30 saat (sekali lokasi dah sedia)
setInterval(() => {
  if (S.userPos) { fetchTraffic(); fetchIncidents(); }
}, 30000);

// Tarik waktu solat setiap 10 minit (sekali lokasi dah sedia)
setInterval(() => {
  if (S.userPos) fetchPrayerTimes();
}, 600000);

// ---- Statistik (panel 📊) ----
function setupStats() {
  $('statsbtn').addEventListener('click', () => {
    // isi statistik lokal
    $('stat-favs').textContent = getFavs().length;
    $('stat-history').textContent = getHistory().length;
    $('statsmodal').classList.remove('hidden');
    // tarik statistik cloud
    fetch(PLACES_ENDPOINT + '/stats')
      .then(r => r.json())
      .then(d => {
        if (d.ok) {
          $('stat-total').textContent = d.total;
          $('stat-today').textContent = d.addedToday;
        }
      })
      .catch(() => {
        $('stat-total').textContent = '—';
        $('stat-today').textContent = '—';
      });
  });
  $('stats-close').addEventListener('click', () => $('statsmodal').classList.add('hidden'));
  $('statsmodal').addEventListener('click', e => {
    if (e.target === $('statsmodal')) $('statsmodal').classList.add('hidden');
  });
}

// ---- Pilihan peta (style + 3D) ----
function setupMapOptions() {
  $('mapbtn').addEventListener('click', () => {
    $('mapmodal').classList.remove('hidden');
    $('quickmenu').classList.add('hidden');
  });
  $('map-close').addEventListener('click', () => $('mapmodal').classList.add('hidden'));
  document.querySelectorAll('.map-opt').forEach(btn => {
    btn.addEventListener('click', () => {
      const mode = btn.dataset.mode;
      if (mode === 'night') { S.darkMode = true; S.darkStyle = 'dark'; }
      else if (mode === 'fiord') { S.darkMode = true; S.darkStyle = 'fiord'; }
      else if (mode === 'liberty' || mode === 'bright' || mode === 'positron') {
        S.darkMode = false; S.dayStyle = mode;
      }
      else if (mode === 'day') { S.darkMode = false; }
      else if (mode === '3d') { S.buildings3D = !S.buildings3D; }
      S._darkManual = true;   // pilihan manual — auto day/night berhenti campur tangan
      localStorage.setItem('halaTuju.darkManual', '1');
      localStorage.setItem('halaTuju.dark', S.darkMode ? '1' : '0');
      localStorage.setItem('halaTuju.darkStyle', S.darkStyle);
      localStorage.setItem('halaTuju.dayStyle', S.dayStyle);
      localStorage.setItem('halaTuju.buildings3D', S.buildings3D ? '1' : '0');
      applyMapStyle();
      $('mapmodal').classList.add('hidden');
      toast('Peta dikemaskini');
    });
  });
}

function applyMapStyle() {
  const style = mapStyleURL();
  document.body.classList.toggle('night', S.darkMode);
  S.map.setStyle(style, { diff: false });
  S.map.once('style.load', () => { addRouteLayers(); addBuilding3DLayer(); });
  setTimeout(() => {
    if (S.map && S.map.isStyleLoaded() && !S.map.getSource('route')) addRouteLayers();
  }, 2000);
}

// ---- R&R / Tol (gaya TuJu) ----
let rnrVisible = false;
let rnrMarkers = [];
function setupRnR() {
  $('rnrbtn').addEventListener('click', () => {
    $('quickmenu').classList.add('hidden');
    toggleRnR();
  });
}
function toggleRnR() {
  rnrVisible = !rnrVisible;
  if (rnrVisible) showRnR();
  else hideRnR();
}
function showRnR() {
  const all = [
    ...(typeof RNR_PLACES !== 'undefined' ? RNR_PLACES : []).map(p => ({ ...p, kind: 'rnr' })),
    ...(typeof TOLL_PLAZAS !== 'undefined' ? TOLL_PLAZAS : []).map(p => ({ ...p, kind: 'toll' })),
  ];
  rnrMarkers = all.map(p => {
    const el = document.createElement('div');
    el.className = 'rnr-marker';
    el.textContent = p.kind === 'rnr' ? '🍔' : '🚧';
    el.title = p.toll ? (p.name + ' · RM ' + p.toll) : p.name;
    // klik tol = papar kadar
    if (p.kind === 'toll') {
      el.addEventListener('click', () => toast('🚧 ' + p.name + (p.toll ? ' · RM ' + p.toll + ' (kelas 1)' : ''), 4000));
    }
    return new maplibregl.Marker({ element: el }).setLngLat([p.lng, p.lat]).addTo(S.map);
  });
  // Fokus ke R&R terdekat (jika ada)
  if (S.userPos && all.length) {
    const [lng, lat] = S.userPos;
    let best = all[0], bd = Infinity;
    all.forEach(p => { const d = haversine(lat, lng, p.lat, p.lng); if (d < bd) { bd = d; best = p; } });
    S.map.easeTo({ center: [best.lng, best.lat], zoom: 9 });
  }
  toast('R&R & tol dipaparkan (' + all.length + ' lokasi)');
}
function hideRnR() {
  rnrMarkers.forEach(m => m.remove());
  rnrMarkers = [];
  toast('R&R & tol disembunyikan');
}

// ===== WAKTU SOLAT (JAKIM via waktusolat.app) =====
// Data percuma, zon auto ikut GPS. Amaran bila waktu solat hampir semasa memandu.
let prayerTimes = null;      // { fajr, dhuhr, asr, maghrib, isha } (timestamp saat)
let prayerZone = null;
let lastPrayerFetch = 0;
let lastPrayerWarn = {};

const PRAYER_NAMES = { fajr:'Subuh', dhuhr:'Zuhur', asr:'Asar', maghrib:'Maghrib', isha:'Isyak' };

function fetchPrayerTimes() {
  if (!S.userPos) return;
  if (Date.now() - lastPrayerFetch < 3600000) return; // 1 jam sekali
  lastPrayerFetch = Date.now();
  const [lng, lat] = S.userPos;
  fetch(`https://api.waktusolat.app/v2/solat/gps/${lat}/${lng}`)
    .then(r => r.json())
    .then(d => {
      if (!d || !d.prayers) return;
      prayerZone = d.zone;
      // cari entri hari ini (day === tarikh hari ini)
      const today = new Date().getDate();
      const p = d.prayers.find(x => x.day === today) || d.prayers[0];
      if (!p) return;
      prayerTimes = {
        fajr: p.fajr, dhuhr: p.dhuhr, asr: p.asr, maghrib: p.maghrib, isha: p.isha,
      };
    })
    .catch(() => { /* senyap - solat optional */ });
}

// Semak waktu solat seterusnya; amaran bila <15 minit semasa navigasi
function checkPrayerAlert() {
  if (!S.navigating || !prayerTimes) return;
  const now = Math.floor(Date.now() / 1000);
  for (const key in prayerTimes) {
    const t = prayerTimes[key];
    const diffMin = Math.floor((t - now) / 60);
    if (diffMin >= 0 && diffMin <= 15) {
      // amaran sekali sahaja per waktu
      if (lastPrayerWarn[key]) continue;
      lastPrayerWarn[key] = true;
      const name = PRAYER_NAMES[key];
      const hhmm = formatTimeBM(new Date(t * 1000));
      speak(`Waktu ${name} masuk ${hhmm}, ${diffMin} minit lagi`);
      // tunjuk banner kecil + butang Singgah (ke surau terdekat)
      showPrayerBanner(name, hhmm, diffMin);
      return;
    }
  }
}

function showPrayerBanner(name, hhmm, diffMin) {
  // Guna toast + papar surau terdekat sebagai pilihan singgah
  toast(`🕌 ${name} ${hhmm} · ${diffMin} minit lagi`, 8000);
  // Cari surau/masjid terdekat secara senyap untuk butang singgah
  if (S.userPos) {
    searchPOIByText('surau masjid', 'place_of_worship');
  }
}
