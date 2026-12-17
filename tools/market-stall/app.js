/* 市集・攤位查詢 — 瀏覽器直連社群 relay（relay.bitcraftsync.app）唯讀公開資料表。
   市集：sell/buy_order_state 以 item_id 索引查詢，9 區各一條 WS。
   攤位：barter_stall_state 全表 → trade_order_state 以 shop_entity_id 索引訂閱，前端以道具過濾。
   攤位資訊 join：building_state / building_nickname_state / deployable_state_v2 /
   location_state / claim_state / player_username_state。
   攤位資料以區域為單位快取於 IndexedDB（TTL 5 分鐘，跨重新整理有效）；
   市集為索引查詢、payload 小，維持即時不快取。 */
"use strict";

const HOST = "relay.bitcraftsync.app";
const REGIONS = [
  { id: 7, name: "Talora" }, { id: 8, name: "Ossura" }, { id: 9, name: "Serek" },
  { id: 12, name: "Dalen" }, { id: 13, name: "Hexalis" }, { id: 14, name: "Evara" },
  { id: 17, name: "Morven" }, { id: 18, name: "Keldan" }, { id: 19, name: "Veska" },
];
const RARITY = ["", "普通", "優良", "稀有", "史詩", "傳說", "神話"];
const HEX_COIN = 1;
const INFINITE = 2147483647;

let ITEMS = [], PKG = {}, itemByKey = new Map();
let selected = null;           // {id,t,n,z,tier,r}
let activeTab = "market";
let regionOn = new Set(REGIONS.map(r => r.id));
let marketData = null;         // {sell:[],buy:[],pkgSell:[],pkgBuy:[],failed:[]}
let stallCache = new Map();    // regionId -> {stalls:Map, orders:[], ts}
let stallData = null;          // {sell:[],buy:[],failed:[],meta:[]}
const STALL_TTL = 5 * 60 * 1000;
const sortState = {};          // tableId -> {key,dir}

const $ = id => document.getElementById(id);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmt = n => n == null || !isFinite(n) ? "—" : Number(n).toLocaleString("zh-Hant");
const fmtPrice = n => n == null || !isFinite(n) ? "—" : (Math.round(n * 100) / 100).toLocaleString("zh-Hant");

function parseRow(raw) {
  if (typeof raw !== "string") return raw;
  return JSON.parse(raw.replace(/([:\[,])(\d{16,})(?=[,\]}])/g, '$1"$2"'));
}

class Conn {
  constructor(region) { this.region = region; this.req = 0; this.waiters = []; }
  connect() {
    return new Promise((resolve, reject) => {
      const url = `wss://${HOST}:${3000 + this.region}/v1/database/idc-${this.region}/subscribe?compression=None`;
      this.ws = new WebSocket(url, "v1.json.spacetimedb");
      const to = setTimeout(() => reject(new Error("connect timeout")), 20000);
      this.ws.onopen = () => { clearTimeout(to); resolve(); };
      this.ws.onerror = () => { clearTimeout(to); reject(new Error("ws error")); };
      this.ws.onmessage = ev => {
        let m; try { m = JSON.parse(ev.data); } catch { return; }
        if (m.IdentityToken) return;
        const w = this.waiters.shift();
        if (w) w(m);
      };
    });
  }
  sub(queries, timeout = 90000) {
    return new Promise((resolve, reject) => {
      const to = setTimeout(() => reject(new Error("subscribe timeout")), timeout);
      this.waiters.push(m => {
        clearTimeout(to);
        const tables = {};
        const dbu = m.InitialSubscription?.database_update;
        if (dbu) for (const t of dbu.tables || []) {
          const rows = [];
          for (const u of t.updates || []) for (const r of u.inserts || []) rows.push(parseRow(r));
          tables[t.table_name] = (tables[t.table_name] || []).concat(rows);
        }
        resolve(tables);
      });
      this.ws.send(JSON.stringify({ Subscribe: { query_strings: queries, request_id: ++this.req } }));
    });
  }
  close() { try { this.ws.close(); } catch { } }
}

