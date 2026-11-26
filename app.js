/* =========================================================
   せどり管理  app.js
   - データ: 端末(localStorage + IndexedDB写真) → Googleスプレッドシート(GAS)に同期
     key: s-settings ／ s-YYYY-MM（その月に仕入れた商品・まとめ仕入れ・その月の共通経費）
   - 配達トラッカーと同じGASを使う（配達側は settings / m- しか読まないので影響なし）
   - カレンダー登録・毎朝の報告・売れ残りアラートはGASが担当
   - 売れた・入金・目標達成はアプリからDiscordへ
   ========================================================= */
'use strict';

/* ---------- util ---------- */
const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const pad = n => String(n).padStart(2, '0');
const ymd = d => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
const parseD = s => { const [a, b, c] = String(s).slice(0, 10).split('-').map(Number); return new Date(a, b - 1, c); };
const today = () => ymd(new Date());
const WD = ['日', '月', '火', '水', '木', '金', '土'];
const yen = n => (n < 0 ? '−' : '') + '¥' + Math.abs(Math.round(+n || 0)).toLocaleString('ja-JP');
const yenK = n => { n = +n || 0; const s = n < 0 ? '−' : ''; n = Math.abs(n); return s + (n >= 10000 ? (n / 10000).toFixed(1).replace(/\.0$/, '') + '万' : Math.round(n).toLocaleString()); };
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const num = v => { v = String(v ?? '').replace(/[^\d.\-]/g, ''); return v === '' || isNaN(+v) ? 0 : +v; };
const clone = o => JSON.parse(JSON.stringify(o));
const daysBetween = (a, b) => Math.round((parseD(b) - parseD(a)) / 86400000);
const addDays = (s, n) => { const d = parseD(s); d.setDate(d.getDate() + n); return ymd(d); };
const md = s => s ? `${+s.slice(5, 7)}/${+s.slice(8, 10)}` : '';
const dtLabel = s => s ? `${+s.slice(5, 7)}/${+s.slice(8, 10)}（${WD[parseD(s).getDay()]}）${s.slice(11, 16)}` : '';
function toast(t, ms = 2200) { const e = $('#toast'); e.textContent = t; e.classList.add('show'); clearTimeout(toast._t); toast._t = setTimeout(() => e.classList.remove('show'), ms); }
const isStandalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const isIOS = () => /iPhone|iPad|iPod/.test(navigator.userAgent);

/* ---------- 定数・初期設定 ---------- */
const STATUS = {
  bought: { l: '仕入れ済', c: '#8e8e93' },
  listed: { l: '出品中', c: '#64d2ff' },
  sold: { l: '売約', c: '#ff9f0a' },
  shipped: { l: '発送済', c: '#bf5af2' },
  paid: { l: '入金済', c: '#c8ff00' },
  own: { l: '自分用', c: '#5a5a60' },
  waste: { l: '廃棄', c: '#ff453a' }
};
const STOCK = ['bought', 'listed', 'sold', 'shipped'];   // 取引完了前＝在庫
const CONDS = ['新品・未使用', '未使用に近い', '目立った傷なし', 'やや傷あり', '傷あり', 'ジャンク'];
const PALETTE = ['#c8ff00', '#64d2ff', '#ff9f0a', '#bf5af2', '#ff453a', '#30d158', '#ff375f', '#ffd60a', '#5e5ce6', '#ac8e68'];
const DEFAULT_SETTINGS = {
  goal: 50000,
  // 手数料率（%）。2026年11月時点：メルカリ10%（端数切り捨て）、Yahoo!オークション10%、ラクマは基本10%（販売実績で変動）
  channels: [
    { id: 'mercari', name: 'メルカリ', rate: 10 },
    { id: 'rakuma', name: 'ラクマ', rate: 10 },
    { id: 'yahuoku', name: 'ヤフオク', rate: 10 },
    { id: 'jmty', name: 'ジモティー手渡し', rate: 0 }
  ],
  // 梱包・発送たのメル便（メルカリ公式ガイドの全国一律料金）
  tano: [{ s: 80, f: 1700 }, { s: 120, f: 2400 }, { s: 160, f: 3400 }, { s: 200, f: 5000 }, { s: 250, f: 8600 }, { s: 300, f: 12000 }, { s: 350, f: 18500 }, { s: 400, f: 25400 }, { s: 450, f: 33000 }],
  cats: ['財布', 'バッグ', '自転車', 'LEGO', '家電', '家具', 'その他'],
  brands: [],
  srcs: ['ジモティー', 'リサイクルショップ', 'メルカリ', 'ハードオフ'],
  expCats: ['梱包材', '交通費', '送料', '通信費', '備品', 'その他'],
  alert: { d1: 5, d2: 10, p1: 5, p2: 10 },
  discord: { url: '' },
  cal: true,
  last: { src: '', ch: 'mercari', listTime: '10:00', shipTime: '10:00' },
  recent: [],
  u: 0
};

/* ---------- storage ---------- */
const LS = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch (e) { storageWarn(); return false; } },
  del(k) { try { localStorage.removeItem(k); } catch (e) { } }
};
function storageWarn() { if (storageWarn.t && Date.now() - storageWarn.t < 60000) return; storageWarn.t = Date.now(); setTimeout(() => toast('⚠ 端末の保存容量がいっぱいです。スプレッドシート連携を確認してください', 6000), 0); }
// 写真（端末だけ。配達トラッカーの 'dt' とは別のDB）
const PH = (() => {
  let dbp = null;
  function open() { if (dbp) return dbp; dbp = new Promise((res, rej) => { if (!window.indexedDB) return rej('no idb'); const r = indexedDB.open('sd', 1); r.onupgradeneeded = () => r.result.createObjectStore('photos'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }); return dbp; }
  async function tx(mode, fn) { const db = await open(); return new Promise((res, rej) => { const t = db.transaction('photos', mode); const r = fn(t.objectStore('photos')); t.oncomplete = () => res(r && r.result); t.onerror = () => rej(t.error); }); }
  const urls = {};
  return {
    get: k => tx('readonly', s => s.get(k)).catch(() => null),
    put: (k, v) => { delete urls[k]; return tx('readwrite', s => s.put(v, k)).catch(() => { storageWarn(); }); },
    del: k => { delete urls[k]; return tx('readwrite', s => s.delete(k)).catch(() => { }); },
    async url(k) { if (urls[k] !== undefined) return urls[k]; const b = await this.get(k); urls[k] = b ? URL.createObjectURL(b) : null; return urls[k]; }
  };
})();

const D = Object.assign({ gas: { url: '', token: '' }, synced: false }, LS.get('sd.device', {}));
const saveDevice = () => LS.set('sd.device', D);
let S = { settings: loadSettings(LS.get('sd.settings', {})), months: {}, dirty: new Set(LS.get('sd.dirty', [])) };
function loadSettings(o) {
  const s = Object.assign(clone(DEFAULT_SETTINGS), o || {});
  s.alert = Object.assign(clone(DEFAULT_SETTINGS.alert), (o || {}).alert || {});
  s.discord = Object.assign(clone(DEFAULT_SETTINGS.discord), (o || {}).discord || {});
  s.last = Object.assign(clone(DEFAULT_SETTINGS.last), (o || {}).last || {});
  return s;
}
for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k && /^sd\.m\.\d{4}-\d{2}$/.test(k)) S.months[k.slice(5)] = LS.get(k, null); }

function newMonth() { return { items: [], lots: [], exps: [], del: [], flags: {}, u: 0 }; }
function month(k) { const m = S.months[k] || (S.months[k] = newMonth()); m.items = m.items || []; m.lots = m.lots || []; m.exps = m.exps || []; m.del = m.del || []; m.flags = m.flags || {}; return m; }
function touchMonth(k, delay) { const m = month(k); m.u = Date.now(); LS.set('sd.m.' + k, m); markDirty('s-' + k, delay); }
function saveSettings() { S.settings.u = Date.now(); LS.set('sd.settings', S.settings); markDirty('s-settings'); }
function markDirty(key, delay) { S.dirty.add(key); LS.set('sd.dirty', [...S.dirty]); Sync.schedule(delay || 3000); }

/* ---------- model ---------- */
const st = () => S.settings;
const chOf = id => st().channels.find(c => c.id === id) || { id, name: id || '—', rate: 10 };
function allItems() { const o = []; for (const k in S.months) for (const it of S.months[k].items || []) o.push(it); return o; }
function itemLoc(id) { for (const k in S.months) { const it = (S.months[k].items || []).find(x => x.id === id); if (it) return { k, it }; } return null; }
function saveItem(it, delay) { const loc = itemLoc(it.id); if (!loc) return; it.u = Date.now(); touchMonth(loc.k, delay); }
function addItem(it) { const k = (it.buyDate || today()).slice(0, 7); it.t = it.t || Date.now(); it.u = Date.now(); month(k).items.push(it); touchMonth(k); return it; }
function removeItem(id) { const loc = itemLoc(id); if (!loc) return; const m = month(loc.k); m.items = m.items.filter(x => x.id !== id); m.del = [...new Set([...(m.del || []), id])]; touchMonth(loc.k); PH.del(id); }
function allExps() { const o = []; for (const k in S.months) for (const e of S.months[k].exps || []) o.push(e); return o; }

/* ---------- 計算 ---------- */
const rateOf = it => +chOf(it.ch).rate || 0;
const feeFor = (price, rate) => Math.floor((+price || 0) * (+rate || 0) / 100);        // 端数切り捨て（メルカリ方式）
const feeOf = it => it.price ? (it.fee != null && it.fee !== '' ? +it.fee : feeFor(it.price, rateOf(it))) : 0;
const costOf = it => (+it.buy || 0) + (+it.travel || 0);                                    // 商品原価
const tanoFee = size => (st().tano.find(t => +t.s === +size) || {}).f || 0;
const shipOf = it => +it.ship || 0;
const packOf = it => +it.pack || 0;
const profitOf = it => (+it.price || 0) - feeOf(it) - shipOf(it) - packOf(it) - costOf(it);
const rateOfProfit = it => it.price ? profitOf(it) / it.price : 0;
function estProfit(price, it, rate) { // 予想・出品価格での見込み利益
  if (!price) return null; const r = rate != null ? rate : rateOf(it);
  return price - feeFor(price, r) - shipOf(it) - packOf(it) - costOf(it);
}
function breakEven(it, rate) { // これより安いと赤字
  const r = (rate != null ? rate : rateOf(it)) / 100;
  if (r >= 1) return Infinity;
  let p = Math.ceil((costOf(it) + shipOf(it) + packOf(it)) / (1 - r));
  const base = costOf(it) + shipOf(it) + packOf(it);
  while (p > 0 && (p - 1) - feeFor(p - 1, r * 100) >= base) p--;  // 手数料の切り捨てで1円下でも赤字にならない場合
  while (p - feeFor(p, r * 100) < base) p++;
  return p;
}
const listedDays = (it, ref = today()) => it.listDate ? Math.max(0, daysBetween(it.listDate, ref)) : 0;
function markdown(it, ref = today()) { // 値下げの提案
  if (it.st !== 'listed' || !it.listDate || !it.listPrice) return null;
  const a = st().alert, d = listedDays(it, ref);
  const lv = d >= a.d2 ? 2 : d >= a.d1 ? 1 : 0; if (!lv) return null;
  const pct = lv === 2 ? a.p2 : a.p1; const be = breakEven(it);
  let sug = Math.floor(it.listPrice * (1 - pct / 100) / 100) * 100;
  if (sug < be) sug = Math.ceil(be / 100) * 100;
  return { lv, days: d, pct, be, sug: sug < it.listPrice ? sug : null };
}
// 按分：予想売値の比率で割り、端数は最後の1品で調整
function allocate(total, weights) {
  const W = weights.reduce((a, b) => a + (+b || 0), 0); const n = weights.length;
  if (!n) return [];
  const out = weights.map(w => W > 0 ? Math.floor(total * (+w || 0) / W) : Math.floor(total / n));
  out[n - 1] += total - out.reduce((a, b) => a + b, 0);
  return out;
}
// 月の集計（売上は取引完了日＝doneDate の月で数える）
function monthAgg(k) {
  let sales = 0, gross = 0, n = 0, waste = 0, fee = 0, ship = 0, pack = 0, cost = 0;
  for (const it of allItems()) {
    if (it.st === 'paid' && (it.doneDate || '').startsWith(k)) { sales += +it.price || 0; gross += profitOf(it); n++; fee += feeOf(it); ship += shipOf(it); pack += packOf(it); cost += costOf(it); }
    if (it.st === 'waste' && (it.wasteDate || '').startsWith(k)) waste += costOf(it);
  }
  const ex = allExps().filter(e => (e.date || '').startsWith(k)).reduce((a, e) => a + (+e.amt || 0), 0);
  const profit = gross - ex - waste;
  return { sales, gross, n, ex, waste, profit, fee, ship, pack, cost };
}
function projection(k, profit, now = new Date()) {
  const [y, m] = k.split('-').map(Number); const dim = new Date(y, m, 0).getDate();
  if (k !== ymd(now).slice(0, 7)) return null;
  return Math.round(profit / now.getDate() * dim);
}
function stockValue() { const s = allItems().filter(it => STOCK.includes(it.st)); return { n: s.length, v: s.reduce((a, it) => a + costOf(it), 0) }; }

