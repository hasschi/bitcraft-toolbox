/* 地城貢獻追蹤 — 瀏覽器直連社群 relay（relay.bitcraftsync.app）的唯讀公開資料。
   只訂閱公開資料表：contribution_state / enemy_state / health_state /
   player_username_state / contribution_loot_desc / enemy_desc。
   不碰遊戲客戶端、不需要登入、不安裝任何東西。 */
"use strict";

const HOST = "relay.bitcraftsync.app";
const HP_MAX_PLAYERS = 20;

/* entity_id 超過 JS 安全整數範圍，parse 前先把 16 位以上整數轉成字串 */
function parseRow(raw) {
  if (typeof raw !== "string") return raw;
  return JSON.parse(raw.replace(/([:\[,])(\d{16,})(?=[,\]}])/g, '$1"$2"'));
}
function normId(v) {
  if (v === null || v === undefined) return null;
  if (Array.isArray(v)) return normId(v[0]);
  if (typeof v === "object") return normId(Object.values(v)[0]);
  return String(v);
}
function fmt(n) {
  if (n === null || n === undefined || Number.isNaN(n)) return "-";
  return Number.isInteger(n) ? String(n) : String(Math.round(n * 10) / 10);
}

/* ---------------- 追蹤核心（純資料處理，可離線測試） ---------------- */
class TrackerCore {
  constructor(playerId, playerName) {
    this.playerId = String(playerId);
    this.enemies = new Map();      // enemy_type -> {name, tier, maxHealth}
    this.tiers = new Map();        // enemy_type_id -> [{min, weighted}] 依 min 排序
    this.names = new Map([[this.playerId, playerName]]);
    this.fights = new Map();       // contribution row id -> {enemy, value, startedAt}
    this.rivals = new Map();       // enemy id -> Map(player id -> contribution)
    this.enemyType = new Map();    // enemy id -> enemy_type | null
    this.health = new Map();       // entity id -> hp
    this.peakHp = new Map();       // entity id -> 看過的最高 hp（估計最大值）
    this.requestedNames = new Set();
    this.requestedHp = new Set();
    this.history = [];             // 已結束戰鬥的結算紀錄
    this.lastFinished = null;      // 最近一次確認擊殺/結算的紀錄
    this.lastReset = null;         // 最近一次脫戰重置（怪物未死）的紀錄
    this.goneEnemies = new Set();  // 已收到 enemy_state/health_state 刪除的敵人（死亡/despawn）
  }

  resetLive() {
    this.fights.clear(); this.rivals.clear(); this.health.clear(); this.peakHp.clear();
    this.requestedNames.clear(); this.requestedHp.clear(); this.goneEnemies.clear();
  }

  enemyIds() { return [...new Set([...this.fights.values()].map(f => f.enemy))]; }

  topRivals(enemy, n) {
    return [...(this.rivals.get(enemy) || new Map()).entries()]
      .sort((a, b) => b[1] - a[1]).slice(0, n).map(([pid]) => pid);
  }

  queries() {
    const q = [
      "SELECT * FROM contribution_loot_desc",
      "SELECT * FROM enemy_desc",
      `SELECT * FROM contribution_state WHERE player_entity_id = ${this.playerId}`,
    ];
    for (const en of this.enemyIds()) {
      q.push(`SELECT * FROM enemy_state WHERE entity_id = ${en}`);
      q.push(`SELECT * FROM health_state WHERE entity_id = ${en}`);
      q.push(`SELECT * FROM contribution_state WHERE enemy_entity_id = ${en}`);
    }
    const hpTargets = [this.playerId];
    for (const en of this.enemyIds())
      for (const pid of this.topRivals(en, HP_MAX_PLAYERS))
        if (!hpTargets.includes(pid)) hpTargets.push(pid);
    for (const pid of hpTargets.slice(0, HP_MAX_PLAYERS)) {
      this.requestedHp.add(pid);
      q.push(`SELECT * FROM health_state WHERE entity_id = ${pid}`);
    }
    for (const en of this.enemyIds())
      for (const pid of this.topRivals(en, 30))
        if (!this.names.has(pid) && !this.requestedNames.has(pid)) {
          this.requestedNames.add(pid);
          q.push(`SELECT * FROM player_username_state WHERE entity_id = ${pid}`);
        }
    return q;
  }