async function connectRetry(region, tries = 3) {
  let last;
  for (let i = 0; i < tries; i++) {
    const c = new Conn(region);
    try { await c.connect(); return c; }
    catch (e) { last = e; c.close(); await sleep(1500 * (i + 1)); }
  }
  throw last;
}

/* ---------- 道具索引與搜尋 ---------- */
async function loadIndex() {
  const r = await fetch("data/items-index.json");
  const d = await r.json();
  ITEMS = d.items; PKG = d.pkg;
  for (const it of ITEMS) itemByKey.set(it.t + ":" + it.id, it);
}
function itemLabel(it) {
  const zh = it.z || it.n;
  const badge = it.r >= 1 && it.r <= 6 ? `<span class="badge r${it.r}">${RARITY[it.r]}</span>` : "";
  const tier = it.tier > 0 ? `<span class="tier">Tier ${it.tier}</span>` : "";
  const cargo = it.t === 1 ? `<span class="tier">貨物</span>` : "";
  return `${esc(zh)} ${badge} ${tier} ${cargo}`;
}
function stackLabel(id, type, qty) {
  const it = itemByKey.get(type + ":" + id);
  const name = it ? (it.z || it.n) : ("#" + id);
  const badge = it && it.r >= 1 && it.r <= 6 ? ` <span class="badge r${it.r}">${RARITY[it.r]}</span>` : "";
  return `${esc(name)} ×${fmt(qty)}${badge}`;
}

function onSearchInput() {
  const q = $("q").value.trim().toLowerCase();
  const box = $("suggest");
  if (!q) { box.hidden = true; return; }
  const hits = [];
  for (const it of ITEMS) {
    if (it.n.toLowerCase().includes(q) || (it.z && it.z.toLowerCase().includes(q))) {
      hits.push(it);
      if (hits.length >= 60) break;
    }
  }
  hits.sort((a, b) => (b.r - a.r) || (b.tier - a.tier));
  box.innerHTML = hits.length
    ? hits.map(it => `<button type="button" data-id="${it.id}" data-t="${it.t}">${itemLabel(it)}<span class="en">${esc(it.n)}</span></button>`).join("")
    : `<button type="button" disabled>找不到符合的道具</button>`;
  box.hidden = false;
  box.querySelectorAll("button[data-id]").forEach(b => b.onclick = () => {
    const it = itemByKey.get(b.dataset.t + ":" + b.dataset.id);
    box.hidden = true;
    selectItem(it, true);
  });
}

function selectItem(it, push) {
  selected = it;
  $("q").value = it.z || it.n;
  $("selected").hidden = false;
  $("selected").innerHTML = `查詢：${itemLabel(it)}<span class="tier">${esc(it.n)}（id ${it.id}）</span>`;
  $("region-filter").hidden = false;
  if (push) {
    const u = new URL(location.href);
    u.searchParams.set("item", it.id);
    if (it.t === 1) u.searchParams.set("type", "cargo"); else u.searchParams.delete("type");
    history.pushState(null, "", u);
  }
  marketData = null; stallData = null;
  runQuery();
}

function setStatus(s) { $("status").textContent = s; }

