/* 可接管領地 — 瀏覽器直連社群 relay（relay.bitcraftsync.app）唯讀公開資料表。
   每區查詢策略（比照市集攤位頁：stagger 連線、IndexedDB 快取 5 分鐘）：
   1. claim_state WHERE neutral=false ＋ claim_local_state WHERE supplies>0 AND supplies<上限
      ＋ signed_in_player_state ＋ claim_recruitment_state（招募單＝開放加入；
      開放加入且 supplies 低於成員 24h 門檻者，外人加入後可直接接管）。
   2. 候選（歸零倒數 <72h 或已達成員門檻）與 supplies 未知者（≤0 或 ≥上限）
      逐筆查 claim_member_state / claim_tech_state，owner 名字查 player_username_state；
      supplies 未知者另逐筆補查 claim_local_state 以分辨歸零 vs 充足。
   3. tier 對照 claim_tech_desc 靜態表只抓一次（快取 24 小時）。
   「成員無人在線」= 成員 ∩ 九區 signed_in 聯集為空（成員在任一區上線都算在線）。
   判定邏輯在 claim-core.js（純函式，node 測試共用）。 */
"use strict";

const Core = window.ClaimCore;
const HOST = "relay.bitcraftsync.app";
const REGIONS = [
  { id: 7, name: "Talora" }, { id: 8, name: "Ossura" }, { id: 9, name: "Serek" },
  { id: 12, name: "Dalen" }, { id: 13, name: "Hexalis" }, { id: 14, name: "Evara" },
  { id: 17, name: "Morven" }, { id: 18, name: "Keldan" }, { id: 19, name: "Veska" },
];
const SUPPLIES_CAP = 100000; // 涵蓋維護費 < 約 1,388/h 領地的 72h 窗口
const CACHE_TTL = 5 * 60 * 1000;
const TECH_DESC_TTL = 24 * 60 * 60 * 1000;

let regionOn = new Set(REGIONS.map(r => r.id));
let regionCache = new Map();   // regionId -> entry {ts, claims, locals, signedIn, members, learned, ownerNames}
let allRows = [];              // 已併入成員/在線/tier 的候選列（未篩選）
let loadMeta = null;           // {failed:[], meta:[{region, ts, source}]}
let tierByTechId = null;       // claim_tech_desc id -> tier
let myMemberships = null;      // Map `${region}:${claimId}` -> level，或 null（未查詢）
let loading = false;

