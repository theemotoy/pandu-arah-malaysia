// Ujian setempat untuk 4 Cloudflare Worker HalaTuju.
// Jalankan:  node --test tests/workers.test.mjs
//
// Guna SQLite SEBENAR (node:sqlite) dengan schema.sql asal, jadi SQL worker
// betul-betul diuji — bukan diandaikan. D1 tiruan meniru semantik D1:
//   .bind(...).run()   -> { results, meta:{ last_row_id, changes } }
//   .bind(...).first() -> baris | null
//
// Tujuan: bila wrangler / compatibility_date dinaikkan, jalankan ini dulu
// supaya tingkah laku worker terbukti TIDAK berubah sebelum deploy.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const load = (p) => import(new URL('../' + p, import.meta.url).href);

// ---------------------------------------------------------------- D1 tiruan
function makeD1(schemaRelPath) {
  const db = new DatabaseSync(':memory:');
  if (schemaRelPath) db.exec(readFileSync(join(ROOT, schemaRelPath), 'utf8'));

  const prepare = (sql) => {
    const stmt = db.prepare(sql);
    const isSelect = /^\s*select/i.test(sql);
    let bound = [];
    const api = {
      bind(...args) { bound = args; return api; },
      async run() {
        if (isSelect) return { results: stmt.all(...bound), meta: { changes: 0 } };
        const r = stmt.run(...bound);
        return {
          results: [],
          meta: { last_row_id: Number(r.lastInsertRowid), changes: Number(r.changes) },
        };
      },
      async first() {
        const row = stmt.get(...bound);
        return row === undefined ? null : row;
      },
      async all() { return { results: stmt.all(...bound) }; },
    };
    return api;
  };
  return { prepare, _db: db };
}

const req = (path, opts = {}) => new Request('https://worker.test' + path, opts);
const post = (path, body) => req(path, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});
const json = async (res) => ({ status: res.status, body: await res.json() });

// ============================================================ 1. AI worker
test('AI worker: asas + CORS + pengesahan input', async () => {
  const w = (await load('cloudflare-worker/src/index.js')).default;
  const env = { AI: { run: async () => ({ response: '{"query":"x","category":"other","amenity":"","action":"search"}' }) } };

  const pre = await w.fetch(req('/smartsearch', { method: 'OPTIONS' }), env);
  assert.equal(pre.headers.get('Access-Control-Allow-Origin'), '*');

  const info = await json(await w.fetch(req('/'), env));
  assert.equal(info.body.ok, true);
  assert.equal(info.body.endpoint, '/smartsearch');

  const kosong = await json(await w.fetch(post('/smartsearch', { text: '   ' }), env));
  assert.equal(kosong.status, 400);
  assert.match(kosong.body.error, /kosong/i);
});

test('AI worker: parse 3 bentuk respons Workers AI', async () => {
  const w = (await load('cloudflare-worker/src/index.js')).default;
  const payload = { query: 'restoran halal', category: 'food', amenity: 'restaurant', action: 'search' };

  // (a) { response: "<json>" }  — bentuk paling biasa
  let env = { AI: { run: async () => ({ response: JSON.stringify(payload) }) } };
  let r = await json(await w.fetch(post('/smartsearch', { text: 'cari kedai makan halal' }), env));
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.result, payload);

  // (b) OpenAI-compatible { choices:[{message:{content}}] } dengan pagar ```json
  env = { AI: { run: async () => ({ choices: [{ message: { content: '```json\n' + JSON.stringify(payload) + '\n```' } }] }) } };
  r = await json(await w.fetch(post('/smartsearch', { text: 'cari kedai makan halal' }), env));
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.result, payload);

  // (c) { result: { response } }
  env = { AI: { run: async () => ({ result: { response: JSON.stringify(payload) } }) } };
  r = await json(await w.fetch(post('/smartsearch', { text: 'cari kedai makan halal' }), env));
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.result, payload);
});

test('AI worker: respons bukan-JSON -> 422, AI melempar -> 500', async () => {
  const w = (await load('cloudflare-worker/src/index.js')).default;

  let env = { AI: { run: async () => ({ response: 'maaf, saya tidak faham' }) } };
  let r = await json(await w.fetch(post('/smartsearch', { text: 'bla' }), env));
  assert.equal(r.status, 422);

  env = { AI: { run: async () => { throw new Error('model down'); } } };
  r = await json(await w.fetch(post('/smartsearch', { text: 'bla' }), env));
  assert.equal(r.status, 500);
  assert.match(r.body.error, /model down/);
});