/* ---------- 市集 ---------- */
async function queryMarket(it) {
  const pkg = it.t === 0 ? PKG[String(it.id)] : null;
  const sell = [], buy = [], pkgSell = [], pkgBuy = [], failed = [];
  let done = 0;
  await Promise.all(REGIONS.map(async (rg, i) => {
    await sleep(i * 300);
    let c;
    try {
      c = await connectRetry(rg.id);
      const qs = [
        `SELECT * FROM sell_order_state WHERE item_id = ${it.id}`,
        `SELECT * FROM buy_order_state WHERE item_id = ${it.id}`,
      ];
      if (pkg) qs.push(
        `SELECT * FROM sell_order_state WHERE item_id = ${pkg.cargo}`,
        `SELECT * FROM buy_order_state WHERE item_id = ${pkg.cargo}`);
      const t = await c.sub(qs);
      const pick = (rows, id) => (rows || []).filter(r => Number(r.item_id) === id);
      const s = pick(t.sell_order_state, it.id), b = pick(t.buy_order_state, it.id);
      const ps = pkg ? pick(t.sell_order_state, pkg.cargo) : [];
      const pb = pkg ? pick(t.buy_order_state, pkg.cargo) : [];
      // 名稱 join
      const owners = [...new Set([...s, ...b, ...ps, ...pb].map(r => String(r.owner_entity_id)))];
      const claims = [...new Set([...s, ...b, ...ps, ...pb].map(r => String(r.claim_entity_id)))].filter(x => x && x !== "0");
      const names = {}, claimNames = {};
      if (owners.length || claims.length) {
        const nt = await c.sub([
          ...owners.map(id => `SELECT * FROM player_username_state WHERE entity_id = ${id}`),
          ...claims.map(id => `SELECT * FROM claim_state WHERE entity_id = ${id}`),
        ]);
        for (const r of nt.player_username_state || []) names[String(r.entity_id)] = r.username;
        for (const r of nt.claim_state || []) claimNames[String(r.entity_id)] = r.name;
      }
      const decorate = (rows, isPkg) => rows.map(r => ({
        region: rg.id, regionName: rg.name,
        price: Number(r.price_threshold),
        unitPrice: isPkg ? Number(r.price_threshold) / pkg.ratio : Number(r.price_threshold),
        qty: Number(r.quantity),
        seller: names[String(r.owner_entity_id)] || "—",
        claim: claimNames[String(r.claim_entity_id)] || "—",
        ts: r.timestamp?.__timestamp_micros_since_unix_epoch ? Number(r.timestamp.__timestamp_micros_since_unix_epoch) / 1000 : null,
      }));
      sell.push(...decorate(s, false)); buy.push(...decorate(b, false));
      pkgSell.push(...decorate(ps, true)); pkgBuy.push(...decorate(pb, true));
    } catch (e) { failed.push(rg.name); }
    finally { if (c) c.close(); done++; setStatus(`市集查詢中… ${done}/${REGIONS.length} 區`); }
  }));
  return { sell, buy, pkgSell, pkgBuy, failed, pkg };
}

/* ---------- 攤位快取（IndexedDB，以區域為單位，TTL 5 分鐘） ---------- */
let idbPromise = null;
function idb() {
  if (!idbPromise) {
    idbPromise = new Promise((resolve, reject) => {
      if (!window.indexedDB) return reject(new Error("no indexedDB"));
      const req = indexedDB.open("bitcraft-market-stall", 1);
      req.onupgradeneeded = () => req.result.createObjectStore("stall-regions");
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    }).catch(() => null);   // 無 IDB（隱私模式等）時退回純記憶體快取
  }
  return idbPromise;
}
async function idbGet(regionId) {
  const db = await idb();
  if (!db) return null;
  return new Promise(resolve => {
    const req = db.transaction("stall-regions").objectStore("stall-regions").get(regionId);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => resolve(null);
  });
}
async function idbPut(regionId, entry) {
  const db = await idb();
  if (!db) return;
  return new Promise(resolve => {
    const req = db.transaction("stall-regions", "readwrite").objectStore("stall-regions").put(entry, regionId);
    req.onsuccess = () => resolve();
    req.onerror = () => resolve();
  });
}
// 快取條目：{ts, stalls:[[entityId, info], ...], orders:[...]}（Map 序列化為陣列）
const serializeRegion = d => ({ ts: d.ts, stalls: [...d.stalls.entries()], orders: d.orders });
const deserializeRegion = e => ({ ts: e.ts, stalls: new Map(e.stalls), orders: e.orders });

/* ---------- 攤位 ---------- */
function decodeStacks(arr) {
  // ItemStack JSON: [item_id, quantity, [item_type_variant, []], durability]
  return (arr || []).map(s => ({ id: Number(s[0]), qty: Number(s[1]), type: Array.isArray(s[2]) ? Number(s[2][0]) : 0 }));
}