  /* 處理一則 relay 訊息；回傳 true 表示訂閱內容需要更新 */
  handle(msg) {
    let dbu = null;
    if (msg.InitialSubscription) dbu = msg.InitialSubscription.database_update;
    else if (msg.TransactionUpdate) {
      const st = msg.TransactionUpdate.status || {};
      if (st.Failed) return false;
      dbu = st.Committed || st.committed;
    } else return false;
    if (!dbu) return false;

    const tabs = new Map();
    for (const tbl of dbu.tables || []) {
      const slot = tabs.get(tbl.table_name) || { ins: [], del: [] };
      for (const u of tbl.updates || []) {
        for (const r of u.inserts || []) slot.ins.push(parseRow(r));
        for (const r of u.deletes || []) slot.del.push(parseRow(r));
      }
      tabs.set(tbl.table_name, slot);
    }

    if (tabs.has("contribution_loot_desc")) {
      this.tiers.clear();
      for (const r of tabs.get("contribution_loot_desc").ins) {
        const list = this.tiers.get(r.enemy_type_id) || [];
        list.push({ min: r.minimum_contribution, weighted: !!r.weighted });
        this.tiers.set(r.enemy_type_id, list);
      }
      for (const list of this.tiers.values()) list.sort((a, b) => a.min - b.min);
    }
    if (tabs.has("enemy_desc"))
      for (const r of tabs.get("enemy_desc").ins)
        this.enemies.set(r.enemy_type, { name: r.name, tier: r.tier, maxHealth: r.max_health });
    if (tabs.has("player_username_state"))
      for (const r of tabs.get("player_username_state").ins)
        if (r.username) this.names.set(normId(r.entity_id), r.username);
    if (tabs.has("health_state")) {
      for (const r of tabs.get("health_state").ins) {
        if (typeof r.health !== "number") continue;
        const id = normId(r.entity_id);
        this.health.set(id, r.health);
        this.peakHp.set(id, Math.max(this.peakHp.get(id) || 0, r.health));
      }
      // health_state 列被刪除 = 實體被 delete_entity 清除（死亡/despawn 的訊號）；
      // update 是同訊息 delete+insert，同 id 有 insert 的不算消失
      const hpIns = new Set(tabs.get("health_state").ins.map(r => normId(r.entity_id)));
      for (const r of tabs.get("health_state").del)
        if (!hpIns.has(normId(r.entity_id))) this.goneEnemies.add(normId(r.entity_id));
    }
    if (tabs.has("enemy_state")) {
      for (const r of tabs.get("enemy_state").ins) {
        const id = normId(r.entity_id);
        this.enemyType.set(id, Number(normId(r.enemy_type)));
        this.goneEnemies.delete(id);
      }
      const enIns = new Set(tabs.get("enemy_state").ins.map(r => normId(r.entity_id)));
      for (const r of tabs.get("enemy_state").del)
        if (!enIns.has(normId(r.entity_id))) this.goneEnemies.add(normId(r.entity_id));
    }
    if (tabs.has("contribution_state")) {
      const { ins, del } = tabs.get("contribution_state");
      const newIds = new Set(ins.map(r => normId(r.entity_id)));
      for (const r of ins) this.onContribution(r, false);
      for (const r of del) if (!newIds.has(normId(r.entity_id))) this.onContribution(r, true);
    }
    return true;
  }