/* ---------- merge（複数端末で編集してもデータが消えないように） ---------- */
function mergeById(a = [], b = [], del = []) {
  const map = new Map();
  for (const e of [...a, ...b]) { const p = map.get(e.id); if (!p || (e.u || 0) > (p.u || 0)) map.set(e.id, e); }
  const ds = new Set(del); return [...map.values()].filter(e => !ds.has(e.id)).sort((x, y) => (x.t || 0) - (y.t || 0));
}
function mergeMonth(L, R) {
  if (!L) return clone(R); if (!R) return L;
  const del = [...new Set([...(L.del || []), ...(R.del || [])])];
  return { items: mergeById(L.items, R.items, del), lots: mergeById(L.lots, R.lots, del), exps: mergeById(L.exps, R.exps, del), del, flags: { ...(L.flags || {}), ...(R.flags || {}) }, u: Math.max(L.u || 0, R.u || 0) };
}

/* ---------- Googleスプレッドシート同期（配達トラッカーと同じGAS） ---------- */
const Sync = {
  t: null, due: 0, busy: false, state: 'local', last: 0,
  on() { const g = D.gas; return !!(g.url && /^https:\/\/script\.google\.com\//.test(g.url)); },
  schedule(ms = 3000) {
    if (!this.on()) { this.pill(); return; }
    const due = Date.now() + ms; if (this.t && this.due <= due) return;
    clearTimeout(this.t); this.due = due; this.t = setTimeout(() => { this.t = null; this.run(); }, ms); if (this.state !== 'run') this.pill('wait');
  },
  pill(s) {
    if (s) this.state = s; const p = $('#sync'); if (!p) return;
    const map = { local: ['', '端末に保存'], wait: ['warn', '同期待ち'], run: ['warn', '同期中…'], ok: ['ok', 'シート同期済'], err: ['bad', '同期エラー'], off: ['bad', 'オフライン'] };
    const v = this.on() ? (map[this.state] || map.ok) : map.local; p.className = 'pill ' + v[0]; p.querySelector('span').textContent = v[1];
  },
  async api(params, body) {
    const g = D.gas; const u = new URL(g.url);
    Object.entries({ ...params, token: g.token || '' }).forEach(([k, v]) => u.searchParams.set(k, v));
    const opt = body ? { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ ...body, token: g.token || '' }) } : {};
    const r = await fetch(u.toString(), { ...opt, redirect: 'follow' }); const j = await r.json(); if (!j.ok) throw new Error(j.error || 'GAS error'); return j;
  },
  async run(force) {
    if (!this.on()) return this.pill('local');
    if (this.busy) return this.schedule(3000);
    if (!navigator.onLine) return this.pill('off');
    this.busy = true; this.pill('run');
    try {
      if (force || Date.now() - this.last > 60000) {
        const items = (await this.api({ action: 'index' })).items || {};
        for (const [key, ru] of Object.entries(items)) {
          if (key === 's-settings') {
            if (!D.synced || (ru > (st().u || 0) && !S.dirty.has('s-settings'))) {
              const r = await this.api({ action: 'get', key }); if (r.data) { S.settings = loadSettings(r.data); S.settings.u = ru; LS.set('sd.settings', S.settings); S.dirty.delete('s-settings'); }
            }
          } else if (/^s-\d{4}-\d{2}$/.test(key)) {
            const mk = key.slice(2); const L = S.months[mk];
            if (!L || ru !== (L.u || 0)) {
              const r = await this.api({ action: 'get', key }); const merged = mergeMonth(L, r.data);
              if (L && JSON.stringify(merged) !== JSON.stringify(r.data)) { merged.u = Math.max(Date.now(), (merged.u || 0) + 1); S.dirty.add(key); }
              S.months[mk] = merged; LS.set('sd.m.' + mk, merged);
            }
          }
        }
        for (const mk of Object.keys(S.months)) { const m = S.months[mk]; if (!items['s-' + mk] && (m.items.length + m.exps.length + m.lots.length + m.del.length)) S.dirty.add('s-' + mk); }
        if (!items['s-settings']) S.dirty.add('s-settings');
        this.last = Date.now(); if (!D.synced) { D.synced = true; saveDevice(); }
      }
      for (const key of [...S.dirty]) {
        let data, u;
        if (key === 's-settings') { data = st(); u = st().u || Date.now(); }
        else if (/^s-\d{4}-\d{2}$/.test(key)) { const m = S.months[key.slice(2)]; if (!m) { S.dirty.delete(key); continue; } data = m; u = m.u || Date.now(); }
        else { S.dirty.delete(key); continue; }
        S.dirty.delete(key); LS.set('sd.dirty', [...S.dirty]);
        try { await this.api({}, { action: 'save', key, u, data }); }
        catch (err) { S.dirty.add(key); LS.set('sd.dirty', [...S.dirty]); throw err; }
      }
      this.pill('ok'); refresh();
    } catch (e) { console.warn('sync', e); this.pill(navigator.onLine ? 'err' : 'off'); this.schedule(60000); }
    this.busy = false;
  }
};