const $ = id => document.getElementById(id);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmt = n => n == null || !isFinite(n) ? "—" : Number(n).toLocaleString("zh-Hant");
const fmtMaint = n => n == null || !isFinite(n) ? "—" : (Math.round(n * 100) / 100).toLocaleString("zh-Hant");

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
        // 只認 InitialSubscription 為訂閱回應；已訂閱表的即時變更
        // （TransactionUpdate）會穿插進來，不可誤認為下一筆訂閱的結果
        // （2027-01-02 實查：誤認會造成整批成員/tier 資料錯位或遺失）。
        if (m.SubscriptionError) {
          const w = this.waiters.shift();
          if (w) w.reject(new Error("subscription error"));
          return;
        }
        if (!m.InitialSubscription) return;
        const w = this.waiters.shift();
        if (w) w.resolve(m);
      };
    });
  }
  sub(queries, timeout = 90000) {
    return new Promise((resolve, reject) => {
      const to = setTimeout(() => reject(new Error("subscribe timeout")), timeout);
      this.waiters.push({
        resolve: m => {
          clearTimeout(to);
          const tables = {};
          const dbu = m.InitialSubscription?.database_update;
          if (dbu) for (const t of dbu.tables || []) {
            const rows = [];
            for (const u of t.updates || []) for (const r of u.inserts || []) rows.push(parseRow(r));
            tables[t.table_name] = (tables[t.table_name] || []).concat(rows);
          }
          resolve(tables);
        },
        reject: e => { clearTimeout(to); reject(e); },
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

/* ---------- 快取（IndexedDB，以區域為單位，TTL 5 分鐘；比照攤位頁） ---------- */
let idbPromise = null;
function idb() {
  if (!idbPromise) {
    idbPromise = new Promise((resolve, reject) => {
      if (!window.indexedDB) return reject(new Error("no indexedDB"));
      const req = indexedDB.open("bitcraft-claim-takeover", 1);
      req.onupgradeneeded = () => req.result.createObjectStore("claim-regions");
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    }).catch(() => null);   // 無 IDB（隱私模式等）時退回純記憶體快取
  }
  return idbPromise;
}
async function idbGet(key) {
  const db = await idb();
  if (!db) return null;
  return new Promise(resolve => {
    const req = db.transaction("claim-regions").objectStore("claim-regions").get(key);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => resolve(null);
  });
}
async function idbPut(key, entry) {
  const db = await idb();
  if (!db) return;
  return new Promise(resolve => {
    const req = db.transaction("claim-regions", "readwrite").objectStore("claim-regions").put(entry, key);
    req.onsuccess = () => resolve();
    req.onerror = () => resolve();
  });
}

/* ---------- tier 對照表（靜態，只抓一次） ---------- */
let techDescPromise = null;
async function loadTechDescFromCache() {
  const stored = await idbGet("tech-desc");
  if (stored && Date.now() - stored.ts < TECH_DESC_TTL) tierByTechId = stored.tierById;
}
function ensureTechDesc(conn) {
  if (tierByTechId) return Promise.resolve();
  if (!techDescPromise) {
    techDescPromise = (async () => {
      const t = await conn.sub(["SELECT * FROM claim_tech_desc"]);
      const map = {};
      for (const d of t.claim_tech_desc || []) map[String(d.id)] = Number(d.tier);
      if (Object.keys(map).length) {
        tierByTechId = map;
        idbPut("tech-desc", { ts: Date.now(), tierById: map });
      } else {
        techDescPromise = null; // 空結果視同失敗，讓下一區重試
      }
    })().catch(() => { techDescPromise = null; }); // 失敗讓下一區重試；tier 顯示 —
  }
  return techDescPromise;
}

/* ---------- 單區抓取 ---------- */
async function fetchRegion(rg) {
  const c = await connectRetry(rg.id);
  try {
    const t = await c.sub([
      "SELECT * FROM claim_state WHERE neutral = false",
      `SELECT * FROM claim_local_state WHERE supplies > 0 AND supplies < ${SUPPLIES_CAP}`,
      "SELECT * FROM signed_in_player_state",
      "SELECT * FROM claim_recruitment_state",
    ]);
    const recruitment = {};
    for (const o of t.claim_recruitment_state || []) {
      const key = String(o.claim_entity_id);
      (recruitment[key] = recruitment[key] || []).push(o);
    }
    const claims = t.claim_state || [];
    const locals = t.claim_local_state || [];
    const signedIn = (t.signed_in_player_state || []).map(r => String(r.entity_id));

    const first = Core.buildRows(rg, claims, locals, null, recruitment);
    const candidateIds = new Set(first.rows.map(r => r.claimId));
    const detailIds = [...new Set([...candidateIds, ...first.unknownClaimIds])];

    const members = {}, learned = {}, ownerNames = {};
    if (detailIds.length) {
      const claimById = new Map(claims.map(cl => [String(cl.entity_id), cl]));
      const ownerIds = [...new Set(detailIds
        .map(id => String(claimById.get(id)?.owner_player_entity_id || "0"))
        .filter(x => x && x !== "0"))];
      const dt = await c.sub([
        ...first.unknownClaimIds.map(id => `SELECT * FROM claim_local_state WHERE entity_id = ${id}`),
        ...detailIds.map(id => `SELECT * FROM claim_member_state WHERE claim_entity_id = ${id}`),
        ...detailIds.map(id => `SELECT * FROM claim_tech_state WHERE entity_id = ${id}`),
        ...ownerIds.map(id => `SELECT * FROM player_username_state WHERE entity_id = ${id}`),
      ]);
      for (const l of dt.claim_local_state || []) locals.push(l);
      for (const id of detailIds) members[id] = [];
      for (const m of dt.claim_member_state || []) {
        const key = String(m.claim_entity_id);
        if (members[key]) members[key].push(m);
      }
      for (const s of dt.claim_tech_state || []) learned[String(s.entity_id)] = s.learned || [];
      for (const u of dt.player_username_state || []) ownerNames[String(u.entity_id)] = u.username;
    }
    await ensureTechDesc(c);
    return { ts: Date.now(), claims, locals, signedIn, members, learned, ownerNames, recruitment };
  } finally { c.close(); }
}

/* 回傳 {data, source}；source: "cache" / "fetch" / "stale"（抓取失敗降級舊快取） */
async function loadRegion(rg, force = false) {
  const now = Date.now();
  const mem = regionCache.get(rg.id);
  if (!force && mem && mem.recruitment && now - mem.ts < CACHE_TTL) return { data: mem, source: "cache" };
  const stored = mem ? null : await idbGet(rg.id);
  let cached = mem || stored;
  if (cached && !cached.recruitment) cached = null; // 舊版快取無招募單資料，強制重抓
  if (!force && cached && now - cached.ts < CACHE_TTL) {
    regionCache.set(rg.id, cached);
    return { data: cached, source: "cache" };
  }
  try {
    const data = await fetchRegion(rg);
    regionCache.set(rg.id, data);
    idbPut(rg.id, data);
    return { data, source: "fetch" };
  } catch (e) {
    if (cached) return { data: cached, source: "stale" };
    throw e;
  }
}

async function loadAll(force = false) {
  if (loading) return;
  loading = true;
  $("refresh").disabled = true;
  setStatus(force ? "重新整理中…" : "載入中…");
  const failed = [], meta = [], entries = new Map();
  let done = 0;
  await Promise.all(REGIONS.map(async (rg, i) => {
    await sleep(i * 300);
    try {
      const { data, source } = await loadRegion(rg, force);
      entries.set(rg.id, data);
      meta.push({ region: rg.name, ts: data.ts, source });
    } catch (e) { failed.push(rg.name); }
    finally { done++; setStatus(`載入中… ${done}/${REGIONS.length} 區`); }
  }));

  // 九區在線聯集（失敗區缺席 → 在線數可能低估，狀態列會標示不完整）
  const signedInUnion = new Set();
  for (const e of entries.values()) for (const id of e.signedIn) signedInUnion.add(id);

  const rows = [];
  for (const rg of REGIONS) {
    const e = entries.get(rg.id);
    if (!e) continue;
    const built = Core.buildRows(rg, e.claims, e.locals, e.members, e.recruitment);
    const applied = Core.applyMembers(built.rows, e.members, signedInUnion);
    for (const r of applied) {
      r.dataTs = e.ts;
      r.tier = Core.tierFromLearned(e.learned[r.claimId], tierByTechId);
      if (!r.ownerName) r.ownerName = e.ownerNames[r.ownerId] || null;
      rows.push(r);
    }
  }
  allRows = rows;
  loadMeta = { failed, meta };
  loading = false;
  $("refresh").disabled = false;
  setStatus(statusText());
  render();
}

function statusText() {
  if (!loadMeta) return "";
  const age = ts => {
    const m = Math.floor((Date.now() - ts) / 60000);
    return m < 1 ? "不到 1 分鐘前" : `${m} 分鐘前`;
  };
  const parts = [];
  const { failed, meta } = loadMeta;
  if (meta.length) {
    const oldest = Math.min(...meta.map(m => m.ts));
    const stale = meta.filter(m => m.source === "stale");
    const fetched = meta.filter(m => m.source === "fetch").length;
    if (stale.length) parts.push(`資料：${stale.map(m => m.region).join("、")} 區更新失敗，顯示舊快取（${age(Math.min(...stale.map(m => m.ts)))}）`);
    else if (fetched === meta.length) parts.push("資料：剛更新");
    else if (fetched === 0) parts.push(`資料：快取（${age(oldest)}）`);
    else parts.push(`資料：部分更新、部分快取（最舊 ${age(oldest)}）`);
  }
  if (failed.length) parts.push(`${failed.join("、")} 區連線失敗，結果可能不完整（在線判定亦可能低估）`);
  return parts.join("；") + "。";
}

function setStatus(s) { $("status").textContent = s; }

/* ---------- 個人化標記 ---------- */
async function lookupMe() {
  const raw = $("me").value.trim();
  const st = $("me-status");
  if (!raw) { myMemberships = null; st.textContent = ""; render(); return; }
  const isId = /^\d{1,20}$/.test(raw);
  if (!isId && /['";\\]/.test(raw)) { st.textContent = "角色名不可含引號或分號。"; return; }
  $("me-btn").disabled = true;
  st.textContent = "查詢你的成員身分中…";
  const where = isId
    ? `player_entity_id = ${raw}`
    : `user_name = '${raw.replace(/'/g, "''")}'`;
  const found = new Map();
  const failed = [];
  await Promise.all(REGIONS.map(async (rg, i) => {
    await sleep(i * 300);
    let c;
    try {
      c = await connectRetry(rg.id);
      const t = await c.sub([`SELECT * FROM claim_member_state WHERE ${where}`]);
      for (const m of t.claim_member_state || []) {
        found.set(`${rg.id}:${m.claim_entity_id}`, Core.memberLevel(m));
      }
    } catch (e) { failed.push(rg.name); }
    finally { if (c) c.close(); }
  }));
  $("me-btn").disabled = false;
  myMemberships = found;
  try { localStorage.setItem("claim-takeover-me", raw); } catch { }
  st.textContent = found.size
    ? `你是 ${found.size} 個領地的成員，列表已標記你可接管者。` +
      (failed.length ? `（${failed.join("、")} 區查詢失敗，可能漏標）` : "")
    : "查不到此角色的領地成員身分（名字可能有誤，或非任何領地成員）。" +
      (failed.length ? `（${failed.join("、")} 區查詢失敗）` : "");
  render();
}

/* ---------- 渲染 ---------- */
function recruitText(r) {
  if (!r.recruit) return "";
  const { requiredSkillId, requiredSkillLevel, totalStock } = r.recruit;
  const req = requiredSkillId === 1 && requiredSkillLevel <= 1
    ? "無技能門檻"
    : `${Core.SKILL_NAMES[requiredSkillId] || "技能" + requiredSkillId} ${requiredSkillLevel} 級`;
  return `開放加入（招募名額 ${totalStock}，${req}）`;
}

function statusBadge(r) {
  let badge, sub;
  if (r.layer === "outsider") {
    badge = `<span class="badge b-outsider">外人可接管</span>`;
    sub = r.supplies <= 0 ? "補給已歸零" : "零成員";
  } else if (r.layer === "open-join") {
    badge = `<span class="badge b-open-join">開放加入可接管</span>`;
    sub = "先加入成為成員後接管";
  } else if (r.layer === "member") {
    const label = Core.LEVEL_LABEL[r.takeoverLevel];
    badge = `<span class="badge b-member">${esc(label)} 可接管</span>`;
    sub = "需為該領地成員";
  } else {
    badge = `<span class="badge b-countdown">倒數中</span>`;
    sub = r.openJoin ? "達 24h 門檻後可加入接管" : "歸零後外人可接管";
  }
  if (r.recruit) sub += `<span class="sub">${esc(recruitText(r))}</span>`;
  if (myMemberships) {
    const level = myMemberships.get(`${r.region}:${r.claimId}`);
    if (Core.canTake(r, level || null)) {
      sub += ` <span class="mine">★ 你可接管</span>`;
    } else if (level) {
      sub += ` <span class="mine">你是${esc(Core.LEVEL_LABEL[level])}，門檻未到</span>`;
    }
  }
  return `${badge}<span class="sub">${sub}</span>`;
}

function countdownCell(r) {
  const main = Core.formatCountdown(r.hoursLeft);
  if (!(r.hoursLeft > 0) || !isFinite(r.hoursLeft)) return esc(main);
  const fmtAt = hours => new Date((r.dataTs || Date.now()) + hours * 3600000)
    .toLocaleString("zh-Hant", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });
  let out = `${esc(main)}<span class="sub">約 ${esc(fmtAt(r.hoursLeft))} 歸零</span>`;
  if (r.openJoin && r.hoursToMember != null && r.hoursToMember < r.hoursLeft) {
    out += r.hoursToMember <= 0
      ? `<span class="sub mine">現在加入即可接管</span>`
      : `<span class="sub mine">約 ${esc(fmtAt(r.hoursToMember))} 可加入接管（24h 門檻，${esc(Core.formatCountdown(r.hoursToMember))}後）</span>`;
  }
  return out;
}


/* BitJita 地圖：hash 格式 #zoom/N/E&sel=claim:<id>（前端 applyHash 解析；
   N/E 為遊戲大格座標，與本頁 totem 座標一致）。embed=1 為嵌入模式。
   pid=<entity> 會追蹤並置中到該玩家，故僅在勾選追蹤時加入。 */
const YOMU_ID = "576460752780647163";
let mapCurrent = null;
function mapUrl(r, embed) {
  if (!r || !r.coord || r.coord.dimension !== 1) return null;
  let hash = `4.5/${r.coord.n}/${r.coord.e}&sel=claim:${r.claimId}`;
  if ($("map-track-me")?.checked) hash += `&pid=${YOMU_ID}`;
  return `https://bitjita.com/map${embed ? "?embed=1" : ""}#${hash}`;
}
function showOnMap(r) {
  const url = mapUrl(r, true);
  if (!url) return;
  mapCurrent = r;
  $("map-frame").src = url;
  $("map-open").href = mapUrl(r, false);
  $("map-title").textContent = `${r.name || "（未命名）"}（${r.regionName} R${r.region}，E ${fmt(r.coord.e)} / N ${fmt(r.coord.n)}）`;
}
function claimLink(r, text) {
  const url = mapUrl(r, false);
  if (!url) return esc(text);
  return `<a class="claim-link" href="${esc(url)}" data-map-region="${r.region}" data-map-claim="${esc(r.claimId)}" title="在右側地圖置中顯示">${esc(text)}</a>` +
    `<a class="claim-ext" href="${esc(url)}" target="_blank" rel="noopener" title="在 BitJita 地圖新分頁開啟">↗</a>`;
}

const COLS = [
  { label: "領地", render: r => claimLink(r, r.name || "（未命名）") },
  { label: "區域", render: r => `${esc(r.regionName)}<span class="sub">R${r.region}</span>` },
  {
    label: "座標（totem）",
    render: r => !r.coord ? "—"
      : r.coord.dimension === 1 ? claimLink(r, `E ${fmt(r.coord.e)} / N ${fmt(r.coord.n)}`)
      : `dimension ${r.coord.dimension}`,
  },
  { label: "Tier", num: true, render: r => r.tier != null ? `T${r.tier}` : "—" },
  { label: "supplies", num: true, render: r => fmt(r.supplies) },
  { label: "維護費/h", num: true, render: r => fmtMaint(r.maintenance) },
  { label: "歸零倒數", num: true, render: countdownCell },
  { label: "可接管狀態", render: statusBadge },
  { label: "成員數", num: true, render: r => fmt(r.memberCount) },
  {
    label: "成員在線", num: true,
    render: r => r.onlineCount == null ? "—"
      : r.onlineCount === 0 ? `<span class="badge b-online-none">0</span>`
      : `<span class="badge b-online-some">${r.onlineCount}</span>`,
  },
  { label: "金庫", num: true, render: r => fmt(r.treasury) },
  {
    label: "Owner",
    render: r => r.ownerName ? esc(r.ownerName)
      : r.ownerId && r.ownerId !== "0" ? `<span title="entity ${esc(r.ownerId)}">…${esc(r.ownerId.slice(-6))}</span>`
      : "—",
  },
];

function renderTable(tableId, rows, emptyText) {
  const tbl = $(tableId);
  const head = COLS.map(c => `<th class="${c.num ? "num" : ""}">${c.label}</th>`).join("");
  const body = rows.length
    ? rows.map(r => "<tr>" + COLS.map(c => `<td class="${c.num ? "num" : ""}">${c.render(r)}</td>`).join("") + "</tr>").join("")
    : `<tr><td class="empty" colspan="${COLS.length}">${esc(emptyText)}</td></tr>`;
  tbl.innerHTML = `<thead><tr>${head}</tr></thead><tbody>${body}</tbody>`;
}

function render() {
  const filtered = Core.filterRows(allRows, {
    regions: regionOn,
    query: $("q").value,
    onlyNoOnline: $("only-no-online").checked,
    sort: $("sort").value,
  });
  const outsider = filtered.filter(r => r.layer === "outsider");
  const openJoin = filtered.filter(r => r.layer === "open-join");
  const countdown = filtered.filter(r => r.layer === "countdown" || r.layer === "member");
  const member = filtered.filter(r => r.layer === "member" || r.layer === "open-join");
  const under24 = filtered.filter(r => r.actionableHours < 24 && r.layer !== "outsider");
  $("summary").innerHTML = [
    ["外人可接管", fmt(outsider.length)],
    ["開放加入可接管", fmt(openJoin.length)],
    ["可行動 < 24 小時", fmt(under24.length)],
    ["倒數 < 72 小時", fmt(countdown.length + openJoin.length)],
    ["成員門檻內", fmt(member.length)],
  ].map(([k, v]) => `<div class="card"><div class="k">${k}（依目前篩選）</div><div class="v">${v}</div></div>`).join("");
  renderTable("outsider-table", outsider,
    "目前沒有符合條件的外人可接管領地（歸零窗口可能極短，多數時間為 0）。");
  renderTable("open-join-table", openJoin,
    "目前沒有符合條件的開放加入可接管領地（開放加入且 supplies 已低於成員 24h 門檻）。");
  renderTable("countdown-table", countdown, "目前沒有符合條件的即將歸零領地。");
  renderTable("member-table", member, "目前沒有符合條件的成員門檻內領地。");
}

function buildRegionFilter() {
  $("region-filter").innerHTML = REGIONS.map(rg =>
    `<label><input type="checkbox" data-region="${rg.id}" checked> ${rg.name}（R${rg.id}）</label>`).join("");
  $("region-filter").querySelectorAll("input").forEach(cb => cb.onchange = () => {
    const id = Number(cb.dataset.region);
    if (cb.checked) regionOn.add(id); else regionOn.delete(id);
    render();
  });
}

(async () => {
  buildRegionFilter();
  $("q").addEventListener("input", render);
  $("only-no-online").addEventListener("change", render);
  $("sort").addEventListener("change", render);
  $("refresh").onclick = () => loadAll(true);
  document.addEventListener("click", e => {
    const a = e.target.closest?.("a.claim-link");
    if (!a || e.ctrlKey || e.metaKey || e.shiftKey || e.button !== 0) return;
    const r = allRows.find(x => x.region === Number(a.dataset.mapRegion) && x.claimId === a.dataset.mapClaim);
    if (!r) return;
    e.preventDefault();
    showOnMap(r);
    if (window.innerWidth <= 1100) $("map-panel").scrollIntoView({ behavior: "smooth" });
  });
  $("map-track-me").addEventListener("change", () => { if (mapCurrent) showOnMap(mapCurrent); });
  $("me-btn").onclick = lookupMe;
  $("me").addEventListener("keydown", e => { if (e.key === "Enter") lookupMe(); });
  try {
    const saved = localStorage.getItem("claim-takeover-me");
    if (saved) $("me").value = saved;
  } catch { }
  await loadTechDescFromCache();
  await loadAll(false);
  if ($("me").value.trim()) lookupMe();
})();