async function fetchStallRegion(rg) {
  const c = await connectRetry(rg.id);
  try {
    const bs = await c.sub([`SELECT * FROM barter_stall_state`]);
    const stalls = bs.barter_stall_state || [];
    const ids = stalls.map(s => String(s.entity_id));
    let orders = [];
    const info = new Map(); // entity_id -> {owner, claim, nickname, loc, hidden}
    if (ids.length) {
      const ot = await c.sub(ids.map(id => `SELECT * FROM trade_order_state WHERE shop_entity_id = ${id}`));
      orders = (ot.trade_order_state || []).map(o => ({
        shop: String(o.shop_entity_id),
        stock: Number(o.remaining_stock),
        offer: decodeStacks(o.offer_items),
        required: decodeStacks(o.required_items),
      }));
      const jt = await c.sub([
        ...ids.map(id => `SELECT * FROM building_state WHERE entity_id = ${id}`),
        ...ids.map(id => `SELECT * FROM building_nickname_state WHERE entity_id = ${id}`),
        ...ids.map(id => `SELECT * FROM deployable_state_v2 WHERE entity_id = ${id}`),
        ...ids.map(id => `SELECT * FROM location_state WHERE entity_id = ${id}`),
      ]);
      const ownerIds = new Set(), claimIds = new Set();
      for (const b of jt.building_state || []) {
        const e = info.get(String(b.entity_id)) || {};
        e.ownerId = String(b.constructed_by_player_entity_id);
        e.claimId = String(b.claim_entity_id);
        info.set(String(b.entity_id), e);
        ownerIds.add(e.ownerId); claimIds.add(e.claimId);
      }
      for (const n of jt.building_nickname_state || []) {
        const e = info.get(String(n.entity_id)) || {};
        e.nickname = n.nickname;
        info.set(String(n.entity_id), e);
      }
      for (const d of jt.deployable_state_v2 || []) {
        const e = info.get(String(d.entity_id)) || {};
        e.ownerId = String(d.owner_id);
        e.claimId = String(d.claim_entity_id);
        e.nickname = d.nickname;
        e.hidden = !!d.hidden;
        info.set(String(d.entity_id), e);
        ownerIds.add(e.ownerId); claimIds.add(e.claimId);
      }
      for (const l of jt.location_state || []) {
        const e = info.get(String(l.entity_id)) || {};
        e.loc = { x: Number(l.x), z: Number(l.z), dimension: Number(l.dimension) };
        info.set(String(l.entity_id), e);
      }
      const nt = await c.sub([
        ...[...ownerIds].filter(x => x && x !== "0").map(id => `SELECT * FROM player_username_state WHERE entity_id = ${id}`),
        ...[...claimIds].filter(x => x && x !== "0").map(id => `SELECT * FROM claim_state WHERE entity_id = ${id}`),
      ]);
      const names = {}, claimNames = {};
      for (const r of nt.player_username_state || []) names[String(r.entity_id)] = r.username;
      for (const r of nt.claim_state || []) claimNames[String(r.entity_id)] = r.name;
      for (const e of info.values()) {
        e.owner = names[e.ownerId] || "—";
        e.claim = claimNames[e.claimId] || "—";
      }
    }
    return { stalls: info, orders, ts: Date.now() };
  } finally { c.close(); }
}

/* 回傳 {data, source}；source: "cache"（未過期快取）/ "fetch"（剛抓）/
   "stale"（抓取失敗、降級用過期快取）。失敗結果不寫入快取。 */
async function loadStallRegion(rg, force = false) {
  const now = Date.now();
  const mem = stallCache.get(rg.id);
  if (!force && mem && now - mem.ts < STALL_TTL) return { data: mem, source: "cache" };
  const stored = mem ? null : await idbGet(rg.id);
  const cached = mem || (stored ? deserializeRegion(stored) : null);
  if (!force && cached && now - cached.ts < STALL_TTL) {
    stallCache.set(rg.id, cached);
    return { data: cached, source: "cache" };
  }
  try {
    const data = await fetchStallRegion(rg);
    stallCache.set(rg.id, data);
    idbPut(rg.id, serializeRegion(data));   // 不 await，寫入失敗不影響查詢
    return { data, source: "fetch" };
  } catch (e) {
    if (cached) return { data: cached, source: "stale" };
    throw e;
  }
}