// ======================================================= 2. Geocode worker
test('Geocode worker: asas, kunci hilang, dan pemetaan hasil', async () => {
  const w = (await load('cloudflare-geocode/src/index.js')).default;

  const pre = await w.fetch(req('/search', { method: 'OPTIONS' }), {});
  assert.equal(pre.headers.get('Access-Control-Allow-Origin'), '*');

  const info = await json(await w.fetch(req('/'), {}));
  assert.equal(info.body.name, 'HalaTuju Geocode');

  // tiada q -> senarai kosong
  assert.deepEqual((await json(await w.fetch(req('/search'), {}))).body.places, []);

  // q ada tapi kunci tiada -> 500
  const noKey = await json(await w.fetch(req('/search?q=klinik'), {}));
  assert.equal(noKey.status, 500);
  assert.match(noKey.body.error, /key|kunci/i);

  // kunci ada + OpenCage dipalsukan
  const orig = globalThis.fetch;
  let dipanggil = null;
  globalThis.fetch = async (url) => {
    dipanggil = String(url);
    return new Response(JSON.stringify({
      results: [
        { formatted: 'Klinik Kesihatan Ampang', geometry: { lat: 3.15, lng: 101.75 }, components: {} },
        { formatted: 'Tiada koordinat', geometry: {}, components: {} }, // mesti ditapis keluar
      ],
    }), { headers: { 'Content-Type': 'application/json' } });
  };
  try {
    const r = await json(await w.fetch(req('/search?q=klinik&lat=3.14&lng=101.69'), { OPENCAGE_KEY: 'uji' }));
    assert.equal(r.body.places.length, 1);
    assert.equal(r.body.places[0].name, 'Klinik Kesihatan Ampang');
    assert.equal(r.body.places[0].lat, 3.15);
    assert.match(dipanggil, /countrycode=my/);
    assert.match(dipanggil, /proximity=3\.14(%2C|,)/);
  } finally { globalThis.fetch = orig; }
});

// ======================================================= 3. Places worker
test('Places worker: add, duplikat, search, nearby, stats', async () => {
  const w = (await load('cloudflare-places/src/index.js')).default;
  const env = { DB: makeD1('cloudflare-places/schema.sql') };

  const info = await json(await w.fetch(req('/'), env));
  assert.ok(info.body.endpoints.includes('/add'));

  // tambah sah
  const a1 = await json(await w.fetch(post('/add', { name: 'Warung Pak Ali', lat: 3.15, lng: 101.70, type: 'food' }), env));
  assert.equal(a1.body.ok, true);
  assert.ok(a1.body.id > 0);

  // duplikat (nama sama, koordinat ~110m)
  const a2 = await json(await w.fetch(post('/add', { name: 'Warung Pak Ali', lat: 3.1505, lng: 101.7005 }), env));
  assert.equal(a2.body.duplicate, true);

  // input tidak sah
  assert.equal((await json(await w.fetch(post('/add', { lat: 1, lng: 1 }), env))).status, 400);
  assert.equal((await json(await w.fetch(post('/add', { name: 'X' }), env))).status, 400);

  // carian
  const s = await json(await w.fetch(req('/search?q=Warung'), env));
  assert.equal(s.body.places.length, 1);
  assert.equal(s.body.places[0].name, 'Warung Pak Ali');
  assert.deepEqual((await json(await w.fetch(req('/search?q='), env))).body.places, []);

  // berdekatan
  const n = await json(await w.fetch(req('/nearby?lat=3.15&lng=101.70'), env));
  assert.equal(n.body.places.length, 1);
  assert.deepEqual((await json(await w.fetch(req('/nearby?lat=abc&lng=1'), env))).body.places, []);

  // statistik
  const st = await json(await w.fetch(req('/stats'), env));
  assert.equal(st.body.total, 1);
  assert.equal(st.body.addedToday, 1);
});

test('Places worker: /index tapis luar Malaysia & dedup', async () => {
  const w = (await load('cloudflare-places/src/index.js')).default;
  const env = { DB: makeD1('cloudflare-places/schema.sql') };

  const r = await json(await w.fetch(post('/index', {
    places: [
      { name: 'Kedai Johor', lat: 1.49, lng: 103.75 },   // dalam MY -> masuk
      { name: 'Kedai Singapura', lat: 1.35, lng: 103.82 }, // lat < 0.5? tidak, tapi lng 103.82 dalam 98-120 -> masuk
      { name: 'Kedai Bangkok', lat: 13.75, lng: 100.5 },  // lat > 8 -> ditolak
      { name: 'Kedai Johor', lat: 1.49, lng: 103.75 },    // duplikat -> ditolak
      { name: '', lat: 1.5, lng: 103.7 },                 // tiada nama -> ditolak
      { name: 'Rosak', lat: 'abc', lng: 103.7 },          // koordinat rosak -> ditolak
    ],
  }), env));
  assert.equal(r.body.ok, true);
  assert.equal(r.body.indexed, 2);

  // batch kosong
  assert.equal((await json(await w.fetch(post('/index', {}), env))).body.indexed, 0);
});