  onContribution(r, deleted) {
    const rid = normId(r.entity_id), pid = normId(r.player_entity_id),
          en = normId(r.enemy_entity_id), val = Number(r.contribution);
    if (pid !== this.playerId) {
      if (deleted) {
        // 對手貢獻列被刪除必須移除，否則上一場分數會帶進下一場
        const board = this.rivals.get(en);
        if (board) { board.delete(pid); if (board.size === 0) this.rivals.delete(en); }
        return;
      }
      if (!this.rivals.has(en)) this.rivals.set(en, new Map());
      this.rivals.get(en).set(pid, val);
      return;
    }
    if (!deleted) {
      const prev = this.fights.get(rid);
      this.fights.set(rid, { enemy: en, value: val, startedAt: prev ? prev.startedAt : Date.now() });
    } else if (this.fights.has(rid)) {
      const fight = this.fights.get(rid);
      fight.value = val;
      // 貢獻列被刪除有兩種原因（伺服端原始碼確認）：
      // 1) 怪物死亡/despawn：roll_all 結算後 clear，同交易刪除 enemy_state/health_state
      // 2) 脫戰重置 idle_reset：怪物還活著、脫離戰鬥就 clear 全部貢獻，不結算
      // 只有確認怪物已消失或血量歸零才算最終結算；其餘（血量 >0 或未知）保守視為重置。
      const hp = this.health.get(fight.enemy);
      if (this.goneEnemies.has(fight.enemy) || (hp !== undefined && hp <= 0))
        this.finish(rid, fight);
      else
        this.resetFight(rid, fight);
    }
  }

  /* 脫戰重置：怪物未死亡，分數全清、不結算、不顯示最終排名 */
  resetFight(rid, fight) {
    this.fights.delete(rid);
    const etype = this.enemyType.get(fight.enemy);
    const info = this.enemies.get(etype) || {};
    const rows = this.boardRows(fight.enemy, fight.value);
    this.lastReset = {
      at: new Date(), enemy: info.name || `敵人 ${fight.enemy}`, tier: info.tier ?? null,
      value: fight.value, rank: rows.find(r => r.me).rank, players: rows.length,
      board: rows,
    };
    this.rivals.delete(fight.enemy);
    if (this.fights.size === 0) {
      this.health.clear(); this.peakHp.clear();
      this.requestedNames.clear(); this.requestedHp.clear();
    }
  }

  boardRows(enemy, myValue) {
    const board = new Map(this.rivals.get(enemy) || []);
    board.set(this.playerId, myValue);
    return [...board.entries()]
      .map(([pid, value]) => ({
        pid, value, me: pid === this.playerId,
        name: this.names.get(pid) || `玩家 …${pid.slice(-6)}`,
        rank: 1 + [...board.values()].filter(v => v > value).length,
        hpPct: this.hpPct(pid),
      }))
      .sort((a, b) => b.value - a.value);
  }

  hpPct(pid) {
    const hp = this.health.get(pid);
    if (hp === undefined) return null;
    if (hp <= 0) return 0;
    const mx = Math.max(this.peakHp.get(pid) || 0, hp);
    return mx > 0 ? Math.min(hp / mx, 1) : null;
  }

  tierInfo(enemyType, value) {
    const tiers = this.tiers.get(enemyType) || [];
    const fixed = tiers.filter(t => !t.weighted).map(t => t.min);
    const top = fixed.length ? fixed[fixed.length - 1] : null;
    return {
      fixed, top,
      weighted: tiers.some(t => t.weighted),
      reached: fixed.filter(m => value >= m).length,
    };
  }

  finish(rid, fight) {
    this.fights.delete(rid);
    const etype = this.enemyType.get(fight.enemy);
    const info = this.enemies.get(etype) || {};
    const rows = this.boardRows(fight.enemy, fight.value);
    const ti = this.tierInfo(etype, fight.value);
    const entry = {
      at: new Date(), enemy: info.name || `敵人 ${fight.enemy}`, tier: info.tier ?? null,
      value: fight.value, rank: rows.find(r => r.me).rank, players: rows.length,
      reached: ti.reached, totalTiers: ti.fixed.length, top: ti.top,
      durationSec: Math.round((Date.now() - fight.startedAt) / 1000),
      board: rows,
    };
    this.history.unshift(entry);
    this.lastFinished = entry;
    this.lastReset = null;
    this.rivals.delete(fight.enemy);
    if (this.fights.size === 0) {
      this.health.clear(); this.peakHp.clear();
      this.requestedNames.clear(); this.requestedHp.clear();
    }
  }