async function queryStall(it, force = false) {
  const sell = [], buy = [], failed = [], meta = [];
  let done = 0;
  await Promise.all(REGIONS.map(async (rg, i) => {
    await sleep(i * 300);
    try {
      const { data, source } = await loadStallRegion(rg, force);
      const { stalls, orders } = data;
      meta.push({ region: rg.name, ts: data.ts, source });
      for (const o of orders) {
        const info = stalls.get(o.shop) || {};
        const base = {
          region: rg.id, regionName: rg.name,
          owner: info.owner || "—", claim: info.claim || "—",
          nickname: info.nickname || "",
          hidden: !!info.hidden,
          coord: info.loc ? (info.loc.dimension === 1
            ? `N ${fmt(Math.round(info.loc.z / 3))} E ${fmt(Math.round(info.loc.x / 3))}` : "室內") : "—",
          stock: o.stock,
        };
        const offerHit = o.offer.find(s => s.id === it.id && s.type === it.t);
        const reqHit = o.required.find(s => s.id === it.id && s.type === it.t);
        const coinReq = o.required.find(s => s.id === HEX_COIN && s.type === 0);
        const coinOffer = o.offer.find(s => s.id === HEX_COIN && s.type === 0);
        if (offerHit) {
          sell.push({
            ...base,
            unitPrice: coinReq ? coinReq.qty / offerHit.qty : null,
            exchange: o.required.length
              ? o.required.map(s => stackLabel(s.id, s.type, s.qty)).join(" + ")
              : `<span class="donate">捐贈（免費）</span>`,
            offerQty: offerHit.qty,
          });
        }
        if (reqHit) {
          buy.push({
            ...base,
            unitPrice: coinOffer ? coinOffer.qty / reqHit.qty : null,
            exchange: o.offer.length
              ? o.offer.map(s => stackLabel(s.id, s.type, s.qty)).join(" + ")
              : `<span class="donate">捐贈（免費）</span>`,
            offerQty: reqHit.qty,
          });
        }
      }
    } catch (e) { failed.push(rg.name); }
    finally { done++; setStatus(`攤位查詢中… ${done}/${REGIONS.length} 區`); }
  }));
  const byPrice = (a, b) => (a.unitPrice ?? Infinity) - (b.unitPrice ?? Infinity);
  sell.sort(byPrice); buy.sort((a, b) => (b.unitPrice ?? -1) - (a.unitPrice ?? -1));
  return { sell, buy, failed, meta };
}

function stallStatusText(d) {
  const age = ts => {
    const m = Math.floor((Date.now() - ts) / 60000);
    return m < 1 ? "不到 1 分鐘前" : `${m} 分鐘前`;
  };
  const parts = [];
  if (d.meta.length) {
    const oldest = Math.min(...d.meta.map(m => m.ts));
    const stale = d.meta.filter(m => m.source === "stale");
    const fetched = d.meta.filter(m => m.source === "fetch").length;
    if (stale.length) parts.push(`攤位資料：${stale.map(m => m.region).join("、")} 區更新失敗，顯示舊快取（${age(Math.min(...stale.map(m => m.ts)))}）`);
    else if (fetched === d.meta.length) parts.push("攤位資料：剛更新");
    else if (fetched === 0) parts.push(`攤位資料：快取（${age(oldest)}）`);
    else parts.push(`攤位資料：部分更新、部分快取（最舊 ${age(oldest)}）`);
  }
  if (d.failed.length) parts.push(`${d.failed.join("、")} 區連線失敗，結果可能不完整`);
  return parts.join("；") + "。";
}

