p='app.js'; s=open(p,encoding='utf-8').read()

# ===== 1) Ganti keseluruhan blok smoother (smoothMoveTo + arrowFrame) =====
i0 = s.index("// ---- Anak panah lancar (gaya Waze/Maps) ----")
i1 = s.index("function followBearing(bearing, centerPos) {")
new_block = r"""// ---- Anak panah lancar (gaya Waze/Maps) ----
// GPS datang ~1x/saat. Kalau setLngLat terus, anak panah melompat 1x/saat (kasar).
// Model "pursuit": setiap FRAME (60fps) marker & kamera bergerak sebahagian kecil ke arah
// SASARAN terkini. Tiada mula/tamat animasi -> tiada beku antara tick -> tiada judder.
let arrowTarget = null;         // sasaran posisi (dari GPS/sim, sudah snap ke laluan)
let arrowHeadingTarget = null;  // sasaran putaran (darjah)
let arrowRendered = null;       // posisi dipapar sekarang
let arrowHeadingRendered = 0;   // putaran dipapar sekarang
let arrowZoom = 17;              // zoom semasa (dihaluskan)
let arrowRafOn = false;

// Sediakan sasaran baharu. Fungsi ini TIDAK melukis - gelung rAF yang melukis.
function smoothMoveTo(pos, headingDeg, opts) {
  opts = opts || {};
  let to = pos;
  // Snap ke laluan semasa navigasi: anak panah melekat pada jalan (dalam 60m sahaja)
  if (S.navigating && S.route && S.route.shape && S.route.shape.length) {
    const idx = nearestShapeIndex(S.route.shape, pos);
    const snap = S.route.shape[idx];
    if (snap && segDist(pos, snap) < 60) to = snap;
  }
  arrowTarget = to;
  if (headingDeg != null) arrowHeadingTarget = headingDeg;
  if (!arrowRendered || opts.instant) {
    // kali pertama / mula sim: letak terus, tiada animasi
    arrowRendered = to;
    if (headingDeg != null) arrowHeadingRendered = headingDeg;
    arrowHeadingTarget = arrowHeadingRendered;
    if (S.userMarker) { S.userMarker.setLngLat(to); S.userMarker.setRotation(arrowHeadingRendered); }
    arrowZoom = zoomForSpeed(S.speed);
    if (followMode && S.navigating) followBearing(arrowHeadingRendered, to, arrowZoom);
    return;
  }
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

let arrowLastT = 0;
function arrowFrame(now) {
  if (!arrowTarget || !S.userMarker) { arrowRafOn = false; return; }
  // kalau tiada tick baharu > 1.6s (GPS hilang / sim berhenti), hentikan gelung
  if (!S.navigating && !simTimer) { arrowRafOn = false; return; }
  const dt = arrowLastT ? Math.min(0.1, (now - arrowLastT) / 1000) : 0.016;
  arrowLastT = now;
  // Marker: ikut sasaran (lerp). Kamera nanti ikut marker.
  const k = 1 - Math.exp(-6 * dt);      // ~98% sampai dalam 0.65s
  arrowRendered = [ arrowRendered[0] + (arrowTarget[0] - arrowRendered[0]) * k,
                    arrowRendered[1] + (arrowTarget[1] - arrowRendered[1]) * k ];
  S.userMarker.setLngLat(arrowRendered);
  if (arrowHeadingTarget != null) {
    const dh = ((arrowHeadingTarget - arrowHeadingRendered + 540) % 360) - 180;
    arrowHeadingRendered = (arrowHeadingRendered + dh * k + 360) % 360;
    S.userMarker.setRotation(arrowHeadingRendered);
  }
  // zoom dihaluskan (bukan lompatan)
  const zt = zoomForSpeed(S.speed);
  arrowZoom = damp(arrowZoom, zt, 1.5, dt);
  if (followMode && S.navigating) followBearing(arrowHeadingRendered, arrowRendered, arrowZoom);
  requestAnimationFrame(arrowFrame);
}

"""
s = s[:i0] + new_block + s[i1:]

# ===== 2) followBearing: terima zoom, JANGAN paksa 17 =====
old = "function followBearing(bearing, centerPos) {\n  if (!followMode) return;"
new = "function followBearing(bearing, centerPos, zoom) {\n  if (!followMode) return;"
assert old in s, "FB"
s = s.replace(old, new, 1)
old = "  const cam = { center: centerPos || S.userPos, zoom: 17, pitch: 45, bearing,"
new = "  const cam = { center: centerPos || S.userPos, zoom: zoom || 17, pitch: 45, bearing,"
assert old in s, "FB2"
s = s.replace(old, new, 1)

# ===== 3) autoZoomBySpeed: JANGAN jumpTo lagi (zoom diurus oleh arrowFrame) =====
i0 = s.index("function autoZoomBySpeed() {")
i1 = s.index("}", s.index("  } catch(e) {}", i0)) + 1
s = s[:i0] + "// (auto-zoom kini dihaluskan dalam arrowFrame -> zoomForSpeed; tiada jumpTo)" + s[i1:]

# ===== 4) ReCenter butang: paksa zoom ikut kelajuan (bukan 17) =====
old = "    if (S.userPos) S.map.easeTo({ center:S.userPos, zoom:17, pitch:45,"
new = "    arrowRendered = null; // biar gelung letak semula dengan lancar\n    if (S.userPos) S.map.easeTo({ center:S.userPos, zoom: zoomForSpeed(S.speed), pitch:45,"
assert old in s, "RC"
s = s.replace(old, new, 1)

# ===== 5) MapLibre: tiada fade tile (elak flicker bila kamera bergerak) =====
old = "    center: [101.6942, 3.1390], // Kuala Lumpur\n    zoom: 12,\n  });"
new = "    center: [101.6942, 3.1390], // Kuala Lumpur\n    zoom: 12,\n    fadeDuration: 0, // tiada fade tile -> tiada berkelip semasa kamera bergerak\n    maxPitch: 60,\n  });"
assert old in s, "MAP"
s = s.replace(old, new, 1)

open(p,'w',encoding='utf-8',newline='\n').write(s)
print("OK p3")