/* ---------- Discord（売れた・入金・目標達成） ---------- */
async function discord(text, manual) {
  const url = st().discord.url;
  if (!url || !/^https:\/\/(discord\.com|discordapp\.com)\/api\/webhooks\//.test(url)) { if (manual) toast('設定でDiscordのWebhook URLを入れてください'); return false; }
  const q = () => { const a = LS.get('sd.discordQ', []); a.push(text); LS.set('sd.discordQ', a.slice(-30)); };
  if (!navigator.onLine) { q(); return false; }
  const fd = new FormData(); fd.append('payload_json', JSON.stringify({ username: 'せどり管理', content: text.slice(0, 1900) }));
  try { await fetch(url, { method: 'POST', body: fd, mode: 'no-cors' }); return true; } catch (e) { q(); return false; }
}
async function flushDiscordQ() { const a = LS.get('sd.discordQ', []); if (!a.length || !navigator.onLine) return; LS.set('sd.discordQ', []); for (const t of a) await discord(t); }
function checkGoal() {
  const k = today().slice(0, 7), g = +st().goal; if (!g) return;
  const A = monthAgg(k), m = month(k);
  const send = (flag, text) => { if (m.flags[flag]) return; m.flags[flag] = 1; touchMonth(k); discord(text); toast(text.split('\n')[0].replace(/\*/g, ''), 4000); };
  if (A.profit >= g) { m.flags.g50 = 1; send('g100', `🎉 **今月の目標達成！**\n利益 ${yen(A.profit)}（目標 ${yen(g)}）`); }
  else if (A.profit >= g / 2) send('g50', `🔥 **目標の半分を突破**\n利益 ${yen(A.profit)}・あと ${yen(g - A.profit)}`);
}

/* ---------- 写真 ---------- */
function compressImage(file, max = 720) {
  return new Promise((res, rej) => {
    const img = new Image(); const u = URL.createObjectURL(file);
    img.onload = () => { const r = Math.min(1, max / Math.max(img.width, img.height)); const c = document.createElement('canvas'); c.width = Math.round(img.width * r); c.height = Math.round(img.height * r); c.getContext('2d').drawImage(img, 0, 0, c.width, c.height); URL.revokeObjectURL(u); c.toBlob(b => b ? res(b) : rej('blob'), 'image/jpeg', .72); };
    img.onerror = () => { URL.revokeObjectURL(u); rej('img'); }; img.src = u;
  });
}
async function paintThumbs() { for (const el of $$('[data-thumb]')) { const u = await PH.url(el.dataset.thumb); if (u) { el.style.backgroundImage = `url(${u})`; el.textContent = ''; } } }
async function sharePhoto(id, name) {
  const b = await PH.get(id); if (!b) return toast('先に写真を撮ってください');
  const file = new File([b], (name || 'item') + '.jpg', { type: 'image/jpeg' });
  if (navigator.canShare && navigator.canShare({ files: [file] })) { try { await navigator.share({ files: [file] }); } catch (e) { } }
  else toast('この端末では写真の共有ができません。メルカリアプリのカメラ検索を使ってください', 4000);
}
const mercariUrl = q => `https://jp.mercari.com/search?keyword=${encodeURIComponent(q || '')}&status=sold_out`;

/* ---------- 画面 ---------- */
let tab = 'home', mon = today().slice(0, 7), anaSeg = 'trend', anaPeriod = 'm', charts = [];
let fStatus = 'stock', fCat = '', fSort = 'new', fQ = '', selMode = false; const sel = new Set();
const TABS = [
  ['home', 'ホーム', '<path d="M3 11l9-7 9 7v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/>'],
  ['stock', '在庫', '<path d="M3 7l9-4 9 4-9 4-9-4z"/><path d="M3 7v10l9 4 9-4V7"/><path d="M12 11v10"/>'],
  ['ana', '分析', '<path d="M4 20V11M10 20V4M16 20v-6M22 20H2"/>'],
  ['exp', '経費', '<rect x="3" y="6" width="18" height="13" rx="3"/><path d="M3 10h18M7 15h4"/>'],
  ['set', '設定', '<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M4.2 4.2l2.1 2.1M17.7 17.7l2.1 2.1M2 12h3M19 12h3M4.2 19.8l2.1-2.1M17.7 6.3l2.1-2.1"/>']
];
function renderTabs() { $('#tabs').innerHTML = TABS.map(([k, l, p]) => `<button class="${tab === k ? 'on' : ''}" data-tab="${k}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${p}</svg>${l}</button>`).join(''); }
$('#tabs').addEventListener('click', e => { const b = e.target.closest('[data-tab]'); if (!b) return; tab = b.dataset.tab; selMode = false; sel.clear(); render(); scrollTo(0, 0); });

function render() {
  charts.forEach(c => c.destroy()); charts = [];
  renderTabs(); Sync.pill();
  $('#view').innerHTML = ({ home: vHome, stock: vStock, ana: vAna, exp: vExp, set: vSet })[tab]();
  const fab = ['home', 'stock'].includes(tab) && !selMode;
  $('#fab').classList.toggle('hidden', !fab); document.body.classList.toggle('hasfab', fab);
  if (tab === 'home') drawHome(); if (tab === 'ana') drawAna(); paintThumbs();
}
function refresh() { const a = document.activeElement; if (a && /INPUT|TEXTAREA|SELECT/.test(a.tagName)) return; if ($('#mask').classList.contains('show')) return; render(); }
const badge = s => { const x = STATUS[s] || { l: s, c: '#8e8e93' }; return `<span class="badge"><i style="background:${x.c}"></i>${x.l}</span>`; };
function daysTag(it) { if (it.st !== 'listed' || !it.listDate) return ''; const d = listedDays(it), a = st().alert; return `<span class="days ${d >= a.d2 ? 'd' : d >= a.d1 ? 'w' : ''}">${d}日</span>`; }
function itemRow(it, opt = {}) {
  const price = it.price || it.listPrice || it.est || 0;
  const pr = it.st === 'paid' || it.st === 'sold' || it.st === 'shipped' ? profitOf(it) : null;
  return `<div class="li" data-act="${selMode ? 'toggleSel' : 'openItem'}" data-id="${it.id}">${selMode ? `<span class="sel ${sel.has(it.id) ? 'on' : ''}">${sel.has(it.id) ? '✓' : ''}</span>` : ''}
    <div class="thumb" data-thumb="${it.id}">📦</div>
    <div class="grow"><span class="nm" style="font-weight:700">${esc(it.name)}</span><div class="t">${esc([it.brand, it.cat].filter(Boolean).join('・'))}${opt.extra ? '・' + opt.extra : ''}</div><div style="margin-top:4px;display:flex;gap:5px;align-items:center">${badge(it.st)}${daysTag(it)}</div></div>
    <div style="text-align:right"><b class="n">${price ? yen(price) : '—'}</b>${pr != null ? `<div class="t n ${pr >= 0 ? 'pos' : 'neg'}">利益 ${yen(pr)}</div>` : `<div class="t n">原価 ${yen(costOf(it))}</div>`}</div></div>`;
}

/* ----- ホーム ----- */
function todos() {
  const t = today(), L = [];
  for (const it of allItems()) {
    if (it.st === 'bought' && it.listPlan && it.listPlan.slice(0, 10) <= t) L.push({ k: 0, ic: '📸', c: '#bf5af2', it, txt: `出品する：${it.name}`, sub: it.listPlan.slice(0, 10) < t ? `予定 ${dtLabel(it.listPlan)}（過ぎています）` : `今日 ${it.listPlan.slice(11, 16)}` });
    if (it.st === 'sold') L.push({ k: 1, ic: '📦', c: '#ff9f0a', it, txt: `発送する：${it.name}`, sub: it.shipPlan ? `${dtLabel(it.shipPlan)}${it.tano ? '・たのメル便' : ''}${it.shipPlan.slice(0, 10) < t ? '（過ぎています）' : ''}` : '発送日時が未定' });
    const mk = markdown(it); if (mk) L.push({ k: mk.lv === 2 ? 2 : 3, ic: mk.lv === 2 ? '🔁' : '🏷', c: mk.lv === 2 ? '#ff453a' : '#64d2ff', it, txt: `${mk.lv === 2 ? '売り方を見直す' : '値下げ候補'}：${it.name}`, sub: `出品${mk.days}日・${mk.sug ? yen(it.listPrice) + '→' + yen(mk.sug) : '赤字ライン ' + yen(mk.be) + '（これ以上は下げられません）'}` });
  }
  return L.sort((a, b) => a.k - b.k);
}
function vHome() {
  const k = today().slice(0, 7), A = monthAgg(k), g = +st().goal, pct = g ? Math.min(100, Math.max(0, A.profit / g * 100)) : 0, pj = projection(k, A.profit), sv = stockValue(), T = todos();
  const banner = !isStandalone() && !LS.get('sd.hideInstall', false) ? `<div class="banner"><b>ホーム画面に追加してください</b><br>${isIOS() ? 'Safariの共有ボタン（□↑）→「ホーム画面に追加」。' : 'Chromeのメニュー（⋮）→「ホーム画面に追加」。'} <a href="#" data-act="hideInstall">閉じる</a></div>` : '';
  const syncBanner = !Sync.on() ? `<div class="banner">スプレッドシート連携が未設定です。<a href="#" data-act="goSet">設定</a>でGASのURLと合言葉を入れると、スマホ2台で同じデータが使え、カレンダー登録と毎朝の報告が動きます。</div>` : '';
  return `${banner}${syncBanner}
  <div class="card hero"><div class="lbl">${+k.slice(5)}月の利益</div><div class="big n">${yen(A.profit)}</div>
    ${g ? `<div class="bar"><div style="width:${pct}%"></div></div><div class="goalrow"><span>目標 ${yen(g)}（${Math.round(A.profit / g * 100)}%）</span><span>${A.profit >= g ? '<b>達成！</b>' : 'あと <b class="n">' + yen(g - A.profit) + '</b>'}</span></div>` : ''}
    <div class="grid3"><div class="st"><span>月末の着地予想</span><b class="n ${pj != null && g && pj >= g ? 'pos' : ''}">${pj != null ? yen(pj) : '—'}</b></div><div class="st"><span>売上</span><b class="n">${yen(A.sales)}</b></div><div class="st"><span>販売</span><b class="n">${A.n}件</b></div></div>
    <div class="chartbox" style="height:190px;margin-top:12px"><canvas id="chHome"></canvas></div>
    <p class="sub" style="margin:6px 0 0">緑＝利益の累計、灰色の点線＝目標ペース、緑の点線＝このペースでの着地</p></div>
  <div class="card"><h3>今日やること <span class="n" style="letter-spacing:0">${T.length}件</span></h3>
    ${T.length ? T.slice(0, 12).map(x => `<div class="todo" data-act="openItem" data-id="${x.it.id}"><div class="ic" style="background:${x.c}22">${x.ic}</div><div class="grow"><b>${esc(x.txt)}</b><div class="t">${esc(x.sub)}</div></div><span class="muted">›</span></div>`).join('') + (T.length > 12 ? `<div class="t" style="padding-top:8px">ほか${T.length - 12}件は在庫タブで</div>` : '') : '<div class="empty">今日の作業はありません</div>'}</div>
  <div class="card"><h3>在庫 <button class="btn g sm" data-act="goStock">一覧へ</button></h3>
    <div class="grid2" style="margin-top:0"><div class="kpi"><span>在庫の数</span><b class="n">${sv.n}点</b><small>${STOCK.map(s => STATUS[s].l + ' ' + allItems().filter(i => i.st === s).length).join('・')}</small></div><div class="kpi"><span>在庫金額（原価）</span><b class="n">${yen(sv.v)}</b><small>売れるとここが利益に変わります</small></div></div></div>`;
}
function chartDefaults() { Chart.defaults.color = '#8e8e93'; Chart.defaults.borderColor = '#1d1d20'; Chart.defaults.font.family = 'Inter,"Noto Sans JP"'; Chart.defaults.font.weight = 600; }
const yTick = () => ({ ticks: { callback: v => Math.abs(v) >= 10000 ? v / 10000 + '万' : v } });
function dailyCum(k) {
  const [y, m] = k.split('-').map(Number), dim = new Date(y, m, 0).getDate(), d = Array(dim).fill(0);
  for (const it of allItems()) { if (it.st === 'paid' && (it.doneDate || '').startsWith(k)) d[+it.doneDate.slice(8) - 1] += profitOf(it); if (it.st === 'waste' && (it.wasteDate || '').startsWith(k)) d[+it.wasteDate.slice(8) - 1] -= costOf(it); }
  for (const e of allExps()) if ((e.date || '').startsWith(k)) d[+e.date.slice(8) - 1] -= +e.amt || 0;
  let c = 0; return d.map(v => (c += v));
}
function drawHome() {
  if (!window.Chart || !$('#chHome')) return; chartDefaults();
  const k = today().slice(0, 7), [y, m] = k.split('-').map(Number), dim = new Date(y, m, 0).getDate(), td = new Date().getDate(), g = +st().goal;
  const cum = dailyCum(k), L = Array.from({ length: dim }, (_, i) => i + 1);
  const act = cum.map((v, i) => i < td ? v : null), pace = L.map(d => Math.round(g * d / dim)), pj = projection(k, cum[td - 1]);
  const proj = L.map(d => d === td ? cum[td - 1] : d === dim ? pj : null);
  charts.push(new Chart($('#chHome'), { type: 'line', data: { labels: L, datasets: [
    { data: act, borderColor: '#c8ff00', backgroundColor: 'rgba(200,255,0,.12)', fill: true, tension: .25, pointRadius: 0, borderWidth: 3 },
    { data: pace, borderColor: '#5a5a60', borderDash: [4, 4], pointRadius: 0, borderWidth: 1.5 },
    { data: proj, borderColor: 'rgba(200,255,0,.6)', borderDash: [6, 5], pointRadius: 3, spanGaps: true, borderWidth: 2 }] },
    options: { maintainAspectRatio: false, plugins: { legend: { display: false }, tooltip: { callbacks: { label: c => yen(c.raw) } } }, scales: { x: { grid: { display: false }, ticks: { maxTicksLimit: 8 } }, y: yTick() } } }));
}

/* ----- 在庫一覧 ----- */
function filtered() {
  let L = allItems();
  if (fStatus === 'stock') L = L.filter(i => STOCK.includes(i.st)); else if (fStatus === 'other') L = L.filter(i => ['own', 'waste'].includes(i.st)); else if (fStatus !== 'all') L = L.filter(i => i.st === fStatus);
  if (fCat) L = L.filter(i => i.cat === fCat);
  if (fQ) { const q = fQ.toLowerCase(); L = L.filter(i => [i.name, i.brand, i.cat, i.src, i.memo].join(' ').toLowerCase().includes(q)); }
  const s = { new: (a, b) => (b.t || 0) - (a.t || 0), days: (a, b) => listedDays(b) - listedDays(a) || (b.t || 0) - (a.t || 0), profit: (a, b) => (profitOf(b) - profitOf(a)), cost: (a, b) => costOf(b) - costOf(a) }[fSort];
  return L.sort(s);
}
function vStock() {
  const L = filtered(); const cats = [...new Set(allItems().map(i => i.cat).filter(Boolean))];
  const stChips = [['stock', '在庫'], ['bought', '仕入れ済'], ['listed', '出品中'], ['sold', '売約'], ['shipped', '発送済'], ['paid', '入金済'], ['other', '自分用・廃棄'], ['all', 'すべて']];
  return `<input id="q" placeholder="🔍 商品名・ブランド・メモで検索" value="${esc(fQ)}" style="margin-top:4px">
  <div class="chips" style="margin-top:10px">${stChips.map(([k, l]) => `<span class="chip ${fStatus === k ? 'on' : ''}" data-act="fStatus" data-v="${k}">${l} <span class="n" style="opacity:.6">${k === 'stock' ? allItems().filter(i => STOCK.includes(i.st)).length : k === 'all' ? allItems().length : k === 'other' ? allItems().filter(i => ['own', 'waste'].includes(i.st)).length : allItems().filter(i => i.st === k).length}</span></span>`).join('')}</div>
  <div class="row" style="margin-top:10px"><select id="fCat"><option value="">カテゴリ：すべて</option>${cats.map(c => `<option ${c === fCat ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select>
  <select id="fSort">${[['new', '新しい順'], ['days', '売れ残り日数順'], ['profit', '利益順'], ['cost', '原価順']].map(([k, l]) => `<option value="${k}" ${k === fSort ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
  <div class="card"><h3>${L.length}点 <span class="btns" style="flex:none"><button class="btn g sm" data-act="lotSheet">まとめ仕入れ</button><button class="btn g sm" data-act="selMode">${selMode ? '選択をやめる' : 'まとめて操作'}</button></span></h3>
  ${L.length ? L.map(it => itemRow(it)).join('') : '<div class="empty">該当する商品はありません</div>'}</div>
  ${selMode ? `<div class="bulkbar"><b class="n" style="width:100%;font-size:13px">${sel.size}点を選択中 <a href="#" data-act="selAll" style="color:var(--acc);margin-left:8px">表示中をすべて選択</a></b>
    <button class="btn sm" data-act="bulkShip">発送済に</button><button class="btn sm" data-act="bulkPaid">入金済に</button><button class="btn amber sm" data-act="bulkCut">値下げ</button><button class="btn red sm" data-act="bulkDel">削除</button></div>` : ''}`;
}

/* ----- 分析 ----- */
function periodFilter(p) { const k = today().slice(0, 7), y = k.slice(0, 4); return d => p === 'm' ? (d || '').startsWith(k) : p === 'y' ? (d || '').startsWith(y) : !!d; }
function groupProfit(key, p) {
  const f = periodFilter(p), o = {};
  for (const it of allItems()) { if (it.st !== 'paid' || !f(it.doneDate)) continue; const g = key === 'ch' ? chOf(it.ch).name : (it[key] || '未設定'); const x = o[g] || (o[g] = { p: 0, s: 0, n: 0 }); x.p += profitOf(it); x.s += +it.price || 0; x.n++; }
  return Object.entries(o).sort((a, b) => b[1].p - a[1].p);
}
function hbars(rows, max = 8) {
  if (!rows.length) return '<div class="empty">取引完了した商品がまだありません</div>';
  const mx = Math.max(1, ...rows.map(r => Math.abs(r[1].p)));
  return rows.slice(0, max).map(([k, v]) => `<div class="hbar"><span class="nm">${esc(k)}</span><span class="tr"><div style="width:${Math.max(2, Math.abs(v.p) / mx * 100)}%;${v.p < 0 ? 'background:var(--red)' : ''}"></div></span><span class="v n">${yen(v.p)}<div class="t">${v.n}件・${v.s ? Math.round(v.p / v.s * 100) : 0}%</div></span></div>`).join('');
}
function vAna() {
  const segs = `<div class="seg" style="margin-top:4px">${[['trend', '推移'], ['mix', '内訳'], ['turn', '回転']].map(([k, l]) => `<button class="${anaSeg === k ? 'on' : ''}" data-act="anaSeg" data-v="${k}">${l}</button>`).join('')}</div>`;
  if (anaSeg === 'trend') {
    const ms = last12(); const A = ms.map(monthAgg); const y = today().slice(0, 4); const ya = ms.filter(k => k.startsWith(y)).map(monthAgg);
    const yp = ya.reduce((a, b) => a + b.profit, 0), ys = ya.reduce((a, b) => a + b.sales, 0), hit = A.filter(a => a.profit >= st().goal).length;
    return segs + `<div class="card"><h3>月別の利益と売上（直近12か月）</h3><div class="chartbox" style="height:240px"><canvas id="ch1"></canvas></div><p class="sub" style="margin:8px 0 0">緑の棒＝利益（目標達成月は明るい緑）、灰色の線＝売上、点線＝目標</p></div>
      <div class="card"><div class="grid3" style="margin-top:0"><div class="kpi"><span>${y}年の利益</span><b class="n">${yenK(yp)}</b></div><div class="kpi"><span>${y}年の売上</span><b class="n">${yenK(ys)}</b></div><div class="kpi"><span>目標達成</span><b class="n">${hit}か月</b><small>直近12か月</small></div></div></div>
      <div class="card"><h3>利益率の推移</h3><div class="chartbox" style="height:180px"><canvas id="ch2"></canvas></div></div>`;
  }
  if (anaSeg === 'mix') {
    const pseg = `<div class="seg">${[['m', '今月'], ['y', '今年'], ['all', '全期間']].map(([k, l]) => `<button class="${anaPeriod === k ? 'on' : ''}" data-act="anaPeriod" data-v="${k}">${l}</button>`).join('')}</div>`;
    return segs + pseg + [['cat', 'カテゴリ別の利益'], ['brand', 'ブランド別の利益'], ['src', '仕入れ先別の利益'], ['ch', '販売先別の利益']].map(([k, l]) => `<div class="card"><h3>${l}</h3>${hbars(groupProfit(k, anaPeriod))}</div>`).join('');
  }
  const sold = allItems().filter(i => ['sold', 'shipped', 'paid'].includes(i.st) && i.listDate && i.soldDate);
  const dts = sold.map(i => Math.max(0, daysBetween(i.listDate, i.soldDate))); const avg = dts.length ? dts.reduce((a, b) => a + b, 0) / dts.length : 0;
  const turns = allItems().filter(i => i.st === 'paid' && i.buyDate && i.doneDate).map(i => daysBetween(i.buyDate, i.doneDate)); const tavg = turns.length ? turns.reduce((a, b) => a + b, 0) / turns.length : 0;
  return segs + `<div class="card"><div class="grid2" style="margin-top:0"><div class="kpi"><span>売れるまで（平均）</span><b class="n">${dts.length ? avg.toFixed(1) + '日' : '—'}</b><small>出品→売約・${dts.length}件</small></div><div class="kpi"><span>回転日数（平均）</span><b class="n">${turns.length ? tavg.toFixed(1) + '日' : '—'}</b><small>仕入れ→取引完了</small></div></div></div>
    <div class="card"><h3>売れるまでの日数</h3><div class="chartbox" style="height:200px"><canvas id="ch1"></canvas></div></div>
    <div class="card"><h3>出品中の在庫（出品からの日数）</h3><div class="chartbox" style="height:200px"><canvas id="ch2"></canvas></div><p class="sub" style="margin:8px 0 0">${st().alert.d1}日で値下げ候補、${st().alert.d2}日で売り方の見直し</p></div>`;
}
function last12() { const o = [], d = new Date(); d.setDate(1); for (let i = 11; i >= 0; i--) { const x = new Date(d.getFullYear(), d.getMonth() - i, 1); o.push(ymd(x).slice(0, 7)); } return o; }
const BUCKETS = [[0, 3, '0-3日'], [4, 7, '4-7日'], [8, 14, '8-14日'], [15, 30, '15-30日'], [31, 1e9, '31日〜']];
function drawAna() {
  if (!window.Chart) return; chartDefaults();
  const opt = (fmt, cnt) => ({ maintainAspectRatio: false, plugins: { legend: { display: false }, tooltip: { callbacks: { label: c => fmt(c.raw) } } }, scales: { x: { grid: { display: false } }, y: cnt ? { beginAtZero: true, ticks: { precision: 0 } } : yTick() } });
  if (anaSeg === 'trend' && $('#ch1')) {
    const ms = last12(), A = ms.map(monthAgg), g = +st().goal, L = ms.map(k => +k.slice(5) + '月');
    charts.push(new Chart($('#ch1'), { data: { labels: L, datasets: [
      { type: 'bar', data: A.map(a => a.profit), backgroundColor: A.map(a => a.profit >= g ? '#c8ff00' : a.profit < 0 ? '#ff453a' : 'rgba(200,255,0,.45)'), borderRadius: 5, order: 2 },
      { type: 'line', data: A.map(a => a.sales), borderColor: '#8e8e93', pointRadius: 2, tension: .3, order: 1 },
      { type: 'line', data: L.map(() => g), borderColor: '#5a5a60', borderDash: [4, 4], pointRadius: 0, order: 0 }] }, options: opt(yen) }));
    charts.push(new Chart($('#ch2'), { type: 'line', data: { labels: L, datasets: [{ data: A.map(a => a.sales ? Math.round(a.gross / a.sales * 100) : null), borderColor: '#c8ff00', backgroundColor: 'rgba(200,255,0,.08)', fill: true, tension: .3, spanGaps: true }] }, options: { ...opt(v => v + '%'), scales: { x: { grid: { display: false } }, y: { ticks: { callback: v => v + '%' } } } } }));
  }
  if (anaSeg === 'turn' && $('#ch1')) {
    const sold = allItems().filter(i => ['sold', 'shipped', 'paid'].includes(i.st) && i.listDate && i.soldDate).map(i => Math.max(0, daysBetween(i.listDate, i.soldDate)));
    const h1 = BUCKETS.map(([a, b]) => sold.filter(d => d >= a && d <= b).length);
    charts.push(new Chart($('#ch1'), { type: 'bar', data: { labels: BUCKETS.map(b => b[2]), datasets: [{ data: h1, backgroundColor: '#c8ff00', borderRadius: 6 }] }, options: opt(v => v + '件', true) }));
    const a = st().alert, lst = allItems().filter(i => i.st === 'listed').map(i => listedDays(i));
    const B2 = [[0, a.d1 - 1, `0-${a.d1 - 1}日`], [a.d1, a.d2 - 1, `${a.d1}-${a.d2 - 1}日`], [a.d2, 1e9, `${a.d2}日〜`]];
    charts.push(new Chart($('#ch2'), { type: 'bar', data: { labels: B2.map(b => b[2]), datasets: [{ data: B2.map(([x, y]) => lst.filter(d => d >= x && d <= y).length), backgroundColor: ['#3a3a3f', '#ff9f0a', '#ff453a'], borderRadius: 6 }] }, options: opt(v => v + '点', true) }));
  }
}

/* ----- 経費 ----- */
function vExp() {
  const [y, mo] = mon.split('-').map(Number); const ex = allExps().filter(e => (e.date || '').startsWith(mon)).sort((a, b) => a.date < b.date ? 1 : -1); const tot = ex.reduce((a, b) => a + (+b.amt || 0), 0);
  const byCat = {}; ex.forEach(e => byCat[e.cat] = (byCat[e.cat] || 0) + (+e.amt || 0));
  const A = monthAgg(mon);
  return `<div class="datenav"><button class="ib" data-act="mPrev">‹</button><div class="d">${y}年${mo}月<small class="n">共通経費 ${yen(tot)}</small></div><button class="ib" data-act="mNext">›</button></div>
  <div class="card"><h3>共通経費 <span class="n" style="letter-spacing:0">${yen(tot)}</span></h3><button class="btn full" data-act="addExp">＋ 経費を追加</button>
    <p class="sub">商品ごとの送料・梱包材・仕入れの交通費は商品に入れます。ここは商品に紐づかないもの（梱包材のまとめ買い、仕入れ回りの交通費など）。</p>
    ${Object.keys(byCat).length ? Object.entries(byCat).sort((a, b) => b[1] - a[1]).map(([k, v]) => `<div class="li" style="cursor:default"><div class="grow">${esc(k)}</div><b class="n">${yen(v)}</b></div>`).join('') : ''}</div>
  <div class="card"><h3>明細</h3>${ex.map(e => `<div class="li" style="cursor:default"><span class="n t" style="width:42px">${md(e.date)}</span><div class="grow">${esc(e.cat)}<div class="t">${esc(e.memo || '')}</div></div><b class="n">${yen(e.amt)}</b><button class="x" data-act="delExp" data-id="${e.id}">×</button></div>`).join('') || '<div class="empty">この月の共通経費はありません</div>'}</div>
  <div class="card"><h3>この月の経費の内訳（商品分を含む）</h3>
    <div class="grid2" style="margin-top:0"><div class="kpi"><span>手数料</span><b class="n">${yen(A.fee)}</b></div><div class="kpi"><span>送料</span><b class="n">${yen(A.ship)}</b></div><div class="kpi"><span>梱包材（商品分）</span><b class="n">${yen(A.pack)}</b></div><div class="kpi"><span>廃棄の損失</span><b class="n">${yen(A.waste)}</b></div></div>
    <p class="sub" style="margin:8px 0 0">取引完了した商品の分だけを数えています（売上は取引完了日で計上）</p></div>`;
}

/* ----- 設定 ----- */
function swHTML(path, on) { return `<label class="sw"><input type="checkbox" data-sw="${path}" ${on ? 'checked' : ''}><span></span></label>`; }
function vSet() {
  const s = st(), a = s.alert;
  return `<div class="card"><h3>目標</h3><label class="f" style="margin-top:0">月の利益目標（円）</label><input class="n" inputmode="numeric" data-set="goal" value="${esc(s.goal)}"></div>
  <div class="card"><h3>販売先と手数料率</h3>
    ${s.channels.map((c, i) => `<div class="row" style="margin-top:6px;align-items:center"><input data-chan="${i}" data-k="name" value="${esc(c.name)}"><input class="n" style="max-width:90px" inputmode="decimal" data-chan="${i}" data-k="rate" value="${esc(c.rate)}"><span class="sub" style="flex:none">%</span></div>`).join('')}
    <button class="btn g sm" style="margin-top:10px" data-act="addChan">＋ 販売先を追加</button>
    <p class="sub" style="margin:10px 0 0">手数料は「売値×率」を1円未満切り捨て。メルカリ・ヤフオクは10%。ラクマは販売実績で率が変わるので、今の率に合わせて直してください。</p></div>
  <div class="card"><h3>梱包・発送たのメル便の料金</h3>
    <div class="grid3" style="margin-top:0">${s.tano.map((t, i) => `<div><label class="f" style="margin-top:0">${t.s}サイズ</label><input class="n" inputmode="numeric" data-tano="${i}" value="${esc(t.f)}"></div>`).join('')}</div>
    <p class="sub" style="margin:10px 0 0">メルカリ公式ガイドの全国一律料金（2026年11月時点）。料金が変わったらここを直してください。</p></div>
  <div class="card"><h3>売れ残りのアラートと値下げ</h3>
    <div class="row"><div><label class="f" style="margin-top:0">値下げ候補（日）</label><input class="n" inputmode="numeric" data-set="alert.d1" value="${a.d1}"></div><div><label class="f" style="margin-top:0">値下げ幅（%）</label><input class="n" inputmode="numeric" data-set="alert.p1" value="${a.p1}"></div></div>
    <div class="row"><div><label class="f">売り方の見直し（日）</label><input class="n" inputmode="numeric" data-set="alert.d2" value="${a.d2}"></div><div><label class="f">値下げ幅（%）</label><input class="n" inputmode="numeric" data-set="alert.p2" value="${a.p2}"></div></div>
    <p class="sub" style="margin:10px 0 0">日数は出品日から数えます。提案額は100円単位で、赤字ラインより下は提案しません。</p></div>
  <div class="card"><h3>候補リスト</h3>
    <label class="f" style="margin-top:0">カテゴリ（読点「、」区切り）</label><input data-list="cats" value="${esc(s.cats.join('、'))}">
    <label class="f">仕入れ先</label><input data-list="srcs" value="${esc(s.srcs.join('、'))}">
    <label class="f">ブランド</label><input data-list="brands" value="${esc(s.brands.join('、'))}" placeholder="記録すると自動で増えます">
    <label class="f">共通経費の区分</label><input data-list="expCats" value="${esc(s.expCats.join('、'))}"></div>
  <div class="card"><h3>Googleカレンダー</h3>
    <div class="setrow"><div class="grow"><b>出品・発送の予定を自動で入れる</b><span class="sub">＊出品＝ラベンダー30分／＊発送＝グレープ（たのメル便3時間・ほか30分）。同じ日時はまとめて1つに</span></div>${swHTML('cal', s.cal)}</div>
    <p class="sub" style="margin:6px 0 0">登録はGAS（スプレッドシート連携）が行います。</p></div>
  <div class="card"><h3>Discord（せどり用チャンネル）</h3>
    <label class="f" style="margin-top:0">Webhook URL</label><input data-set="discord.url" value="${esc(s.discord.url)}" placeholder="https://discord.com/api/webhooks/...">
    <p class="sub">アプリから：売れた・入金・目標の50%/100%。GASから：毎朝7:30の報告、${a.d1}日・${a.d2}日のアラート。</p>
    <button class="btn g sm" data-act="discordTest">テスト送信</button></div>
  <div class="card"><h3>Googleスプレッドシート連携</h3>
    <label class="f" style="margin-top:0">GASのウェブアプリURL（配達トラッカーと同じ）</label><input data-set="dev.gas.url" value="${esc(D.gas.url)}" placeholder="https://script.google.com/macros/s/.../exec">
    <label class="f">合言葉（GASのTOKENと同じ）</label><input data-set="dev.gas.token" value="${esc(D.gas.token)}">
    <div class="btns" style="margin-top:12px"><button class="btn sm" data-act="syncNow">今すぐ同期</button></div>
    <p class="sub" style="margin:10px 0 0">写真は端末だけに保存され、同期されません。</p></div>
  <div class="card"><h3>データ</h3><div class="btns"><button class="btn g sm" data-act="csvOut">CSV書き出し</button><button class="btn g sm" data-act="csvIn">CSV読み込み</button></div>
    <p class="sub" style="margin:10px 0 0">バージョン 1.0.0</p></div>`;
}
function setPath(path, v) {
  const dev = path.startsWith('dev.'); const ks = (dev ? path.slice(4) : path).split('.'); let o = dev ? D : S.settings; while (ks.length > 1) o = o[ks.shift()]; o[ks[0]] = v;
  if (dev) { if (path.startsWith('dev.gas')) D.synced = false; saveDevice(); Sync.schedule(2500); } else saveSettings();
}

/* ---------- 下から出る画面 ---------- */
function sheet(html) { $('#sheet').innerHTML = '<div class="grab"></div>' + html; $('#mask').classList.add('show'); $('#sheet').scrollTop = 0; }
function closeSheet() { $('#mask').classList.remove('show'); }
$('#mask').addEventListener('click', e => { if (e.target.id === 'mask' || e.target.closest('[data-close]')) { closeSheet(); render(); } });
const chipsHTML = (id, list, on) => `<div class="chips" id="${id}">${list.map(v => `<span class="chip ${v === on ? 'on' : ''}" data-v="${esc(v)}">${esc(v)}</span>`).join('')}</div>`;
function chipPick(id, cb, toggle) { const el = $('#' + id); if (!el) return; el.onclick = e => { const c = e.target.closest('.chip'); if (!c) return; const was = c.classList.contains('on'); el.querySelectorAll('.chip').forEach(x => x.classList.remove('on')); if (!(toggle && was)) c.classList.add('on'); cb && cb(toggle && was ? '' : c.dataset.v); }; }
const chipVal = id => { const c = $('#' + id + ' .chip.on'); return c ? c.dataset.v : ''; };
const tomorrowAt = t => addDays(today(), 1) + 'T' + (t || '10:00');
function rememberList(key, v) { v = String(v || '').trim(); if (!v) return; const l = st()[key]; if (!l.includes(v)) l.push(v); }

/* 仕入れの記録（必須：商品名・仕入れ値・カテゴリ・ブランド） */
function buySheet(base) {
  const id = uid(); const b = base || {}; const s = st();
  const qs = [...new Set((s.recent || []).filter(Boolean))].slice(0, 4); const quick = qs.length ? qs : [500, 1000, 3000, 5000];
  sheet(`<h2>${base ? '複製して新規' : '仕入れを記録'}</h2><p class="sub" style="margin:0">★は必須。ほかは後から追加できます</p>
    <div class="photo" id="bPh" style="margin-top:12px">📷 写真を撮る（任意）</div><input type="file" accept="image/*" capture="environment" id="bFile" hidden>
    <div class="btns" style="margin-top:8px"><button class="btn g sm" id="bShare">写真で検索（共有）</button><button class="btn g sm" id="bMer">メルカリで売り切れを検索</button></div>
    <label class="f">★商品名</label><input id="bName" value="${esc(b.name || '')}" placeholder="例：LOUIS VUITTON 長財布 モノグラム">
    <label class="f">★仕入れ値</label><input class="amt n" id="bBuy" inputmode="numeric" placeholder="¥0" value="${b.buy || ''}">
    <div class="quick" id="bQ">${quick.map(v => `<button data-q="${v}">${yen(v)}</button>`).join('')}<button data-add="500">+500</button><button data-add="1000">+1000</button></div>
    <label class="f">★カテゴリ</label>${chipsHTML('bCat', s.cats, b.cat || '')}
    <label class="f">★ブランド</label><input id="bBrand" list="brandList" value="${esc(b.brand || '')}" placeholder="なしなら「ノーブランド」"><datalist id="brandList">${s.brands.map(x => `<option value="${esc(x)}">`).join('')}</datalist>
    <label class="f">出品の予定（カレンダーに「＊出品」が入ります）</label><input type="datetime-local" id="bPlan" value="${tomorrowAt(s.last.listTime)}">
    <details><summary>＋ 詳しく（仕入れ先・状態・予想売値など）</summary>
      <div class="row"><div><label class="f">仕入れ日</label><input type="date" id="bDate" value="${today()}"></div><div><label class="f">仕入れの交通費</label><input class="n" id="bTravel" inputmode="numeric" placeholder="0" value="${b.travel || ''}"></div></div>
      <label class="f">仕入れ先</label>${chipsHTML('bSrc', s.srcs, b.src || s.last.src)}
      <label class="f">状態</label>${chipsHTML('bCond', CONDS, b.cond || '')}
      <label class="f">予想売値（利益をその場で計算）</label><input class="n" id="bEst" inputmode="numeric" placeholder="0" value="${b.est || ''}">
      <label class="f"><input type="checkbox" id="bTano" style="width:auto" ${b.tano ? 'checked' : ''}> 梱包・発送たのメル便を使う予定</label>
      <div id="bSizeBox" style="${b.tano ? '' : 'display:none'}">${chipsHTML('bSize', s.tano.map(t => String(t.s)), b.size ? String(b.size) : '')}</div>
      <div class="calc" id="bCalc"></div>
      <label class="f">メモ</label><textarea id="bMemo" placeholder="付属品・型番など">${esc(b.memo || '')}</textarea>
    </details>
    <div class="btns" style="margin-top:16px"><button class="btn" style="flex:2" id="bSave">記録する</button><button class="btn g" style="flex:1" data-close>やめる</button></div>`);
  let photo = null;
  $('#bPh').onclick = () => $('#bFile').click();
  $('#bFile').onchange = async e => { const f = e.target.files[0]; if (!f) return; try { photo = await compressImage(f); await PH.put(id, photo); const u = URL.createObjectURL(photo); $('#bPh').style.backgroundImage = `url(${u})`; $('#bPh').textContent = ''; $('#bPh').classList.add('has'); } catch (err) { toast('写真を読み込めませんでした'); } };
  $('#bShare').onclick = () => sharePhoto(id, $('#bName').value);
  $('#bMer').onclick = () => window.open(mercariUrl([$('#bBrand').value, $('#bName').value].filter(Boolean).join(' ')), '_blank');
  $('#bQ').onclick = e => { const x = e.target.closest('button'); if (!x) return; const f = $('#bBuy'); f.value = x.dataset.add ? num(f.value) + +x.dataset.add : x.dataset.q; calc(); };
  chipPick('bCat'); chipPick('bSrc', null, true); chipPick('bCond', null, true); chipPick('bSize', calc);
  $('#bTano').onchange = () => { $('#bSizeBox').style.display = $('#bTano').checked ? '' : 'none'; calc(); };
  ['bBuy', 'bEst', 'bTravel'].forEach(k => $('#' + k).addEventListener('input', calc));
  function draft() { return { buy: num($('#bBuy').value), travel: num($('#bTravel').value), ship: $('#bTano').checked ? tanoFee(chipVal('bSize')) : 0, pack: 0, ch: s.last.ch }; }
  function calc() {
    const d = draft(), est = num($('#bEst').value), r = rateOf(d), p = estProfit(est, d, r);
    $('#bCalc').innerHTML = est ? `<span>手数料（${chOf(d.ch).name} ${r}%）</span><b class="n">${yen(feeFor(est, r))}</b><span>送料</span><b class="n">${yen(d.ship)}</b><span>見込み利益</span><b class="n ${p >= 0 ? 'pos' : 'neg'}">${yen(p)}</b><span>利益率</span><b class="n">${Math.round(p / est * 100)}%</b><span>赤字ライン</span><b class="n">${yen(breakEven(d, r))}</b>` : '<span style="grid-column:1/-1">予想売値を入れると利益が出ます</span>';
  }
  calc();
  setTimeout(() => !base && $('#bName')?.focus(), 250);
  $('#bSave').onclick = () => {
    const name = $('#bName').value.trim(), buy = num($('#bBuy').value), cat = chipVal('bCat'), brand = $('#bBrand').value.trim();
    if (!name || !$('#bBuy').value.trim() || !cat || !brand) return toast('★の4つ（商品名・仕入れ値・カテゴリ・ブランド）を入れてください');
    const plan = $('#bPlan').value; const tano = $('#bTano').checked; const size = tano ? +chipVal('bSize') || '' : '';
    const it = { id, name, buy, cat, brand, buyDate: $('#bDate').value || today(), travel: num($('#bTravel').value), src: chipVal('bSrc'), cond: chipVal('bCond'), est: num($('#bEst').value) || '', memo: $('#bMemo').value.trim(), st: 'bought', listPlan: plan || '', tano, size, ship: tano ? tanoFee(size) : '', photo: !!photo, prices: [] };
    addItem(it);
    rememberList('brands', brand); if (it.src) s.last.src = it.src; if (plan) s.last.listTime = plan.slice(11, 16);
    if (buy) s.recent = [buy, ...(s.recent || []).filter(v => v !== buy)].slice(0, 4);
    saveSettings(); closeSheet(); toast(`${name} を記録${plan ? '（出品予定をカレンダーへ）' : ''}`); render();
  };
}

/* 商品の詳細 */
function itemSheet(id) {
  const loc = itemLoc(id); if (!loc) return; const it = loc.it; const sold = ['sold', 'shipped', 'paid'].includes(it.st); const mk = markdown(it);
  const price = sold ? it.price : (it.listPrice || it.est); const p = sold ? profitOf(it) : estProfit(price, it);
  const acts = {
    bought: `<button class="btn" style="flex:2" data-a="list">出品した</button>`,
    listed: `<button class="btn" style="flex:2" data-a="sell">売れた</button><button class="btn amber" data-a="cut">値下げ</button>`,
    sold: `<button class="btn" style="flex:2" data-a="ship">発送した</button><button class="btn g" data-a="cancel">キャンセル</button>`,
    shipped: `<button class="btn" style="flex:2" data-a="paid">取引完了・入金</button><button class="btn g" data-a="ret">返品</button>`,
    paid: `<button class="btn g" data-a="ret">返品</button>`,
    own: `<button class="btn g" data-a="back">在庫に戻す</button>`, waste: `<button class="btn g" data-a="back">在庫に戻す</button>`
  }[it.st];
  const rows = [['仕入れ', `${md(it.buyDate)}・${esc(it.src || '仕入れ先未設定')}・${yen(it.buy)}${it.travel ? '（交通費 ' + yen(it.travel) + '）' : ''}${it.lot ? '・まとめ仕入れ' : ''}`],
    it.cond && ['状態', esc(it.cond)], it.listPlan && it.st === 'bought' && ['出品予定', dtLabel(it.listPlan)],
    it.listDate && ['出品', `${md(it.listDate)}・${esc(chOf(it.ch).name)}・${yen(it.listPrice)}${it.st === 'listed' ? `（${listedDays(it)}日目）` : ''}`],
    it.tano && ['発送方法', `たのメル便 ${it.size || '?'}サイズ`],
    it.soldDate && ['売約', `${md(it.soldDate)}・${yen(it.price)}`], it.shipPlan && ['発送予定', dtLabel(it.shipPlan)], it.shipDate && ['発送', md(it.shipDate)], it.doneDate && ['取引完了', md(it.doneDate)], it.wasteDate && ['廃棄', md(it.wasteDate)],
    (it.prices || []).length && ['値下げ履歴', it.prices.map(x => `${md(x.d)} ${yen(x.from)}→${yen(x.to)}`).join('<br>')], it.memo && ['メモ', esc(it.memo)]].filter(Boolean);
  sheet(`<div style="display:flex;gap:12px;align-items:center;margin-top:6px"><div class="thumb" data-thumb="${it.id}" style="width:64px;height:64px">📦</div><div class="grow"><h2 style="margin:0;font-size:18px">${esc(it.name)}</h2><div class="t">${esc([it.brand, it.cat].filter(Boolean).join('・'))}</div><div style="margin-top:5px;display:flex;gap:6px">${badge(it.st)}${daysTag(it)}</div></div></div>
    <div class="calc"><span>${sold ? '売値' : it.listPrice ? '出品価格' : '予想売値'}</span><b class="n">${price ? yen(price) : '—'}</b><span>商品原価</span><b class="n">${yen(costOf(it))}</b>
      <span>${sold ? '利益' : '見込み利益'}</span><b class="n ${p == null ? '' : p >= 0 ? 'pos' : 'neg'}">${p == null ? '—' : yen(p)}</b><span>利益率</span><b class="n">${price && p != null ? Math.round(p / price * 100) + '%' : '—'}</b>
      ${sold ? `<span>手数料・送料・梱包</span><b class="n">${yen(feeOf(it))}・${yen(shipOf(it))}・${yen(packOf(it))}</b>` : `<span>赤字ライン（${esc(chOf(it.ch || st().last.ch).name)}）</span><b class="n">${yen(breakEven({ ...it, ch: it.ch || st().last.ch }))}</b>`}</div>
    ${mk ? `<div class="banner" style="margin-top:10px">${mk.lv === 2 ? '🔁 <b>売り方の見直し</b>：販売先を変える・まとめ売り・写真や説明の撮り直しを検討' : '🏷 <b>値下げ候補</b>'}（出品${mk.days}日）<br>${mk.sug ? `提案 ${yen(it.listPrice)} → <b>${yen(mk.sug)}</b>（${mk.pct}%）` : 'これ以上下げると赤字です'}・赤字ライン ${yen(mk.be)}</div>` : ''}
    <div class="btns" style="margin-top:12px" id="iActs">${acts}</div>
    <div class="card" style="margin:12px 0 0;padding:12px 14px">${rows.map(([k, v]) => `<div class="setrow" style="padding:8px 0"><span class="sub" style="width:76px;flex:none">${k}</span><div class="grow" style="font-size:14px">${v}</div></div>`).join('')}</div>
    <div class="btns" style="margin-top:10px"><button class="btn g sm" data-a="edit">編集</button><button class="btn g sm" data-a="dup">複製して新規</button><button class="btn g sm" data-a="photo">写真</button>${['bought', 'listed'].includes(it.st) ? '<button class="btn g sm" data-a="own">自分用</button><button class="btn g sm" data-a="waste">廃棄</button>' : ''}<button class="btn g sm" data-a="search">相場を検索</button><button class="btn red sm" data-a="del">削除</button></div>
    <input type="file" accept="image/*" capture="environment" id="iFile" hidden>`);
  paintThumbs();
  $('#sheet').onclick = async e => {
    const b = e.target.closest('[data-a]'); if (!b) return; const a = b.dataset.a;
    if (a === 'list') return listSheet(it); if (a === 'sell') return sellSheet(it); if (a === 'cut') return cutSheet(it); if (a === 'edit') return editSheet(it);
    if (a === 'dup') { const { name, buy, cat, brand, src, cond, est, travel, tano, size, memo } = it; return buySheet({ name, buy, cat, brand, src, cond, est, travel, tano, size, memo }); }
    if (a === 'photo') { $('#iFile').onchange = async ev => { const f = ev.target.files[0]; if (!f) return; const ph = await compressImage(f); await PH.put(it.id, ph); it.photo = true; saveItem(it); itemSheet(it.id); }; return $('#iFile').click(); }
    if (a === 'search') { if (it.photo) return sharePhoto(it.id, it.name); return window.open(mercariUrl([it.brand, it.name].join(' ')), '_blank'); }
    if (a === 'ship') { it.st = 'shipped'; it.shipDate = today(); saveItem(it); toast('発送済にしました'); return itemSheet(it.id); }
    if (a === 'paid') return paidSheet(it);
    if (a === 'cancel') { if (!confirm('キャンセルして出品中に戻しますか？（発送の予定はカレンダーから消えます）')) return; Object.assign(it, { st: 'listed', price: '', fee: '', soldDate: '', shipPlan: '', shipDate: '' }); saveItem(it); toast('出品中に戻しました'); return itemSheet(it.id); }
    if (a === 'ret') return returnSheet(it);
    if (a === 'own' || a === 'waste') { if (!confirm(a === 'own' ? '自分用にして在庫から外しますか？' : `廃棄にしますか？ 原価 ${yen(costOf(it))} を損失として数えます`)) return; it.st = a; if (a === 'waste') it.wasteDate = today(); saveItem(it); toast(STATUS[a].l + 'にしました'); return itemSheet(it.id); }
    if (a === 'back') { it.st = it.listDate ? 'listed' : 'bought'; it.wasteDate = ''; saveItem(it); return itemSheet(it.id); }
    if (a === 'del') { if (!confirm(`「${it.name}」を削除しますか？`)) return; removeItem(it.id); closeSheet(); toast('削除しました'); render(); }
  };
}
// 出品した
function listSheet(it) {
  const s = st(); const ch0 = it.ch || s.last.ch;
  sheet(`<h2>出品した</h2><p class="sub" style="margin:0">${esc(it.name)}</p>
    <label class="f">販売先</label><div class="chips" id="lCh">${s.channels.map(c => `<span class="chip ${c.id === ch0 ? 'on' : ''}" data-v="${c.id}">${esc(c.name)}</span>`).join('')}</div>
    <label class="f">出品価格</label><input class="amt n" id="lPrice" inputmode="numeric" placeholder="¥0" value="${it.listPrice || it.est || ''}">
    <label class="f"><input type="checkbox" id="lTano" style="width:auto" ${it.tano ? 'checked' : ''}> 梱包・発送たのメル便（発送の予定が3時間枠になります）</label>
    <div id="lSizeBox" style="${it.tano ? '' : 'display:none'}">${chipsHTML('lSize', s.tano.map(t => String(t.s)), it.size ? String(it.size) : '')}</div>
    <div class="row"><div><label class="f">送料（見込み）</label><input class="n" id="lShip" inputmode="numeric" value="${it.ship || ''}" placeholder="0"></div><div><label class="f">出品日</label><input type="date" id="lDate" value="${today()}"></div></div>
    <div class="calc" id="lCalc"></div>
    <div class="btns" style="margin-top:16px"><button class="btn" style="flex:2" id="lSave">出品中にする</button><button class="btn g" style="flex:1" data-close>やめる</button></div>`);
  let ch = ch0;
  $('#lCh').onclick = e => { const c = e.target.closest('.chip'); if (!c) return; ch = c.dataset.v; $$('#lCh .chip').forEach(x => x.classList.toggle('on', x === c)); calc(); };
  chipPick('lSize', v => { $('#lShip').value = tanoFee(v) || ''; calc(); });
  $('#lTano').onchange = () => { $('#lSizeBox').style.display = $('#lTano').checked ? '' : 'none'; calc(); };
  ['lPrice', 'lShip'].forEach(k => $('#' + k).addEventListener('input', calc));
  function calc() { const d = { ...it, ch, ship: num($('#lShip').value) }, pr = num($('#lPrice').value), p = estProfit(pr, d); $('#lCalc').innerHTML = `<span>手数料（${chOf(ch).rate}%）</span><b class="n">${yen(feeFor(pr, rateOf(d)))}</b><span>見込み利益</span><b class="n ${p >= 0 ? 'pos' : 'neg'}">${pr ? yen(p) : '—'}</b><span>赤字ライン</span><b class="n">${yen(breakEven(d))}</b><span>利益率</span><b class="n">${pr ? Math.round(p / pr * 100) + '%' : '—'}</b>`; }
  calc();
  $('#lSave').onclick = () => {
    const pr = num($('#lPrice').value); if (!pr) return toast('出品価格を入れてください');
    const tano = $('#lTano').checked; const size = tano ? +chipVal('lSize') || '' : ''; if (tano && !size) return toast('たのメル便のサイズを選んでください');
    Object.assign(it, { st: 'listed', ch, listPrice: pr, tano, size, ship: num($('#lShip').value), listDate: $('#lDate').value || today() });
    st().last.ch = ch; saveSettings(); saveItem(it); toast('出品中にしました'); itemSheet(it.id);
  };
}
// 売れた（発送日時を選ぶ → カレンダーへ）
function sellSheet(it) {
  const s = st();
  sheet(`<h2>売れた！</h2><p class="sub" style="margin:0">${esc(it.name)}・${esc(chOf(it.ch).name)}</p>
    <label class="f">売値</label><input class="amt n" id="sPrice" inputmode="numeric" value="${it.listPrice || ''}">
    <div class="row"><div><label class="f">送料${it.tano ? `（たのメル便 ${it.size}サイズ）` : ''}</label><input class="n" id="sShip" inputmode="numeric" value="${it.ship || ''}" placeholder="0"></div><div><label class="f">梱包材費</label><input class="n" id="sPack" inputmode="numeric" value="${it.pack || ''}" placeholder="0"></div></div>
    <label class="f">発送の予定（カレンダーに「＊発送」・${it.tano ? '3時間' : '30分'}枠）</label><input type="datetime-local" id="sPlan" value="${it.shipPlan || tomorrowAt(s.last.shipTime)}">
    <label class="f">売約日</label><input type="date" id="sDate" value="${today()}">
    <div class="calc" id="sCalc"></div>
    <div class="btns" style="margin-top:16px"><button class="btn" style="flex:2" id="sSave">売約にする</button><button class="btn g" style="flex:1" data-close>やめる</button></div>`);
  const calc = () => { const d = { ...it, price: num($('#sPrice').value), fee: '', ship: num($('#sShip').value), pack: num($('#sPack').value) }; const p = profitOf(d); $('#sCalc').innerHTML = `<span>手数料</span><b class="n">${yen(feeOf(d))}</b><span>利益</span><b class="n ${p >= 0 ? 'pos' : 'neg'}">${yen(p)}</b><span>利益率</span><b class="n">${d.price ? Math.round(p / d.price * 100) + '%' : '—'}</b><span>原価</span><b class="n">${yen(costOf(d))}</b>`; };
  ['sPrice', 'sShip', 'sPack'].forEach(k => $('#' + k).addEventListener('input', calc)); calc();
  $('#sSave').onclick = () => {
    const pr = num($('#sPrice').value); if (!pr) return toast('売値を入れてください');
    const plan = $('#sPlan').value;
    Object.assign(it, { st: 'sold', price: pr, fee: '', ship: num($('#sShip').value), pack: num($('#sPack').value), soldDate: $('#sDate').value || today(), shipPlan: plan });
    if (plan) s.last.shipTime = plan.slice(11, 16); saveSettings(); saveItem(it, 1500);
    discord(`💰 **売れました！** ${it.name}\n売値 ${yen(pr)}（${chOf(it.ch).name}）→ 利益 ${yen(profitOf(it))}（${Math.round(rateOfProfit(it) * 100)}%）\n出品から${listedDays(it, it.soldDate)}日${plan ? `\n📦 発送予定 ${dtLabel(plan)}${it.tano ? '（たのメル便・3時間枠）' : ''}` : ''}`);
    toast('売約にしました。発送の予定をカレンダーに入れます'); itemSheet(it.id);
  };
}
function cutSheet(it) {
  const mk = markdown(it), be = breakEven(it);
  sheet(`<h2>値下げ</h2><p class="sub" style="margin:0">${esc(it.name)}・今 ${yen(it.listPrice)}・出品${listedDays(it)}日目</p>
    <label class="f">新しい価格</label><input class="amt n" id="cP" inputmode="numeric" value="${mk && mk.sug ? mk.sug : ''}" placeholder="¥0">
    <div class="quick" id="cQ">${[3, 5, 10, 15].map(p => `<button data-p="${p}">−${p}%</button>`).join('')}</div>
    <div class="calc" id="cCalc"></div>
    <div class="btns" style="margin-top:16px"><button class="btn amber" style="flex:2" id="cSave">値下げする</button><button class="btn g" style="flex:1" data-close>やめる</button></div>`);
  const calc = () => { const pr = num($('#cP').value), p = estProfit(pr, it); $('#cCalc').innerHTML = `<span>赤字ライン</span><b class="n">${yen(be)}</b><span>見込み利益</span><b class="n ${p >= 0 ? 'pos' : 'neg'}">${pr ? yen(p) : '—'}</b>${pr && pr < be ? '<span class="neg" style="grid-column:1/-1">⚠ 赤字ラインより安いです</span>' : ''}`; };
  $('#cQ').onclick = e => { const x = e.target.closest('button'); if (!x) return; $('#cP').value = Math.floor(it.listPrice * (1 - x.dataset.p / 100) / 100) * 100; calc(); };
  $('#cP').addEventListener('input', calc); calc();
  $('#cSave').onclick = () => { const pr = num($('#cP').value); if (!pr || pr >= it.listPrice) return toast('今より安い価格を入れてください'); it.prices = [...(it.prices || []), { d: today(), from: it.listPrice, to: pr }]; it.listPrice = pr; saveItem(it); toast(`${yen(pr)} に値下げしました`); itemSheet(it.id); };
}
function paidSheet(it) {
  sheet(`<h2>取引完了・入金</h2><p class="sub" style="margin:0">${esc(it.name)}</p>
    <label class="f">取引完了日（売上はこの日で数えます）</label><input type="date" id="pD" value="${today()}">
    <div class="row"><div><label class="f">送料（確定）</label><input class="n" id="pShip" inputmode="numeric" value="${it.ship || ''}"></div><div><label class="f">梱包材費</label><input class="n" id="pPack" inputmode="numeric" value="${it.pack || ''}"></div></div>
    <div class="btns" style="margin-top:16px"><button class="btn" style="flex:2" id="pSave">入金済にする</button><button class="btn g" style="flex:1" data-close>やめる</button></div>`);
  $('#pSave').onclick = () => {
    Object.assign(it, { st: 'paid', doneDate: $('#pD').value || today(), ship: num($('#pShip').value), pack: num($('#pPack').value) }); if (!it.shipDate) it.shipDate = it.doneDate; saveItem(it, 1500);
    const A = monthAgg(it.doneDate.slice(0, 7));
    discord(`✅ **入金されました** ${it.name}\n利益 ${yen(profitOf(it))}（売値 ${yen(it.price)}）\n${+it.doneDate.slice(5, 7)}月の利益 ${yen(A.profit)}／目標 ${yen(st().goal)}`);
    checkGoal(); toast('入金済にしました'); itemSheet(it.id);
  };
}
function returnSheet(it) {
  sheet(`<h2>返品</h2><p class="sub" style="margin:0">${esc(it.name)}：売上を取り消して在庫（出品中）に戻します</p>
    <label class="f">返品でかかった送料（共通経費に残します）</label><input class="n" id="rS" inputmode="numeric" value="${it.ship || ''}">
    <div class="btns" style="margin-top:16px"><button class="btn red" style="flex:2" id="rSave">返品にする</button><button class="btn g" style="flex:1" data-close>やめる</button></div>`);
  $('#rSave').onclick = () => {
    const c = num($('#rS').value); if (c) addExp({ date: today(), amt: c, cat: '送料', memo: '返品：' + it.name });
    Object.assign(it, { st: 'listed', price: '', fee: '', soldDate: '', shipPlan: '', shipDate: '', doneDate: '', ship: it.tano ? tanoFee(it.size) : '', pack: '', listDate: today() }); saveItem(it); toast('在庫に戻しました'); itemSheet(it.id);
  };
}
// 全項目の編集
function editSheet(it) {
  const s = st(); const F = (k, l, t = 'text', ex = '') => `<div><label class="f">${l}</label><input ${t === 'num' ? 'class="n" inputmode="numeric"' : `type="${t}"`} data-e="${k}" value="${esc(it[k] ?? '')}" ${ex}></div>`;
  sheet(`<h2>編集</h2>
    ${F('name', '商品名')}<div class="row">${F('buy', '仕入れ値', 'num')}${F('travel', '仕入れの交通費', 'num')}</div>
    <label class="f">カテゴリ</label>${chipsHTML('eCat', s.cats.includes(it.cat) ? s.cats : [...s.cats, it.cat].filter(Boolean), it.cat)}
    <div class="row">${F('brand', 'ブランド')}${F('src', '仕入れ先')}</div>
    <div class="row">${F('buyDate', '仕入れ日', 'date')}${F('est', '予想売値', 'num')}</div>
    <label class="f">状態</label>${chipsHTML('eCond', CONDS, it.cond)}
    <label class="f">販売先</label><select data-e="ch"><option value="">—</option>${s.channels.map(c => `<option value="${c.id}" ${c.id === it.ch ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select>
    <div class="row">${F('listPlan', '出品予定', 'datetime-local')}${F('listDate', '出品日', 'date')}</div>
    <div class="row">${F('listPrice', '出品価格', 'num')}${F('price', '売値', 'num')}</div>
    <label class="f"><input type="checkbox" id="eTano" style="width:auto" ${it.tano ? 'checked' : ''}> たのメル便</label>${chipsHTML('eSize', s.tano.map(t => String(t.s)), it.size ? String(it.size) : '')}
    <div class="row">${F('ship', '送料', 'num')}${F('pack', '梱包材費', 'num')}${F('fee', '手数料（空欄で自動）', 'num')}</div>
    <div class="row">${F('soldDate', '売約日', 'date')}${F('shipPlan', '発送予定', 'datetime-local')}</div>
    <div class="row">${F('shipDate', '発送日', 'date')}${F('doneDate', '取引完了日', 'date')}</div>
    <label class="f">メモ</label><textarea data-e="memo">${esc(it.memo || '')}</textarea>
    <p class="sub">仕入れ日を別の月に変えても、データは最初に記録した月に保存されたままです（集計は新しい日付で行います）。</p>
    <div class="btns" style="margin-top:16px"><button class="btn" style="flex:2" id="eSave">保存</button><button class="btn g" style="flex:1" id="eBack">戻る</button></div>`);
  chipPick('eCat'); chipPick('eCond', null, true); chipPick('eSize', v => { const f = $('[data-e="ship"]'); f.value = tanoFee(v) || f.value; }, true);
  $('#eBack').onclick = () => itemSheet(it.id);
  $('#eSave').onclick = () => {
    const nums = ['buy', 'travel', 'est', 'listPrice', 'price', 'ship', 'pack'];
    $$('[data-e]').forEach(el => { const k = el.dataset.e; let v = el.value.trim(); if (nums.includes(k)) v = v === '' ? '' : num(v); if (k === 'fee') v = v === '' ? '' : num(v); it[k] = v; });
    it.cat = chipVal('eCat') || it.cat; it.cond = chipVal('eCond'); it.tano = $('#eTano').checked; it.size = it.tano ? (+chipVal('eSize') || it.size || '') : '';
    if (!it.name) return toast('商品名を入れてください');
    rememberList('brands', it.brand); saveSettings(); saveItem(it); toast('保存しました'); itemSheet(it.id);
  };
}
// まとめ仕入れ（予想売値の比率で按分）
function lotSheet() {
  const s = st(); let rows = [{ name: '', cat: s.cats[0], brand: '', est: '' }, { name: '', cat: s.cats[0], brand: '', est: '' }];
  sheet(`<h2>まとめ仕入れ</h2><p class="sub" style="margin:0">合計金額を、各商品の予想売値の比率で割り振ります</p>
    <div class="row"><div><label class="f">合計金額</label><input class="n" id="lotT" inputmode="numeric" placeholder="0"></div><div><label class="f">交通費</label><input class="n" id="lotTr" inputmode="numeric" placeholder="0"></div></div>
    <div class="row"><div><label class="f">仕入れ日</label><input type="date" id="lotD" value="${today()}"></div><div><label class="f">仕入れ先</label><select id="lotS">${s.srcs.map(x => `<option ${x === s.last.src ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select></div></div>
    <label class="f">出品の予定（全品同じ日時）</label><input type="datetime-local" id="lotP" value="${tomorrowAt(s.last.listTime)}">
    <div id="lotRows"></div><button class="btn g sm" style="margin-top:10px" id="lotAdd">＋ 商品を追加</button>
    <div class="btns" style="margin-top:16px"><button class="btn" style="flex:2" id="lotSave">まとめて記録</button><button class="btn g" style="flex:1" data-close>やめる</button></div>`);
  const read = () => $$('#lotRows [data-r]').forEach(el => { rows[+el.dataset.r][el.dataset.k] = el.value; });
  const paint = () => {
    $('#lotRows').innerHTML = rows.map((r, i) => `<div class="card" style="margin:10px 0 0;padding:12px"><div class="row"><input data-r="${i}" data-k="name" placeholder="商品名 ${i + 1}" value="${esc(r.name)}"><button class="x" style="flex:none" data-del="${i}">×</button></div>
      <div class="row" style="margin-top:6px"><select data-r="${i}" data-k="cat">${s.cats.map(c => `<option ${c === r.cat ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select><input data-r="${i}" data-k="brand" list="brandList2" placeholder="ブランド" value="${esc(r.brand)}"><input class="n" data-r="${i}" data-k="est" inputmode="numeric" placeholder="予想売値" value="${esc(r.est)}"></div>
      <div class="t" style="margin-top:6px" data-alloc="${i}"></div></div>`).join('') + `<datalist id="brandList2">${s.brands.map(x => `<option value="${esc(x)}">`).join('')}</datalist>`;
    alloc();
  };
  // 入力中は行を描き直さず、按分の数字だけ更新（入力が消えないように）
  const alloc = () => { const T = num($('#lotT').value), Tr = num($('#lotTr').value), w = rows.map(r => num(r.est)), al = allocate(T, w), at = allocate(Tr, w); $$('[data-alloc]').forEach(el => { const i = +el.dataset.alloc; el.innerHTML = `→ 仕入れ値 <b class="n">${yen(al[i])}</b>${Tr ? `・交通費 ${yen(at[i])}` : ''}`; }); };
  paint();
  $('#lotRows').addEventListener('input', () => { read(); alloc(); });
  $('#lotRows').addEventListener('change', () => { read(); alloc(); });
  $('#lotRows').addEventListener('click', e => { const d = e.target.closest('[data-del]'); if (!d || rows.length < 2) return; read(); rows.splice(+d.dataset.del, 1); paint(); });
  ['lotT', 'lotTr'].forEach(k => $('#' + k).addEventListener('input', alloc));
  $('#lotAdd').onclick = () => { read(); rows.push({ name: '', cat: s.cats[0], brand: '', est: '' }); paint(); };
  $('#lotSave').onclick = () => {
    read(); const T = num($('#lotT').value); const R = rows.filter(r => r.name.trim());
    if (!T || R.length < 2) return toast('合計金額と2品以上の商品名を入れてください');
    if (R.some(r => !r.brand.trim())) return toast('ブランドを入れてください（なしなら「ノーブランド」）');
    const al = allocate(T, R.map(r => num(r.est))), at = allocate(num($('#lotTr').value), R.map(r => num(r.est)));
    const lotId = uid(), date = $('#lotD').value || today(), src = $('#lotS').value, plan = $('#lotP').value, ids = [];
    R.forEach((r, i) => { const it = addItem({ id: uid(), name: r.name.trim(), cat: r.cat, brand: r.brand.trim(), est: num(r.est) || '', buy: al[i], travel: at[i], buyDate: date, src, st: 'bought', listPlan: plan, lot: lotId, prices: [] }); ids.push(it.id); rememberList('brands', r.brand); });
    const k = date.slice(0, 7); month(k).lots.push({ id: lotId, t: Date.now(), u: Date.now(), date, src, total: T, travel: num($('#lotTr').value), items: ids }); touchMonth(k);
    s.last.src = src; saveSettings(); closeSheet(); toast(`${R.length}品をまとめて記録しました`); render();
  };
}
function addExp(e) { const k = e.date.slice(0, 7); month(k).exps.push({ id: uid(), t: Date.now(), u: Date.now(), ...e }); touchMonth(k); }
function expSheet() {
  const s = st(); const dflt = today().startsWith(mon) ? today() : mon + '-01';
  sheet(`<h2>共通経費を追加</h2>
    <div class="row"><div><label class="f">日付</label><input type="date" id="xD" value="${dflt}"></div><div><label class="f">金額</label><input class="n" id="xA" inputmode="numeric" placeholder="0"></div></div>
    <label class="f">区分</label>${chipsHTML('xC', s.expCats, s.expCats[0])}
    <label class="f">メモ</label><input id="xM" placeholder="例：ダンボール10枚">
    <div class="btns" style="margin-top:16px"><button class="btn" style="flex:2" id="xS">追加</button><button class="btn g" style="flex:1" data-close>やめる</button></div>`);
  chipPick('xC');
  $('#xS').onclick = () => { const d = $('#xD').value, a = num($('#xA').value); if (!d || !a) return toast('日付と金額を入れてください'); addExp({ date: d, amt: a, cat: chipVal('xC') || 'その他', memo: $('#xM').value }); mon = d.slice(0, 7); closeSheet(); toast('経費を追加しました'); render(); };
}
// まとめて操作
function bulk(fn, msg) { let n = 0; for (const id of sel) { const l = itemLoc(id); if (l && fn(l.it)) { saveItem(l.it); n++; } } sel.clear(); selMode = false; toast(`${n}点を${msg}`); render(); }

/* ---------- CSV ---------- */
const COLS = ['id', 'name', 'brand', 'cat', 'st', 'buyDate', 'src', 'buy', 'travel', 'cond', 'est', 'listPlan', 'listDate', 'ch', 'listPrice', 'tano', 'size', 'soldDate', 'price', 'fee', 'ship', 'pack', 'shipPlan', 'shipDate', 'doneDate', 'wasteDate', 'memo'];
function download(blob, name) { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000); }
const cc = v => { v = String(v ?? ''); return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
function buildCsv() { const L = [['type', ...COLS, 'profit'].join(',')]; for (const it of allItems()) L.push(['item', ...COLS.map(k => it[k]), ['paid', 'sold', 'shipped'].includes(it.st) ? profitOf(it) : ''].map(cc).join(',')); for (const e of allExps()) L.push(['expense', e.id, e.memo, '', e.cat, '', e.date, '', e.amt].map(cc).join(',')); return L.join('\n'); }
function parseCsv(t) { const rows = []; let r = [], f = '', q = false; for (let i = 0; i < t.length; i++) { const ch = t[i]; if (q) { if (ch === '"') { if (t[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += ch; } else if (ch === '"') q = true; else if (ch === ',') { r.push(f); f = ''; } else if (ch === '\n' || ch === '\r') { if (ch === '\r' && t[i + 1] === '\n') i++; r.push(f); rows.push(r); r = []; f = ''; } else f += ch; } if (f || r.length) { r.push(f); rows.push(r); } return rows; }
function csvSheet(out) {
  if (out) { const t = buildCsv(); sheet(`<h2>CSV書き出し</h2><p class="sub">Excelやスプレッドシートで開けます。</p><div class="btns"><button class="btn" id="cD">ファイルで保存</button></div>`); $('#cD').onclick = () => download(new Blob(['﻿' + t], { type: 'text/csv' }), `sedori-${today()}.csv`); return; }
  sheet(`<h2>CSV読み込み</h2><p class="sub">このアプリで書き出したCSVを読み込みます。同じIDの商品は上書きせず、ないものだけ追加します。</p><input type="file" accept=".csv,text/csv" id="iF"><button class="btn full" style="margin-top:12px" id="iGo">読み込む</button>`);
  $('#iGo').onclick = () => { const f = $('#iF').files[0]; if (!f) return toast('ファイルを選んでください'); const r = new FileReader(); r.onload = () => {
    const rows = parseCsv(String(r.result).replace(/^﻿/, '').trim()); const head = rows[0]; let n = 0;
    for (const row of rows.slice(1)) { if (row[0] !== 'item') continue; const o = {}; head.forEach((h, i) => { if (COLS.includes(h)) o[h] = row[i]; }); if (!o.id || itemLoc(o.id)) continue; ['buy', 'travel', 'est', 'listPrice', 'price', 'ship', 'pack', 'size'].forEach(k => o[k] = o[k] === '' ? '' : num(o[k])); o.tano = o.tano === 'true'; o.prices = []; addItem(o); n++; }
    closeSheet(); toast(`${n}品を読み込みました`); render(); }; r.readAsText(f); };
}

/* ---------- 操作 ---------- */
$('#fab').addEventListener('click', () => buySheet());
$('#view').addEventListener('input', e => {
  const t = e.target;
  if (t.id === 'q') { fQ = t.value; clearTimeout(t._t); t._t = setTimeout(() => { const pos = t.selectionStart; render(); const q = $('#q'); q.focus(); q.setSelectionRange(pos, pos); }, 250); return; }
  if (t.dataset.set) { const p = t.dataset.set; setPath(p, /^(goal|alert\.)/.test(p) ? num(t.value) : t.value.trim()); }
  else if (t.dataset.chan != null) { const c = st().channels[+t.dataset.chan]; c[t.dataset.k] = t.dataset.k === 'rate' ? num(t.value) : t.value; saveSettings(); }
  else if (t.dataset.tano != null) { st().tano[+t.dataset.tano].f = num(t.value); saveSettings(); }
  else if (t.dataset.list) { st()[t.dataset.list] = t.value.split(/[、,]/).map(x => x.trim()).filter(Boolean); saveSettings(); }
});
$('#view').addEventListener('change', e => {
  const t = e.target;
  if (t.id === 'fCat') { fCat = t.value; return render(); } if (t.id === 'fSort') { fSort = t.value; return render(); }
  if (t.dataset.sw) setPath(t.dataset.sw, t.checked);
});
$('#view').addEventListener('click', e => { const a = e.target.closest('[data-act]'); if (!a) return; if (a.tagName === 'A') e.preventDefault(); act(a.dataset.act, a); });
async function act(k, el) {
  const mshift = n => { const [y, m] = mon.split('-').map(Number); mon = ymd(new Date(y, m - 1 + n, 1)).slice(0, 7); render(); };
  switch (k) {
    case 'openItem': return itemSheet(el.dataset.id);
    case 'toggleSel': { const id = el.dataset.id; sel.has(id) ? sel.delete(id) : sel.add(id); return render(); }
    case 'selMode': selMode = !selMode; sel.clear(); return render();
    case 'selAll': filtered().forEach(i => sel.add(i.id)); return render();
    case 'bulkShip': return bulk(it => it.st === 'sold' && Object.assign(it, { st: 'shipped', shipDate: today() }), '発送済にしました（売約のものだけ）');
    case 'bulkPaid': { const r = bulk(it => it.st === 'shipped' && Object.assign(it, { st: 'paid', doneDate: today() }), '入金済にしました（発送済のものだけ）'); checkGoal(); return r; }
    case 'bulkCut': { const p = num(prompt('何％値下げしますか？（出品中のものだけ。100円単位）', '5')); if (!p) return; return bulk(it => { if (it.st !== 'listed' || !it.listPrice) return false; const to = Math.floor(it.listPrice * (1 - p / 100) / 100) * 100; if (to >= it.listPrice || to <= 0) return false; it.prices = [...(it.prices || []), { d: today(), from: it.listPrice, to }]; it.listPrice = to; return true; }, `${p}%値下げしました`); }
    case 'bulkDel': if (!sel.size || !confirm(`${sel.size}点を削除しますか？`)) return; [...sel].forEach(removeItem); sel.clear(); selMode = false; toast('削除しました'); return render();
    case 'fStatus': fStatus = el.dataset.v; return render();
    case 'lotSheet': return lotSheet();
    case 'goStock': tab = 'stock'; return render();
    case 'goSet': tab = 'set'; return render();
    case 'hideInstall': LS.set('sd.hideInstall', true); return render();
    case 'anaSeg': anaSeg = el.dataset.v; return render();
    case 'anaPeriod': anaPeriod = el.dataset.v; return render();
    case 'mPrev': return mshift(-1);
    case 'mNext': return mshift(1);
    case 'addExp': return expSheet();
    case 'delExp': { for (const mk in S.months) { const m = S.months[mk]; if ((m.exps || []).some(x => x.id === el.dataset.id)) { m.exps = m.exps.filter(x => x.id !== el.dataset.id); m.del = [...new Set([...(m.del || []), el.dataset.id])]; touchMonth(mk); } } return render(); }
    case 'addChan': st().channels.push({ id: 'c' + uid(), name: '新しい販売先', rate: 10 }); saveSettings(); return render();
    case 'discordTest': { const ok = await discord('✅ せどり管理アプリからのテスト送信です', true); if (ok) toast('送信しました。Discordを確認してください'); return; }
    case 'syncNow': if (!Sync.on()) return toast('GASのURLを正しく入れてください'); toast('同期中…'); await Sync.run(true); return toast(Sync.state === 'ok' ? '同期しました' : '同期できませんでした。URLと合言葉、GASの貼り替えを確認');
    case 'csvOut': return csvSheet(true);
    case 'csvIn': return csvSheet(false);
  }
}

/* ---------- 起動 ---------- */
setInterval(() => { if (Sync.on() && document.visibilityState === 'visible') Sync.run(); }, 5 * 60000);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { if (Sync.on()) Sync.run(); refresh(); } });
window.addEventListener('online', () => { Sync.schedule(1000); flushDiscordQ(); });
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => { });
try { navigator.storage && navigator.storage.persist && navigator.storage.persist(); } catch (e) { }
setTimeout(flushDiscordQ, 5000);
render();
if (Sync.on()) Sync.run(true);