/* ---------- 表格渲染（可排序） ---------- */
function renderTable(tableId, cols, rows) {
  const tbl = $(tableId);
  const st = sortState[tableId];
  let data = rows.slice();
  if (st) {
    const col = cols.find(c => c.key === st.key);
    if (col) data.sort((a, b) => {
      const va = a[st.key], vb = b[st.key];
      if (va == null && vb == null) return 0;
      if (va == null) return 1;
      if (vb == null) return -1;
      return (typeof va === "number" ? va - vb : String(va).localeCompare(String(vb))) * st.dir;
    });
  }
  const head = cols.map(c =>
    `<th data-key="${c.key}" class="${c.num ? "num" : ""}">${c.label}${st && st.key === c.key ? (st.dir > 0 ? " ▲" : " ▼") : ""}</th>`).join("");
  const body = data.length
    ? data.map(r => "<tr>" + cols.map(c => `<td class="${c.num ? "num" : ""}">${c.render ? c.render(r) : esc(r[c.key] ?? "—")}</td>`).join("") + "</tr>").join("")
    : `<tr><td colspan="${cols.length}">無資料</td></tr>`;
  tbl.innerHTML = `<thead><tr>${head}</tr></thead><tbody>${body}</tbody>`;
  tbl.querySelectorAll("th").forEach(th => th.onclick = () => {
    const key = th.dataset.key;
    const cur = sortState[tableId];
    sortState[tableId] = { key, dir: cur && cur.key === key ? -cur.dir : 1 };
    renderTable(tableId, cols, rows);
  });
}

const inRegions = rows => rows.filter(r => regionOn.has(r.region));

function renderMarket() {
  if (!marketData) return;
  const sell = inRegions(marketData.sell), buy = inRegions(marketData.buy);
  const bestSell = sell.length ? Math.min(...sell.map(r => r.price)) : null;
  const bestBuy = buy.length ? Math.max(...buy.map(r => r.price)) : null;
  $("market-summary").innerHTML = [
    ["最低賣價", fmtPrice(bestSell)],
    ["最高買價", fmtPrice(bestBuy)],
    ["價差", bestSell != null && bestBuy != null ? fmtPrice(bestSell - bestBuy) : "—"],
    ["賣單總量", fmt(sell.reduce((s, r) => s + r.qty, 0))],
    ["買單總量", fmt(buy.reduce((s, r) => s + r.qty, 0))],
  ].map(([k, v]) => `<div class="card"><div class="k">${k}</div><div class="v">${v}</div></div>`).join("");
  const cols = [
    { key: "price", label: "單價", num: true, render: r => fmtPrice(r.price) },
    { key: "qty", label: "數量", num: true, render: r => fmt(r.qty) },
    { key: "regionName", label: "區域" },
    { key: "claim", label: "領地" },
    { key: "seller", label: "玩家" },
    { key: "ts", label: "掛單時間", render: r => r.ts ? new Date(r.ts).toLocaleString("zh-Hant") : "—" },
  ];
  if (!sortState["sell-table"]) sortState["sell-table"] = { key: "price", dir: 1 };
  if (!sortState["buy-table"]) sortState["buy-table"] = { key: "price", dir: -1 };
  renderTable("sell-table", cols, sell);
  renderTable("buy-table", cols, buy);
  const pkgRows = [
    ...inRegions(marketData.pkgSell).map(r => ({ ...r, side: "賣" })),
    ...inRegions(marketData.pkgBuy).map(r => ({ ...r, side: "買" })),
  ];
  $("pkg-section").hidden = !marketData.pkg;
  if (marketData.pkg) {
    renderTable("pkg-table", [
      { key: "side", label: "買/賣" },
      { key: "price", label: `貨包價（×${marketData.pkg.ratio}）`, num: true, render: r => fmtPrice(r.price) },
      { key: "unitPrice", label: "換算單價", num: true, render: r => fmtPrice(r.unitPrice) },
      { key: "qty", label: "貨包數量", num: true, render: r => fmt(r.qty) },
      { key: "regionName", label: "區域" },
      { key: "claim", label: "領地" },
      { key: "seller", label: "玩家" },
    ], pkgRows);
  }
}