  snapshot() {
    if (this.fights.size === 0)
      return { fight: null, finished: this.lastFinished, reset: this.lastReset, history: this.history };
    const fight = [...this.fights.values()].pop();
    const etype = this.enemyType.get(fight.enemy);
    const info = this.enemies.get(etype) || {};
    const hp = this.health.get(fight.enemy);
    const maxHp = Math.max(info.maxHealth || 0, this.peakHp.get(fight.enemy) || 0) || null;
    return {
      finished: this.lastFinished, reset: this.lastReset, history: this.history,
      fight: {
        enemy: info.name || "辨識敵人中…", identified: etype !== undefined && !!info.name,
        tier: info.tier ?? null, value: fight.value,
        hp: hp ?? null, maxHp,
        tiers: this.tierInfo(etype, fight.value),
        board: this.boardRows(fight.enemy, fight.value),
      },
    };
  }
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = { TrackerCore, parseRow, normId };
}

/* ---------------- 瀏覽器 UI ---------------- */
if (typeof document !== "undefined") {
  const $ = id => document.getElementById(id);
  const esc = s => String(s).replace(/[&<>"']/g, c =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  let selected = null;        // {entity_id, username, region}
  let core = null, ws = null, running = false, requestId = 0;
  let lastQuerySig = "", resubTimer = null, reconnectDelay = 5, wakeLock = null;

  function log(text) {
    const el = $("log");
    el.textContent = (el.textContent + text + "\n").split("\n").slice(-100).join("\n");
    el.scrollTop = el.scrollHeight;
  }
  function setStatus(text, cls) {
    const el = $("status");
    el.textContent = text;
    el.className = "status" + (cls ? " " + cls : "");
  }

  async function findPlayers(name) {
    const resp = await fetch(`https://${HOST}/player?name=${encodeURIComponent(name)}`);
    if (!resp.ok) throw new Error(`relay 回應 ${resp.status}`);
    const text = await resp.text();
    const players = JSON.parse(text.replace(/"entity_id":(\d+)/g, '"entity_id":"$1"'));
    return players.filter(p => p.entity_id && p.username)
      .sort((a, b) => (b.username.toLowerCase() === name.toLowerCase()) -
                      (a.username.toLowerCase() === name.toLowerCase()) ||
                      (b.signed_in || false) - (a.signed_in || false));
  }

  function renderMatches(players) {
    const box = $("matches");
    box.innerHTML = "";
    for (const p of players.slice(0, 20)) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.textContent = `${p.username}　Region ${p.region ?? "?"}　${p.signed_in ? "🟢 線上" : "⚪ 離線"}`;
      if (selected && selected.entity_id === p.entity_id) btn.classList.add("selected");
      btn.onclick = () => selectPlayer(p);
      box.appendChild(btn);
    }
  }

  /* 角色查詢欄位與 URL ?name= 同步，連結可直接分享／收藏 */
  let urlTimer = null;
  function syncUrl(name) {
    const url = new URL(location.href);
    if (name) url.searchParams.set("name", name);
    else url.searchParams.delete("name");
    history.replaceState(null, "", url);
  }

  function selectPlayer(p) {
    selected = { entity_id: String(p.entity_id), username: p.username, region: p.region };
    $("name").value = p.username;
    syncUrl(p.username);
    $("toggle").disabled = false;
    localStorage.setItem("bitcraft-dungeon-player", JSON.stringify(selected));
    setStatus(`已選擇 ${p.username}（Region ${p.region}），按「開始追蹤」後去打地城即可。`);
    renderMatches([p]);
  }

  async function search() {
    const name = $("name").value.trim();
    if (!name) { setStatus("先輸入角色名稱。", "error"); return; }
    setStatus(`搜尋「${name}」中…`);
    try {
      const players = await findPlayers(name);
      if (!players.length) { setStatus(`找不到名為「${name}」的角色。`, "error"); return; }
      const exact = players.filter(p => p.username.toLowerCase() === name.toLowerCase());
      if (exact.length === 1) selectPlayer(exact[0]);
      else { renderMatches(players); setStatus("有多個符合的角色，選一個："); }
    } catch (e) { setStatus(`搜尋失敗：${e.message}`, "error"); }
  }

  function subscribe() {
    if (!ws || ws.readyState !== WebSocket.OPEN || !core) return;
    const queries = core.queries();
    const sig = queries.join("\n");
    if (sig === lastQuerySig) return;
    lastQuerySig = sig;
    ws.send(JSON.stringify({ Subscribe: { query_strings: queries, request_id: ++requestId } }));
    log(`訂閱更新（${queries.length} 條查詢）`);
  }
  function scheduleSubscribe() {
    clearTimeout(resubTimer);
    resubTimer = setTimeout(subscribe, 250);
  }

  function connect() {
    const region = selected.region;
    const url = `wss://${HOST}:${3000 + region}/v1/database/idc-${region}/subscribe?compression=None`;
    log(`連線 ${url}`);
    ws = new WebSocket(url, "v1.json.spacetimedb");
    ws.onopen = () => {
      reconnectDelay = 5;
      lastQuerySig = "";
      setStatus(`追蹤中：${selected.username}（Region ${region}）。去打地城吧，貢獻會即時出現在下方。`, "ok");
      subscribe();
    };
    ws.onmessage = ev => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }
      if (msg.IdentityToken) return;               // 憑證，不處理不顯示
      if (core.handle(msg)) { render(); scheduleSubscribe(); }
    };
    ws.onclose = () => {
      if (!running) return;
      setStatus(`連線中斷，${reconnectDelay} 秒後重連…`, "error");
      log("連線中斷，準備重連");
      core.resetLive(); render();
      setTimeout(() => { if (running) connect(); }, reconnectDelay * 1000);
      reconnectDelay = Math.min(reconnectDelay * 2, 60);
    };
    ws.onerror = () => log("WebSocket 錯誤");
  }

  async function start() {
    if (!selected) return;
    core = new TrackerCore(selected.entity_id, selected.username);
    running = true;
    $("toggle").textContent = "停止追蹤";
    $("toggle").classList.add("running");
    $("fight").classList.remove("hidden");
    setStatus("連線到 relay 中…");
    try { wakeLock = await navigator.wakeLock?.request("screen"); } catch { /* 不支援就算了 */ }
    connect();
    render();
  }
  function stop() {
    running = false;
    if (ws) { ws.onclose = null; ws.close(); ws = null; }
    wakeLock?.release().catch(() => {}); wakeLock = null;
    $("toggle").textContent = "開始追蹤";
    $("toggle").classList.remove("running");
    setStatus("已停止追蹤。");
  }

  function hpCell(pct) {
    if (pct === null) return '<span class="hp-cell muted">--</span>';
    if (pct <= 0) return '<span class="hp-dead">DEAD</span>';
    const filled = Math.max(1, Math.round(pct * 6));
    const cls = pct <= 0.1 ? "hp-red" : pct < 0.5 ? "hp-amber" : "hp-green";
    return `<span class="hp-cell ${cls}"><span class="blocks">${"█".repeat(filled)}${"░".repeat(6 - filled)}</span> ${Math.round(pct * 100)}%</span>`;
  }

  function renderBoard(rows) {
    $("board-body").innerHTML = rows.map(r =>
      `<tr${r.me ? ' class="me"' : ""}><td>${r.rank}</td><td>${esc(r.name)}${r.me ? "（我）" : ""}</td>` +
      `<td>${hpCell(r.hpPct)}</td><td class="num">${fmt(r.value)}</td></tr>`).join("");
  }

  function render() {
    if (!core) return;
    const snap = core.snapshot();
    const f = snap.fight, fin = snap.finished, rst = snap.reset;
    if (f) {
      $("enemy-name").textContent = f.enemy;
      $("enemy-sub").textContent = f.tier !== null ? `怪物 Tier ${f.tier}` : "";
      $("my-value").textContent = fmt(f.value);
      const t = f.tiers;
      $("my-value").classList.toggle("top", !!(t.top && f.value >= t.top));
      if (t.top) {
        $("tier-wrap").classList.remove("hidden");
        const fill = $("tier-fill");
        fill.style.width = Math.min(f.value / t.top, 1) * 100 + "%";
        fill.classList.toggle("top", f.value >= t.top);
        $("tier-marks").innerHTML = t.fixed.map(m =>
          `<div class="mark${f.value >= m ? " hit" : ""}" style="left:${Math.min(m / t.top, 1) * 100}%"><span>${fmt(m)}</span></div>`).join("");
        const tt = $("tier-text");
        tt.classList.toggle("top", f.value >= t.top);
        tt.textContent = f.value >= t.top
          ? `🏆 已達最高 loot 門檻（${fmt(t.top)}）・門檻 ${t.reached}/${t.fixed.length}`
          : `還差 ${fmt(t.top - f.value)} 達到最高 loot 門檻（${fmt(t.top)}）・門檻 ${t.reached}/${t.fixed.length}`;
      } else {
        $("tier-wrap").classList.toggle("hidden", !t.weighted);
        if (t.weighted) $("tier-text").textContent = "加權 loot：貢獻越多，掉落越多（無固定門檻）。";
      }
      if (f.hp !== null) {
        $("hp-wrap").classList.remove("hidden");
        $("hp-text").textContent = f.maxHp
          ? `敵人血量 ${fmt(f.hp)} / ${fmt(f.maxHp)}（全體已造成 ${fmt(f.maxHp - f.hp)} 傷害）`
          : `敵人血量 ${fmt(f.hp)}`;
        $("hp-fill").style.width = (f.maxHp ? Math.max(Math.min(f.hp / f.maxHp, 1), 0) * 100 : 100) + "%";
      } else $("hp-wrap").classList.add("hidden");
      $("board-title").textContent = `即時排名（${f.board.length} 人）`;
      renderBoard(f.board);
    } else if (rst) {
      $("enemy-name").textContent = `上一場已重置：${rst.enemy}`;
      $("enemy-sub").textContent = "怪物未死亡（脫戰重置），分數已清除，不結算。";
      $("my-value").textContent = fmt(rst.value);
      $("tier-wrap").classList.add("hidden");
      $("hp-wrap").classList.add("hidden");
      $("board-title").textContent = "重置前分數（非最終排名）";
      renderBoard(rst.board);
    } else if (fin) {
      $("enemy-name").textContent = `上一場：${fin.enemy}`;
      $("enemy-sub").textContent = `最終名次 ${fin.rank} / ${fin.players}`;
      $("my-value").textContent = fmt(fin.value);
      $("tier-wrap").classList.add("hidden");
      $("hp-wrap").classList.add("hidden");
      $("board-title").textContent = "最終排名";
      renderBoard(fin.board);
    } else {
      $("enemy-name").textContent = "等待戰鬥…";
      $("enemy-sub").textContent = running ? "開始打怪後這裡會即時顯示貢獻與排名。" : "";
      $("my-value").textContent = "-";
      $("tier-wrap").classList.add("hidden");
      $("hp-wrap").classList.add("hidden");
      $("board-title").textContent = "即時排名";
      $("board-body").innerHTML = "";
    }
    if (snap.history.length) {
      $("history-wrap").classList.remove("hidden");
      $("history-body").innerHTML = snap.history.map(h =>
        `<tr><td>${h.at.toLocaleTimeString("zh-TW", { hour12: false })}</td><td>${esc(h.enemy)}</td>` +
        `<td class="num">${fmt(h.value)}</td><td>${h.rank} / ${h.players}</td>` +
        `<td>${h.totalTiers ? `${h.reached}/${h.totalTiers}${h.top && h.value >= h.top ? " 🏆" : ""}` : "-"}</td></tr>`).join("");
    }
  }

  $("find").onclick = search;
  $("name").addEventListener("keydown", e => { if (e.key === "Enter") search(); });
  $("name").addEventListener("input", () => {
    clearTimeout(urlTimer);
    urlTimer = setTimeout(() => syncUrl($("name").value.trim()), 400);
  });
  window.addEventListener("popstate", () => {
    const name = new URLSearchParams(location.search).get("name") || "";
    $("name").value = name;
    if (name) search();
  });
  $("toggle").onclick = () => (running ? stop() : start());
  document.addEventListener("visibilitychange", async () => {
    if (running && document.visibilityState === "visible" && !wakeLock)
      try { wakeLock = await navigator.wakeLock?.request("screen"); } catch { /* ignore */ }
  });

  const params = new URLSearchParams(location.search);
  try {
    const saved = JSON.parse(localStorage.getItem("bitcraft-dungeon-player") || "null");
    if (saved && saved.entity_id) selectPlayer(saved);
  } catch { /* ignore */ }
  if (params.get("name")) { $("name").value = params.get("name"); search(); }
}