test('Places worker: /delete perlu kunci admin', async () => {
  const w = (await load('cloudflare-places/src/index.js')).default;
  const env = { DB: makeD1('cloudflare-places/schema.sql'), ADMIN_KEY: 'rahsia' };

  const a = await json(await w.fetch(post('/add', { name: 'Tempat Uji', lat: 3.1, lng: 101.6 }), env));
  const id = a.body.id;

  assert.equal((await json(await w.fetch(post('/delete', { id, key: 'salah' }), env))).status, 403);
  assert.equal((await json(await w.fetch(post('/delete', { id }), env))).status, 403);
  assert.equal((await json(await w.fetch(post('/delete', { id, key: 'rahsia' }), env))).body.ok, true);
  // padam dua kali -> tidak dijumpai
  assert.equal((await json(await w.fetch(post('/delete', { id, key: 'rahsia' }), env))).body.ok, false);
  assert.equal((await json(await w.fetch(post('/delete', {}), env))).status, 400);
});

// ====================================================== 4. Traffic worker
test('Traffic worker: report -> traffic dengan tahap warna betul', async () => {
  const w = (await load('cloudflare-traffic/src/index.js')).default;
  const env = { DB: makeD1('cloudflare-traffic/schema.sql') };

  const info = await json(await w.fetch(req('/'), env));
  assert.ok(info.body.endpoints.includes('/report'));

  // tiga laporan dalam grid ~1km sama, kelajuan berbeza
  for (const speed of [80, 40, 10]) {
    const r = await json(await w.fetch(post('/report', { lat: 3.1501, lng: 101.7001, speed, heading: 90 }), env));
    assert.equal(r.body.ok, true);
  }
  // input tidak sah
  assert.equal((await json(await w.fetch(post('/report', { lng: 101.7 }), env))).status, 400);

  const t = await json(await w.fetch(req('/traffic?minLat=3.0&maxLat=3.3&minLng=101.5&maxLng=101.9'), env));
  assert.equal(t.body.ok, true);
  assert.equal(t.body.segments.length, 1);
  assert.equal(t.body.segments[0].count, 3);
  // purata (80+40+10)/3 = 43.3 -> kuning
  assert.equal(t.body.segments[0].level, 'yellow');

  // bbox hilang -> 400
  assert.equal((await json(await w.fetch(req('/traffic'), env))).status, 400);
});

test('Traffic worker: insiden sah/tidak sah + senarai', async () => {
  const w = (await load('cloudflare-traffic/src/index.js')).default;
  const env = { DB: makeD1('cloudflare-traffic/schema.sql') };

  assert.equal((await json(await w.fetch(post('/incident', { lat: 3.1, lng: 101.7, type: 'bukan' }), env))).status, 400);
  assert.equal((await json(await w.fetch(post('/incident', { lat: 3.1, lng: 101.7 }), env))).status, 400);

  for (const type of ['accident', 'jam', 'hazard', 'police']) {
    assert.equal((await json(await w.fetch(post('/incident', { lat: 3.1, lng: 101.7, type }), env))).body.ok, true);
  }
  const l = await json(await w.fetch(req('/incidents?minLat=3.0&maxLat=3.2&minLng=101.6&maxLng=101.8'), env));
  assert.equal(l.body.incidents.length, 4);
  assert.equal((await json(await w.fetch(req('/incidents'), env))).status, 400);
});

test('Traffic worker: telemetry simpan & papar', async () => {
  const w = (await load('cloudflare-traffic/src/index.js')).default;
  const env = { DB: makeD1('cloudflare-traffic/schema.sql') };

  assert.equal((await json(await w.fetch(post('/telemetry', { detail: 'x' }), env))).status, 400);
  for (const type of ['reroute', 'reroute', 'arrive']) {
    const r = await json(await w.fetch(post('/telemetry', { type, detail: 'uji', lat: 3.1, lng: 101.7 }), env));
    assert.equal(r.body.ok, true);
  }
  const v = await json(await w.fetch(req('/telemetry/view?hours=24'), env));
  assert.equal(v.body.ok, true);
  const reroute = v.body.summary.find(s => s.type === 'reroute');
  assert.equal(reroute.c, 2);
  assert.equal(v.body.recent.length, 3);
});

// ============================================== 5. Semakan silang: tiada Node API
test('Tiada worker bergantung pada API Node (selamat untuk nodejs_compat auto-on)', () => {
  const files = [
    'cloudflare-worker/src/index.js',
    'cloudflare-geocode/src/index.js',
    'cloudflare-places/src/index.js',
    'cloudflare-traffic/src/index.js',
  ];
  const terlarang = /require\(|from ['"]node:|process\.|Buffer\.|__dirname|__filename/;
  for (const f of files) {
    const src = readFileSync(join(ROOT, f), 'utf8');
    assert.doesNotMatch(src, terlarang, `${f} menggunakan API Node`);
  }
});