function renderStall() {
  if (!stallData) return;
  const sell = inRegions(stallData.sell), buy = inRegions(stallData.buy);
  const coinSell = sell.filter(r => r.unitPrice != null);
  const coinBuy = buy.filter(r => r.unitPrice != null);
  $("stall-summary").innerHTML = [
    ["攤位最低單價", coinSell.length ? fmtPrice(Math.min(...coinSell.map(r => r.unitPrice))) : "—"],
    ["攤位最高收購單價", coinBuy.length ? fmtPrice(Math.max(...coinBuy.map(r => r.unitPrice))) : "—"],
    ["賣出訂單", fmt(sell.length)],
    ["收購訂單", fmt(buy.length)],
  ].map(([k, v]) => `<div class="card"><div class="k">${k}</div><div class="v">${v}</div></div>`).join("");
  const cols = [
    { key: "unitPrice", label: "單價（Hex幣）", num: true, render: r => fmtPrice(r.unitPrice) },
    { key: "exchange", label: "交換內容", render: r => r.exchange },
    { key: "offerQty", label: "每組數量", num: true, render: r => fmt(r.offerQty) },
    { key: "stock", label: "訂單庫存", num: true, render: r => r.stock >= INFINITE ? "∞" : fmt(r.stock) },
    { key: "regionName", label: "區域" },
    { key: "claim", label: "領地" },
    { key: "owner", label: "攤主" },
    { key: "nickname", label: "攤位名", render: r => esc(r.nickname || "—") + (r.hidden ? "（收起）" : "") },
    { key: "coord", label: "座標" },
  ];
  renderTable("stall-sell-table", cols, sell);
  renderTable("stall-buy-table", cols, buy);
}

/* ---------- 流程 ---------- */
async function runQuery(forceStall = false) {
  if (!selected) return;
  if (activeTab === "market") {
    if (!marketData) {
      setStatus("市集查詢中…");
      marketData = await queryMarket(selected);
      setStatus(marketData.failed.length
        ? `完成，但 ${marketData.failed.join("、")} 區連線失敗，結果可能不完整。`
        : "市集查詢完成（9 區）。");
    }
    renderMarket();
  } else {
    if (!stallData || forceStall) {
      setStatus(forceStall ? "攤位資料重新整理中…" : "攤位查詢中…");
      stallData = await queryStall(selected, forceStall);
      setStatus(stallStatusText(stallData));
    }
    renderStall();
  }
}

function switchTab(tab) {
  activeTab = tab;
  $("tab-market").classList.toggle("active", tab === "market");
  $("tab-stall").classList.toggle("active", tab === "stall");
  $("view-market").hidden = tab !== "market";
  $("view-stall").hidden = tab !== "stall";
  $("refresh-stall").hidden = tab !== "stall";
  runQuery();
}

function buildRegionFilter() {
  $("region-filter").innerHTML = REGIONS.map(rg =>
    `<label><input type="checkbox" data-region="${rg.id}" checked> ${rg.name}（R${rg.id}）</label>`).join("");
  $("region-filter").querySelectorAll("input").forEach(cb => cb.onchange = () => {
    const id = Number(cb.dataset.region);
    if (cb.checked) regionOn.add(id); else regionOn.delete(id);
    renderMarket(); renderStall();
  });
}

(async () => {
  buildRegionFilter();
  $("q").addEventListener("input", onSearchInput);
  document.addEventListener("click", e => {
    if (!e.target.closest(".searchbar")) $("suggest").hidden = true;
  });
  $("tab-market").onclick = () => switchTab("market");
  $("tab-stall").onclick = () => switchTab("stall");
  $("refresh-stall").onclick = () => { if (selected) runQuery(true); };
  setStatus("道具索引載入中…");
  await loadIndex();
  setStatus("輸入道具名稱開始查詢。");
  const params = new URLSearchParams(location.search);
  const id = params.get("item");
  if (id) {
    const it = itemByKey.get((params.get("type") === "cargo" ? 1 : 0) + ":" + id);
    if (it) selectItem(it, false);
  }
  window.addEventListener("popstate", () => {
    const p = new URLSearchParams(location.search);
    const pid = p.get("item");
    if (pid) {
      const it = itemByKey.get((p.get("type") === "cargo" ? 1 : 0) + ":" + pid);
      if (it && (!selected || it.id !== selected.id || it.t !== selected.t)) selectItem(it, false);
    }
  });
})();
