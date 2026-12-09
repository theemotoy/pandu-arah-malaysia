/* =====================================================================
   HalaTuju — Lapisan UI v2 (dimuat selepas app.js)
   ---------------------------------------------------------------------
   Fail ini menambah permukaan UI gaya Waze/Google Maps tanpa menyentuh
   enjin navigasi dalam app.js. app.js memanggil hook melalui window.HT:

     HT.tap(lng,lat)        ketik peta      → kad tempat (bukan terus pandu)
     HT.longPress(lng,lat)  tekan lama      → pin + kad tempat
     HT.search(q)           carian          → hasil gabungan (OSM+Photon+awan)
     HT.guidance(step,ctx)  setiap maneuver → panduan lorong
     HT.alerts(list)        bahaya di depan → chip amaran
     HT.arrive(summary)     tiba            → kad ringkasan perjalanan
     HT.onTraffic(summary)  trafik          → nota kesesakan dalam panel laluan
     HT.onRoute(route,all)  laluan siap     → bersihkan keadaan kad
     HT.hideCard()          mula pandu      → tutup kad tempat

   Semua pengendali DOM di bawah diikat pada elemen yang wujud dalam
   index.html; tiada satu pun yang mencipta semula UI sedia ada.
   ===================================================================== */
(function () {
  'use strict';

  const HT = (window.HT = window.HT || {});
  const $ = id => document.getElementById(id);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g,
    c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  // Jarak & masa: guna semula formatter app.js supaya unit konsisten.
  const dist = (lat1, lng1, lat2, lng2) => haversine(lat1, lng1, lat2, lng2);
  const fmtD = m => (typeof fmtDist === 'function' ? fmtDist(m) : Math.round(m) + ' m');

  // ================================================================ ikon
  const TYPE_ICON = {
    fuel: '⛽', charging_station: '🔌', parking: '🅿️', restaurant: '🍽️', fast_food: '🍔',
    cafe: '☕', food_court: '🍜', bar: '🍺', pub: '🍺', supermarket: '🛒', convenience: '🏪',
    marketplace: '🧺', bakery: '🥖', butcher: '🥩', clothes: '👕', hardware: '🔧',
    mall: '🏬', department_store: '🏬', hotel: '🏨', hostel: '🛏️', guest_house: '🛏️',
    place_of_worship: '🕌', mosque: '🕌', school: '🏫', university: '🎓', college: '🎓',
    kindergarten: '🧸', hospital: '🏥', clinic: '🩺', doctors: '🩺', dentist: '🦷',
    pharmacy: '💊', atm: '🏧', bank: '🏦', bureau_de_change: '💱', police: '🚓',
    fire_station: '🚒', post_office: '📮', toilets: '🚻', bus_station: '🚌',
    bus_stop: '🚏', railway: '🚆', taxi: '🚕', ferry_terminal: '⛴️', airport: '✈️',
    cinema: '🎬', theatre: '🎭', museum: '🏛️', attraction: '📸', viewpoint: '🌄',
    park: '🌳', playground: '🛝', sports_centre: '🏟️', gym: '🏋️', swimming_pool: '🏊',
    library: '📚', government: '🏛️', townhall: '🏛️', courthouse: '⚖️', embassy: '🛂',
    car_repair: '🔧', car_wash: '🧼', car_rental: '🚗', tyre_repair: '🛞',
    veterinary: '🐾', laundry: '🧺', hairdresser: '💈', barber: '💈',
  };

  // Kategori yang muncul dalam helaian "Cari berdekatan".
  // `i` = nama ikon SVG (bukan emoji) supaya semua ikon sama berat visual.
  const CATEGORIES = [
    { label: 'Minyak', i: 'fuel', ic: '⛽', q: 'stesen minyak', tag: 'amenity:fuel' },
    { label: 'Parkir', i: 'parking', ic: '🅿️', q: 'parkir', tag: 'amenity:parking' },
    { label: 'Makan', i: 'food', ic: '🍽️', q: 'restoran', tag: 'amenity:restaurant' },
    { label: 'Kafe', i: 'cafe', ic: '☕', q: 'kafe', tag: 'amenity:cafe' },
    { label: 'Pasaraya', i: 'cart', ic: '🛒', q: 'pasaraya', tag: 'shop:supermarket' },
    { label: 'Masjid', i: 'mosque', ic: '🕌', q: 'masjid', tag: 'amenity:place_of_worship' },
    { label: 'Klinik', i: 'clinic', ic: '🩺', q: 'klinik', tag: 'amenity:clinic' },
    { label: 'Hospital', i: 'hospital', ic: '🏥', q: 'hospital', tag: 'amenity:hospital' },
    { label: 'Farmasi', i: 'pharmacy', ic: '💊', q: 'farmasi', tag: 'amenity:pharmacy' },
    { label: 'ATM', i: 'atm', ic: '🏧', q: 'atm', tag: 'amenity:atm' },
    { label: 'Hotel', i: 'hotel', ic: '🏨', q: 'hotel', tag: 'tourism:hotel' },
    { label: 'Tandas', i: 'wc', ic: '🚻', q: 'tandas', tag: 'amenity:toilets' },
  ];

  // Ikon kategori — stroke 1.7px, viewBox 24, ikut currentColor.
  const ICONS = {
    fuel: '<path d="M5 21V5a2 2 0 0 1 2-2h5a2 2 0 0 1 2 2v16"/><path d="M4 21h12"/><path d="M9 7h1.5"/>' +
          '<path d="M14 10h2.5a3 3 0 0 1 3 3v4.5a1.5 1.5 0 0 0 3 0V9.5L20 7"/>',
    parking: '<path d="M8 20V4.2h4.4a5 5 0 0 1 0 10H8"/>',
    food: '<path d="M7 3v5.4a2.4 2.4 0 0 0 4.8 0V3"/><path d="M9.4 10.8V21"/>' +
          '<path d="M17.6 3.2c-1.9 2.4-1.9 6.3 0 8.7V21"/><path d="M15.6 3.2v5.2a2 2 0 0 0 1 1.8"/>',
    cafe: '<path d="M3 8h13v6.5A4.5 4.5 0 0 1 11.5 19h-4A4.5 4.5 0 0 1 3 14.5z"/>' +
          '<path d="M16 9.5h2.3a2.4 2.4 0 0 1 0 4.9H16"/><path d="M3 21h13"/>',
    cart: '<path d="M2.6 4.2h2.2l2.4 9.9h10.4L21 8H6.1"/><circle cx="9.6" cy="18.6" r="1.6"/><circle cx="17.6" cy="18.6" r="1.6"/>',
    mosque: '<path d="M5.5 21v-8a6.5 6.5 0 0 1 13 0v8"/><path d="M12 3.2v1.8"/><path d="M9.8 21v-3a2.2 2.2 0 0 1 4.4 0v3"/><path d="M3.5 21h17"/>',
    clinic: '<path d="M6 3.6v5.2a4.6 4.6 0 0 0 9.2 0V3.6"/><path d="M6 3.6H4.4M15.2 3.6h1.6"/>' +
            '<path d="M10.6 13.4v1.4a4.4 4.4 0 0 0 8.8 0v-1.2"/><circle cx="19.4" cy="10.2" r="2.1"/>',
    hospital: '<path d="M4 21V6.5A2 2 0 0 1 6 4.5h12a2 2 0 0 1 2 2V21"/><path d="M2.5 21h19"/><path d="M12 8.5v6M9 11.5h6"/>',
    pharmacy: '<rect x="2.5" y="7.6" width="19" height="8.8" rx="4.4"/><path d="M12 7.6v8.8"/>',
    atm: '<rect x="4.6" y="3.5" width="14.8" height="17" rx="2.6"/><path d="M7.6 8h8.8"/><path d="M7.6 11.4h5.2"/>' +
         '<rect x="9" y="15.6" width="6" height="2" rx="1"/>',
    hotel: '<path d="M3.4 19V9.6"/><path d="M3.4 13.8h12.9a4.2 4.2 0 0 1 4.2 4.2V19"/><path d="M3.4 19h17.1"/><circle cx="7.2" cy="11.4" r="1.6"/>',
    wc: '<circle cx="7.4" cy="5" r="2"/><path d="M7.4 7.2v5.4"/><path d="M4.8 9.6h5.2"/><path d="M7.4 12.6 5.4 20.4M7.4 12.6 9.4 20.4"/>' +
        '<circle cx="16.6" cy="5" r="2"/><path d="M16.6 7.2v3.2"/><path d="M13.9 10.4h5.4l-1.1 3.2h-3.2z"/><path d="M15.2 13.6v6.8M18 13.6v6.8"/>',
  };

  function svgIcon(name) {
    const body = ICONS[name];
    if (!body) return '';
    return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" ' +
           'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + body + '</svg>';
  }

  // Jenis OSM yang tidak berguna sebagai label kategori (cth: type=stop pada
  // perhentian bas, type=yes pada bangunan). Buang supaya kad tidak berbunyi
  // "stop" semata-mata.
  const CAT_JUNK = /^(yes|no|stop|road|unclassified|residential|service|footway|path|primary|secondary|tertiary|trunk|track|building|house|apartments)$/i;

  function prettyCat(raw) {
    const s = String(raw || '').replace(/_/g, ' ').trim();
    if (!s || CAT_JUNK.test(s)) return '';
    return s.charAt(0).toUpperCase() + s.slice(1);
  }

  function iconFor(props, fallback) {
    const p = props || {};
    const key = p.osm_value || p.type || p.class || '';
    if (TYPE_ICON[key]) return TYPE_ICON[key];
    if (p.class === 'highway') return '🛣️';
    if (p.class === 'place' || p.class === 'boundary') return '📍';
    return fallback || '📍';
  }

  // ================================================================ pin
  function pinElement(color) {
    const el = document.createElement('div');
    el.style.cssText = 'width:28px;height:36px;filter:drop-shadow(0 2px 3px rgba(0,0,0,.35))';
    // Statik: warna daripada pemalar dalaman, tiada input pengguna.
    el.innerHTML = '<svg viewBox="0 0 24 36" width="28" height="36">' +
      '<path d="M12 0C5.4 0 0 5.4 0 12c0 9 12 24 12 24s12-15 12-24C24 5.4 18.6 0 12 0z" fill="' +
      color + '"/><circle cx="12" cy="12" r="4.5" fill="#fff"/></svg>';
    return el;
  }
  let cardPin = null;
  function dropPin(lng, lat) {
    if (cardPin) cardPin.remove();
    cardPin = new maplibregl.Marker({ element: pinElement('#1a73e8'), anchor: 'bottom' })
      .setLngLat([lng, lat]).addTo(S.map);
  }
  function clearPin() {
    if (cardPin) { cardPin.remove(); cardPin = null; }
  }

  // ================================================================ kad tempat
  let card = null;
  let reverseSeq = 0;
  let lastReverseAt = 0;

  function chip(label, value) {
    return '<span class="pc-chip">' + esc(label) +
      (value ? ' <b>' + esc(value) + '</b>' : '') + '</span>';
  }

  function renderCard() {
    if (!card) return;
    const d = S.userPos ? dist(S.userPos[1], S.userPos[0], card.lat, card.lng) : null;
    $('pc-icon').textContent = card.icon || '📍';
    $('pc-name').textContent = card.name || 'Lokasi dipilih';
    $('pc-sub').textContent = card.sub || '';

    const meta = [];
    if (d != null && d < 200000) meta.push(chip('Jarak', fmtD(d)));
    if (card.cat) meta.push(chip(card.cat));
    if (card.hours) meta.push(chip('Buka', card.hours));
    meta.push(chip('Koordinat', card.lat.toFixed(4) + ', ' + card.lng.toFixed(4)));
    $('pc-meta').innerHTML = meta.join('');

    const favs = getFavs();
    const saved = favs.some(f => Math.abs(f.lat - card.lat) < 1e-4 && Math.abs(f.lng - card.lng) < 1e-4);
    $('pc-save').textContent = saved ? '★' : '☆';

    $('pc-call').classList.toggle('hidden', !card.phone);
    $('pc-site').classList.toggle('hidden', !card.website);
    $('pc-stop').classList.toggle('hidden', !S.dest); // hentian hanya bila ada destinasi akhir
    $('placecard').classList.remove('hidden');
  }

  function showCard(data) {
    card = Object.assign({ icon: '📍', sub: '', cat: '', hours: '', phone: '', website: '' }, data);
    document.body.classList.add('cardopen');
    renderCard();
  }

  HT.showCard = showCard;
  HT.hideCard = function () {
    $('placecard').classList.add('hidden');
    document.body.classList.remove('cardopen');
    card = null;
  };

  // Ketik peta: tunjuk pin + kad, reverse-geocode alamat (1 permintaan/saat).
  HT.tap = function (lng, lat) {
    if (window.S && S.navigating) return;
    dropPin(lng, lat);
    showCard({ lng: lng, lat: lat, name: 'Lokasi dipilih', sub: 'Mendapatkan alamat…', loading: true });
    const seq = ++reverseSeq;
    const now = Date.now();
    if (now - lastReverseAt < 1100) return;
    lastReverseAt = now;
    const url = 'https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=18' +
      '&addressdetails=1&extratags=1&accept-language=ms&lat=' + lat + '&lon=' + lng;
    fetch(url, { headers: { 'Accept': 'application/json', 'User-Agent': 'HalaTuju/1.0' } })
      .then(r => r.json())
      .then(d => {
        if (seq !== reverseSeq || !card || !card.loading) return;
        const a = d.address || {};
        const parts = [a.road || a.pedestrian || a.neighbourhood, a.suburb || a.village,
          a.city || a.town || a.county, a.state].filter(Boolean);
        card.name = (d.name || a.amenity || a.shop || a.building || parts[0] || 'Lokasi dipilih');
        card.sub = parts.slice(1).join(', ') || (d.display_name || '');
        card.icon = iconFor({ class: d.class, type: d.type }, '📍');
        card.cat = prettyCat(d.type);
        const ex = d.extratags || {};
        card.phone = ex.phone || ex['contact:phone'] || '';
        card.website = ex.website || ex['contact:website'] || '';
        card.hours = ex.opening_hours || '';
        card.loading = false;
        renderCard();
      })
      .catch(() => {
        if (seq !== reverseSeq || !card) return;
        card.sub = 'Alamat tidak tersedia (luar talian?)';
        card.loading = false;
        renderCard();
      });
  };

  HT.longPress = function (lng, lat) { HT.tap(lng, lat); };

  // ---- butang kad ----
  $('pc-close').addEventListener('click', () => { HT.hideCard(); clearPin(); });
  $('pc-nav').addEventListener('click', () => {
    if (!card) return;
    setDestination(card.lng, card.lat, card.name);
    clearPin();
  });
  $('pc-save').addEventListener('click', () => {
    if (!card) return;
    let favs = getFavs();
    const i = favs.findIndex(f => Math.abs(f.lat - card.lat) < 1e-4 && Math.abs(f.lng - card.lng) < 1e-4);
    if (i >= 0) { favs.splice(i, 1); toast('☆ Dibuang dari kegemaran'); }
    else {
      favs.push({ name: card.name, lat: card.lat, lng: card.lng });
      if (favs.length > 20) favs = favs.slice(-20);
      toast('⭐ Disimpan ke kegemaran');
    }
    saveFavs(favs); renderFavs(); renderCard();
  });
  $('pc-share').addEventListener('click', () => {
    if (card) sharePlace(card);
  });
  $('pc-stop').addEventListener('click', () => {
    if (!card) return;
    if (!S.dest) { toast('Tetapkan destinasi akhir dulu'); return; }
    addStop(card.lng, card.lat, card.name);
    toast('+ Hentian: ' + card.name);
    HT.hideCard(); clearPin();
  });
  $('pc-call').addEventListener('click', () => {
    if (card && card.phone) location.href = 'tel:' + card.phone.replace(/[^\d+]/g, '');
  });
  $('pc-site').addEventListener('click', () => {
    if (card && card.website) window.open(card.website, '_blank', 'noopener');
  });

  function sharePlace(p) {
    const url = 'https://www.openstreetmap.org/?mlat=' + p.lat + '&mlon=' + p.lng +
      '#map=17/' + p.lat + '/' + p.lng;
    const text = (p.name || 'Lokasi') + ' — ' + url;
    if (navigator.share) {
      navigator.share({ title: p.name || 'Lokasi', text: text, url: url }).catch(() => {});
    } else if (navigator.clipboard) {
      navigator.clipboard.writeText(text).then(() => toast('🔗 Pautan disalin'));
    } else {
      toast(url, 6000);
    }
  }

  // Seret kad ke bawah untuk tutup (gaya bottom sheet).
  (function dragCard() {
    const cardEl = $('placecard'), grab = $('pc-grab');
    let y0 = null;
    grab.addEventListener('touchstart', e => { y0 = e.touches[0].clientY; }, { passive: true });
    grab.addEventListener('touchmove', e => {
      if (y0 == null) return;
      const dy = e.touches[0].clientY - y0;
      if (dy > 0) cardEl.style.transform = 'translateY(' + Math.min(dy, 140) + 'px)';
    }, { passive: true });
    grab.addEventListener('touchend', e => {
      if (y0 == null) return;
      const dy = (e.changedTouches[0] || {}).clientY - y0;
      cardEl.style.transform = '';
      if (dy > 60) { HT.hideCard(); clearPin(); }
      y0 = null;
    });
  })();

  // ================================================================ carian
  let searchSeq = 0;
  let lastIndexAt = 0;

  function localResults(q) {
    const n = q.toLowerCase();
    const out = [];
    const push = (name, lat, lng, sub, icon, rank) => {
      if (!name || lat == null || lng == null) return;
      out.push({ name: name, sub: sub, lat: +lat, lng: +lng, icon: icon, rank: rank, local: true });
    };
    for (const f of getFavs()) {
      if ((f.name || '').toLowerCase().includes(n)) push(f.name, f.lat, f.lng, 'Kegemaran', '⭐', 5);
    }
    for (const h of getHistory()) {
      if ((h.name || '').toLowerCase().includes(n)) push(h.name, h.lat, h.lng, 'Pernah dicari', '🕘', 4);
    }
    for (const p of getMyPlaces()) {
      if ((p.name || '').toLowerCase().includes(n)) push(p.name, p.lat, p.lng, 'Tempat saya', '📌', 4);
    }
    const extra = (typeof EXTRA_PLACES !== 'undefined' ? EXTRA_PLACES : []);
    for (const p of extra) {
      const hay = [p.name, p.addr].concat(p.alt || []).join(' ').toLowerCase();
      if (hay.includes(n)) push(p.name, p.lat, p.lng, p.addr || 'Tempat tambahan', '📌', 3);
    }
    return out;
  }

  // Permintaan dengan had masa: satu pelayan perlahan TIDAK boleh menahan
  // seluruh carian (Nominatim/Photon/awan kadang lambat atau disekat).
  function fetchJSON(url, ms) {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), ms || 4500);
    return fetch(url, { signal: ctl.signal, headers: { 'Accept': 'application/json', 'User-Agent': 'HalaTuju/1.0' } })
      .then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .finally(() => clearTimeout(t));
  }

  function fetchNominatim(q) {
    const url = 'https://nominatim.openstreetmap.org/search?format=jsonv2&addressdetails=1' +
      '&extratags=1&limit=12&countrycodes=my&accept-language=ms&q=' + encodeURIComponent(q);
    return fetchJSON(url)
      .then(rs => (rs || []).map(r => {
        const full = r.display_name || '';
        const parts = full.split(',');
        return {
          name: r.name || parts[0],
          sub: parts.slice(1, 4).join(',').trim(),
          lat: parseFloat(r.lat), lng: parseFloat(r.lon),
          icon: iconFor({ class: r.class, type: r.type }, '📍'),
          cat: prettyCat(r.type),
          rank: 2,
        };
      }).filter(x => isFinite(x.lat) && isFinite(x.lng)));
  }

  function fetchPhoton(q) {
    const pos = S.userPos;
    let url = 'https://photon.komoot.io/api/?limit=12&q=' + encodeURIComponent(q);
    if (pos) url += '&lat=' + pos[1] + '&lon=' + pos[0];
    return fetchJSON(url)
      .then(d => (d.features || []).map(f => {
        const p = f.properties || {};
        const g = f.geometry && f.geometry.coordinates;
        if (!g) return null;
        const sub = [p.street, p.district, p.city || p.county, p.state].filter(Boolean).join(', ');
        return {
          name: p.name || p.street || q,
          sub: sub,
          lat: g[1], lng: g[0],
          icon: iconFor(p, '📍'),
          cat: prettyCat(p.osm_value),
          rank: 1.5,
        };
      }).filter(Boolean));
  }

  function fetchCloud(q) {
    return fetchJSON(PLACES_ENDPOINT + '/search?q=' + encodeURIComponent(q), 3500)
      .then(d => (d.places || []).map(p => ({
        name: p.name, sub: 'Pangkalan berkembar HalaTuju', lat: p.lat, lng: p.lng,
        icon: '🌐', rank: 1,
      })));
  }

  function dedupe(items) {
    const map = new Map();
    for (const it of items) {
      const key = it.lat.toFixed(4) + ',' + it.lng.toFixed(4);
      const prev = map.get(key);
      // Simpan yang paling "kaya": rank tinggi & nama lebih panjang.
      if (!prev || it.rank > prev.rank ||
          (it.rank === prev.rank && (it.name || '').length > (prev.name || '').length)) {
        map.set(key, it);
      }
    }
    return Array.from(map.values());
  }

  function sortByRelevance(items, q) {
    const n = q.toLowerCase();
    return items.sort((a, b) => {
      const sa = (b.rank || 0) - (a.rank || 0);
      if (Math.abs(sa) > 0.01) return sa;
      const na = (a.name || '').toLowerCase().startsWith(n) ? 0 : 1;
      const nb = (b.name || '').toLowerCase().startsWith(n) ? 0 : 1;
      if (na !== nb) return na - nb;
      const da = S.userPos ? dist(S.userPos[1], S.userPos[0], a.lat, a.lng) : 0;
      const db = S.userPos ? dist(S.userPos[1], S.userPos[0], b.lat, b.lng) : 0;
      return da - db;
    });
  }

  function renderResultsUI(items, q) {
    const box = $('results');
    box.innerHTML = '';
    if (!items.length) {
      box.innerHTML = '<div class="res-item"><div class="res-body"><div class="name">Tiada hasil</div>' +
        '<div class="sub">Cuba ejaan lain, atau tekan peta untuk pilih lokasi.</div></div></div>';
      box.classList.add('show');
      return;
    }
    const local = items.filter(i => i.local);
    const remote = items.filter(i => !i.local);
    const add = (groupName, arr) => {
      if (!arr.length) return;
      if (groupName) {
        const g = document.createElement('div');
        g.className = 'res-group';
        g.textContent = groupName;
        box.appendChild(g);
      }
      arr.forEach(it => box.appendChild(makeRow(it, q)));
    };
    add('Tempat anda', local);
    add(local.length ? 'Hasil carian' : '', remote);

    // Baris pertama disorot supaya Enter terus berfungsi.
    const first = box.querySelector('.res-item');
    if (first) first.classList.add('active');
    box.classList.add('show');
  }

  function makeRow(it, q) {
    const row = document.createElement('div');
    row.className = 'res-item';
    const d = S.userPos ? dist(S.userPos[1], S.userPos[0], it.lat, it.lng) : null;
    row.innerHTML =
      '<div class="res-ic">' + esc(it.icon || '📍') + '</div>' +
      '<div class="res-body"><div class="name">' + esc(it.name) + '</div>' +
      '<div class="sub">' + esc(it.sub || it.cat || '') + '</div></div>' +
      (d != null && d < 300000 ? '<div class="res-dist">' + fmtD(d) + '</div>' : '');
    row.addEventListener('click', () => pick(it));
    return row;
  }

  function pick(it) {
    $('results').classList.remove('show');
    if (S.addStopMode && S.dest) {
      addStop(it.lng, it.lat, it.name);
      S.addStopMode = false;
      toast('+ Hentian: ' + it.name);
      $('q').value = '';
      $('clear').style.display = 'none';
      return;
    }
    // Gaya Maps: papar kad dahulu, pengguna tekan "Pandu".
    dropPin(it.lng, it.lat);
    showCard({
      lng: it.lng, lat: it.lat, name: it.name, sub: it.sub || '',
      icon: it.icon, cat: it.cat || '',
    });
    if (S.map) S.map.easeTo({ center: [it.lng, it.lat], zoom: Math.max(S.map.getZoom(), 15), duration: 550 });
  }

  HT.search = function (text) {
    const q = (text || '').trim();
    if (q.length < 2) return;
    const seq = ++searchSeq;

    // Hasil tempatan (kegemaran/sejarah/tempat saya) dipaparkan SERTA-MERTA,
    // kemudian hasil rangkaian mengisi masuk kumpulan kedua bila tiba.
    const locals = localResults(q);
    const remote = [];
    const paint = () => {
      if (seq !== searchSeq) return;
      renderResultsUI(sortByRelevance(dedupe(locals.concat(remote)), q), q);
    };
    if (locals.length) paint();
    else if (!$('results').querySelector('.res-item')) {
      // Tunjuk "mencari…" segera supaya ketikan tidak nampak mati.
      $('results').innerHTML = '<div class="res-item"><div class="res-body">' +
        '<div class="name">Mencari…</div><div class="sub">' + esc(q) + '</div></div></div>';
      $('results').classList.add('show');
    }

    const add = promise => promise
      .then(list => { if (seq !== searchSeq) return; remote.push.apply(remote, list); paint(); })
      .catch(() => {});

    add(fetchNominatim(q));
    add(fetchPhoton(q));
    add(fetchCloud(q));

    // Jika semua sumber gagal (luar talian), beritahu selepas 5 s.
    setTimeout(() => {
      if (seq !== searchSeq) return;
      const rows = $('results').querySelectorAll('.res-item');
      if (!rows.length || (rows.length === 1 && /Mencari/.test(rows[0].textContent))) {
        renderResultsUI([], q);
      }
    }, 5000);
  };

  // ---- papan kekunci: ↑ ↓ Enter Esc ----
  $('q').addEventListener('keydown', e => {
    const box = $('results');
    if (!box.classList.contains('show')) return;
    const rows = Array.prototype.slice.call(box.querySelectorAll('.res-item'));
    if (!rows.length) return;
    let i = rows.findIndex(r => r.classList.contains('active'));
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      i = e.key === 'ArrowDown' ? Math.min(rows.length - 1, i + 1) : Math.max(0, i - 1);
      rows.forEach(r => r.classList.remove('active'));
      rows[i].classList.add('active');
      rows[i].scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (rows[i]) rows[i].click();
    } else if (e.key === 'Escape') {
      box.classList.remove('show');
    }
  });

  // ================================================================ kategori
  function buildCategories() {
    const grid = $('cat-grid');
    grid.innerHTML = '';
    CATEGORIES.forEach(cat => {
      const b = document.createElement('button');
      b.className = 'cat-item';
      b.innerHTML = '<span class="ci">' + svgIcon(cat.i) + '</span><span>' + esc(cat.label) + '</span>';
      b.addEventListener('click', () => searchCategory(cat));
      grid.appendChild(b);
    });
  }

  function searchCategory(cat) {
    $('catsheet').classList.add('hidden');
    if (!S.userPos) { toast('Lokasi belum dikesan. Tunggu isyarat GPS…'); return; }
    const [lng, lat] = S.userPos;
    const base = 'https://photon.komoot.io/api/?limit=25&lat=' + lat + '&lon=' + lng +
      '&q=' + encodeURIComponent(cat.q);
    const toItems = feats => feats.map(f => {
      const p = f.properties || {};
      const g = f.geometry && f.geometry.coordinates;
      if (!g) return null;
      return {
        name: p.name || cat.label,
        sub: [p.street, p.district, p.city].filter(Boolean).join(', '),
        lat: g[1], lng: g[0], icon: cat.ic, cat: cat.label, rank: 1,
      };
    }).filter(Boolean);

    toast('Mencari ' + cat.label.toLowerCase() + ' berdekatan…', 6000);
    fetchJSON(base + '&osm_tag=' + encodeURIComponent(cat.tag), 6000)
      .then(d => {
        const items = toItems(d.features || []);
        // Photon sering kosong untuk tag sempit (cth amenity:toilets, tourism:hotel).
        // Cuba semula tanpa penapis tag: hasil lebih luas, tapi masih ikut kata kunci.
        if (items.length < 3) return fetchJSON(base, 6000).then(d2 => items.length ? items : toItems(d2.features || []));
        return items;
      })
      .then(items => {
        items.sort((a, b) => dist(lat, lng, a.lat, a.lng) - dist(lat, lng, b.lat, b.lng));
        if (!items.length) { toast('Tiada ' + cat.label.toLowerCase() + ' ditemui berdekatan.'); return; }
        renderResultsUI(items.slice(0, 12), cat.label);
      })
      .catch(() => toast('Carian kategori gagal. Semak sambungan anda.'));
  }

  $('catbtn').addEventListener('click', () => $('catsheet').classList.remove('hidden'));
  $('cat-close').addEventListener('click', () => $('catsheet').classList.add('hidden'));
  $('catsheet').addEventListener('click', e => {
    if (e.target === $('catsheet')) $('catsheet').classList.add('hidden');
  });
  buildCategories();

  // ================================================================ panduan lorong
  const LANE_GLYPH = {
    left: '↰', 'sharp left': '↰', 'slight left': '↖', straight: '↑',
    'slight right': '↗', right: '↱', 'sharp right': '↱', uturn: '↺', merge: '⤳',
  };

  HT.guidance = function (next, ctx) {
    const bar = $('lanebar');
    const lanes = next && next.lanes;
    // Lorong hanya berguna bila simpang hampir & data benar-benar ada.
    if (!lanes || !lanes.length || !ctx || ctx.dist > 900) {
      bar.classList.add('hidden');
      return;
    }
    let html = '';
    for (const ln of lanes.slice(0, 6)) {
      const ind = (ln.indications && ln.indications[0]) || 'straight';
      const glyph = LANE_GLYPH[ind] || '↑';
      html += '<div class="lane ' + (ln.valid ? 'on' : '') + '">' + glyph + '</div>';
    }
    bar.innerHTML = html;
    bar.classList.remove('hidden');
  };

  // ================================================================ amaran bahaya
  HT.alerts = function (list) {
    const bar = $('alertsbar');
    if (!list || !list.length) {
      bar.classList.add('hidden');
      bar.innerHTML = '';
      return;
    }
    bar.innerHTML = list.slice(0, 2).map(h =>
      '<div class="alert-chip ' + (h.warn ? 'warn' : '') + '">' +
      '<span class="ac-ic">' + esc(h.icon) + '</span>' + esc(h.label) +
      '<span class="ac-dist">' + fmtD(h.along) + '</span></div>').join('');
    bar.classList.remove('hidden');
  };

  // ================================================================ ketibaan
  let lastSummary = null;

  HT.arrive = function (s) {
    s = s || {};
    // Terima kedua-dua penamaan (distM/durSec/avgKmh daripada app.js, atau
    // dist/dur/avg daripada pemanggil lain) dan jangan biar NaN terpapar.
    const distM = Number(s.distM || s.dist || 0);
    const durSec = Number(s.durSec || s.dur || 0);
    const avgKmh = Number(s.avgKmh || 0) || (durSec > 0 ? (distM / durSec) * 3.6 : 0);
    lastSummary = s;
    $('arrive-sub').textContent = s.name || 'Destinasi';
    $('arrive-stats').innerHTML =
      '<div class="ac-stat"><b>' + fmtD(distM) + '</b><span>Jarak</span></div>' +
      '<div class="ac-stat"><b>' + fmtTime(durSec) + '</b><span>Masa</span></div>' +
      '<div class="ac-stat"><b>' + Math.round(avgKmh) + '</b><span>km/j purata</span></div>';
    $('arrivecard').classList.remove('hidden');
  };

  $('arrive-done').addEventListener('click', () => {
    $('arrivecard').classList.add('hidden');
    if (S.navigating) stopNavigation();
  });
  $('arrive-share').addEventListener('click', () => {
    if (!lastSummary) return;
    const txt = 'Saya telah tiba di ' + (lastSummary.name || 'destinasi') + ' — ' +
      fmtD(lastSummary.distM) + ' dalam ' + fmtTime(lastSummary.durSec) + '.';
    if (navigator.share) navigator.share({ title: 'HalaTuju', text: txt }).catch(() => {});
    else if (navigator.clipboard) navigator.clipboard.writeText(txt).then(() => toast('🔗 Disalin'));
  });

  // ================================================================ alat navigasi
  function syncNavTools() {
    $('mutebtn').classList.toggle('off', !!S.muted);
    $('mutebtn').title = S.muted ? 'Hidupkan suara' : 'Senyapkan suara';
    $('northbtn').classList.toggle('off', !!S.northUp);
    $('northbtn').title = S.northUp ? 'Utara di atas (ketik: ikut hala)' : 'Ikut hala (ketik: utara di atas)';
    $('pitchbtn').textContent = S.pitch3d === false ? '2D' : '3D';
  }
  syncNavTools();

  $('mutebtn').addEventListener('click', () => {
    S.muted = !S.muted;
    localStorage.setItem('halaTuju.muted', S.muted ? '1' : '0');
    if (!S.muted) speak('Panduan suara dihidupkan');
    else if ('speechSynthesis' in window) speechSynthesis.cancel();
    syncNavTools();
  });

  $('northbtn').addEventListener('click', () => {
    S.northUp = !S.northUp;
    camState = null; // kamera mula semula dengan bearing baharu
    if (S.map) {
      const b = S.northUp ? 0 : (S.roadBearing != null ? S.roadBearing : S.map.getBearing());
      S.map.easeTo({ bearing: b, duration: 450 });
    }
    syncNavTools();
  });

  $('pitchbtn').addEventListener('click', () => {
    S.pitch3d = S.pitch3d === false;
    localStorage.setItem('halaTuju.pitch3d', S.pitch3d ? '1' : '0');
    camState = null;
    if (S.map) S.map.easeTo({ pitch: S.pitch3d ? 45 : 0, duration: 450 });
    syncNavTools();
  });

  // ================================================================ panel laluan
  HT.onRoute = function () {
    HT.hideCard();
    $('alertsbar').classList.add('hidden');
  };

  // Nota kesesakan dalam panel laluan: "🚦 Jam 1.2 km di laluan ini".
  HT.onTraffic = function (sum) {
    let el = $('trafficnote');
    if (!el) {
      el = document.createElement('div');
      el.id = 'trafficnote';
      el.className = 'sub';
      el.style.cssText = 'font-size:12px;color:var(--ink-2);margin:8px 0 0;display:none';
      const body = $('sheetbody');
      if (body) body.insertBefore(el, body.firstChild);
    }
    if (!sum || (!sum.redM && !sum.yellowM)) {
      el.style.display = 'none';
      el.textContent = '';
      return;
    }
    el.style.display = 'block';
    el.textContent = sum.redM
      ? '🔴 Jam ' + fmtD(sum.redM) + ' di laluan ini'
      : '🟡 Trafik sederhana ' + fmtD(sum.yellowM);
  };

  // ================================================================ bottom sheet
  (function dragSheet() {
    const panel = $('routepanel'), handle = $('sheethandle');
    if (!panel || !handle) return;
    let y0 = null, moved = false;
    handle.addEventListener('touchstart', e => {
      y0 = e.touches[0].clientY; moved = false;
      panel.classList.add('dragging');
    }, { passive: true });
    handle.addEventListener('touchmove', e => {
      if (y0 == null) return;
      if (Math.abs(e.touches[0].clientY - y0) > 8) moved = true;
    }, { passive: true });
    handle.addEventListener('touchend', e => {
      panel.classList.remove('dragging');
      if (y0 == null) return;
      const dy = (e.changedTouches[0] || {}).clientY - y0;
      y0 = null;
      if (!moved) return;              // ketikan biasa → app.js uruskan
      e.preventDefault();              // elak klik sintetik (dua kali toggle)
      if (dy < -30) panel.classList.remove('collapsed');
      else if (dy > 30) panel.classList.add('collapsed');
    });
  })();

  // ================================================================ status rangkaian
  function syncNet() {
    $('netbar').classList.toggle('hidden', navigator.onLine);
  }
  window.addEventListener('online', syncNet);
  window.addEventListener('offline', syncNet);
  syncNet();

  // ================================================================ lain-lain
  // Bila destinasi ditetapkan dari mana-mana jalan, kad tempat ditutup.
  const _setDest = setDestination;
  window.setDestination = function (lng, lat, name) {
    HT.hideCard(); clearPin();
    return _setDest(lng, lat, name);
  };

  // Tekan butang kembali Android: tutup lapisan atas dahulu.
  window.addEventListener('popstate', () => {
    if (!$('arrivecard').classList.contains('hidden')) { $('arrivecard').classList.add('hidden'); return; }
    if (!$('placecard').classList.contains('hidden')) { HT.hideCard(); clearPin(); return; }
    if ($('results').classList.contains('show')) { $('results').classList.remove('show'); return; }
  });

  // Segarkan jarak dalam kad bila GPS bergerak.
  setInterval(() => {
    if (card && !$('placecard').classList.contains('hidden')) renderCard();
  }, 5000);
})();
