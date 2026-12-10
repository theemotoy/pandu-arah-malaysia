p='app.js'; s=open(p,encoding='utf-8').read()
def rep(old,new,tag):
    global s
    assert s.count(old)==1, f"{tag}: jumpa {s.count(old)}"
    s=s.replace(old,new,1); print("ok",tag)

# ---- 1) Fungsi render + buka/tutup senarai langkah ----
rep("// ---- Inisialisasi peta ----",
r"""// ---- Senarai langkah (turn list) ----
// Helaian penuh: semua simpang perjalanan, langkah semasa ditonjolkan.
// Dibuka dengan mengetik banner navigasi (lihat initNav).
function renderStepList() {
  const box = $('steplist'); if (!box) return;
  if (!S.steps || !S.steps.length) { box.innerHTML = ''; return; }
  const cur = S.stepIdx || 0;
  let total = 0; const rows = [];
  S.steps.forEach((st, i) => {
    const cls = i < cur ? 'step-item past' : (i === cur ? 'step-item now' : 'step-item');
    const nm = st.name ? escapeHtml(st.name) : '';
    const nxt = S.steps[i + 1];
    // Jarak ke simpang ini = jumlah jarak langkah antara posisi kini dan simpang.
    let d = st.distance || 0;
    if (i > cur && st.beginIndex != null && S.route && S.route.shape) {
      const a = S.route.shape[S.steps[cur].beginIndex] || S.route.shape[0];
      const b = S.route.shape[st.beginIndex] || a;
      d = 0; for (let k = S.steps[cur].beginIndex; k < st.beginIndex; k++) {
        if (S.route.shape[k] && S.route.shape[k + 1]) d += haversineKm(S.route.shape[k], S.route.shape[k + 1]);
      }
      d *= 1000;
    }
    if (i >= cur) total += d;
    rows.push('<div class="' + cls + '">' +
      '<div class="step-ic">' + maneuverSVG(st.dir) + '</div>' +
      '<div class="step-tx"><div class="step-main">' + escapeHtml(st.text) + '</div>' +
      (nm ? '<div class="step-road">' + nm + '</div>' : '') + '</div>' +
      '<div class="step-d">' + (i >= cur ? fmtDist(d) : '') + '</div></div>');
  });
  box.innerHTML = rows.join('');
  const sum = $('stepsummary');
  if (sum) sum.textContent = S.steps.length + ' langkah · ' +
    fmtDist(S.route ? S.route.distance : 0) + ' · ' + etaText(S.route ? S.route.duration : 0);
  const now = box.querySelector('.step-item.now');
  if (now && now.scrollIntoView) now.scrollIntoView({ block: 'center' });
}
function openStepList() {
  if (!S.steps || !S.steps.length) return;
  renderStepList();
  $('stepmodal').classList.remove('hidden');
}
function closeStepList() { $('stepmodal').classList.add('hidden'); }

// ---- Inisialisasi peta ----""", "fungsi senarai langkah")

# ---- 2) Tutup semula bila navigasi tamat ----
rep("""  $('navbanner').classList.add('hidden');""",
"""  $('navbanner').classList.add('hidden');
  closeStepList();""", "tutup bila tamat")

# ---- 3) Wire: ketik banner buka, butang/latar tutup ----
rep("  $('navbanner').classList.remove('hidden');",
"""  $('navbanner').classList.remove('hidden');
  // Ketik banner -> senarai langkah (butang 3D/north/mute dihentikan di atas).
  if (!$('navbanner')._stepWired) {
    $('navbanner')._stepWired = true;
    $('navbanner').addEventListener('click', (e) => {
      if (e.target.closest('button')) return;
      openStepList();
    });
    $('stepclose').addEventListener('click', closeStepList);
    $('stepmodal').addEventListener('click', (e) => {
      if (e.target === $('stepmodal')) closeStepList();
    });
  }""", "wire klik")
open(p,'w',encoding='utf-8',newline='\n').write(s); print("app.js siap")
