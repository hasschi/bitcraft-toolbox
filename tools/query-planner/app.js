// BitCraft 查詢站 v2 — 快速查詢 + hover tooltip + 製作規劃器（展開到基礎道具為止）
// 資料：bitcraft-site/data/bitcraft-data.json（由 BitCraftPublic 靜態資料解析）
// 稀有度顏色為本站顯示慣例（1 普通 → 6 最高），非遊戲內原始色碼。
const $ = (s) => document.querySelector(s);
const RARITY_COLOR = { 0: '#9a9a9a', 1: '#d8d8d8', 2: '#7ec850', 3: '#5aa9e6', 4: '#b678e6', 5: '#f0a13c', 6: '#e64545' };
const ICON_UNKNOWN = 'icons/Unknown.png';

let DB = null;
const itemsById = new Map(), cargoById = new Map();
const equipByItem = new Map(), toolByItem = new Map(), weaponByItem = new Map(), foodByItem = new Map();
const recipesByOutput = new Map(); // key "i:<itemId>" | "c:<cargoId>" -> [recipe]
const recipesByInput = new Map();  // key -> [recipe]
const skillItems = new Map();      // skill name -> Set(itemId)（由配方需求建立）

function iconPath(p) {
  if (!p) return ICON_UNKNOWN;
  const i = p.indexOf('Sprites/');
  return i >= 0 ? 'icons/' + p.slice(i + 8) : ICON_UNKNOWN;
}
function zhName(e) { return (e && e.zh && e.zh.name) || (e && e.name) || ''; }
function zhDesc(e) { return (e && e.zh && e.zh.description) || (e && e.description) || ''; }
function esc(s) { return String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

function resolveRef(ref) {
  if (ref.cargo_id != null) {
    const c = cargoById.get(ref.cargo_id);
    return c ? { key: 'c:' + c.id, kind: 'cargo', id: c.id, name: c.name, zh: zhName(c), desc: zhDesc(c), tier: c.tier, tag: c.tag, rarity: c.rarity, icon: iconPath(c.icon), raw: c } : null;
  }
  const it = itemsById.get(ref.item_id);
  return it ? { key: 'i:' + it.id, kind: 'item', id: it.id, name: it.name, zh: zhName(it), desc: zhDesc(it), tier: it.tier, tag: it.tag, rarity: it.rarity, icon: iconPath(it.icon), raw: it } : null;
}
function displayName(e) { return e.zh || e.name; }

function indexData(d) {
  for (const it of d.items) itemsById.set(it.id, it);
  for (const c of d.cargo) cargoById.set(c.id, c);
  for (const e of d.equipment) equipByItem.set(e.item_id, e);
  for (const t of d.tools) toolByItem.set(t.item_id, t);
  for (const w of d.weapons) weaponByItem.set(w.item_id, w);
  for (const f of d.foods) foodByItem.set(f.item_id, f);
  for (const r of d.recipes) {
    if (!r.outputs || !r.outputs.length) continue; // 3 個無 output 的配方已排除
    for (const o of r.outputs) {
      const k = o.cargo_id != null ? 'c:' + o.cargo_id : 'i:' + o.item_id;
      if (!recipesByOutput.has(k)) recipesByOutput.set(k, []);
      recipesByOutput.get(k).push(r);
    }
    for (const inp of r.inputs || []) {
      const e = resolveRef(inp);
      if (!e) continue;
      if (!recipesByInput.has(e.key)) recipesByInput.set(e.key, []);
      recipesByInput.get(e.key).push(r);
      for (const lv of r.level_requirements || []) {
        if (!skillItems.has(lv.skill_name)) skillItems.set(lv.skill_name, new Set());
        for (const o of r.outputs) if (o.item_id != null) skillItems.get(lv.skill_name).add(o.item_id);
      }
    }
  }
}

function buildFilters(d) {
  const tiers = [...new Set(d.items.map((i) => i.tier))].sort((a, b) => a - b);
  $('#f-tier').innerHTML = '<option value="">全部</option>' + tiers.map((t) => `<option value="${t}">${t === -1 ? '無 Tier' : 'Tier ' + t}</option>`).join('');
  const tagCount = new Map();
  for (const i of d.items) if (i.tag) tagCount.set(i.tag, (tagCount.get(i.tag) || 0) + 1);
  const tags = [...tagCount.entries()].sort((a, b) => b[1] - a[1]).map(([t]) => t);
  $('#f-tag').innerHTML = '<option value="">全部</option>' + tags.map((t) => `<option>${esc(t)}</option>`).join('');
  const skills = d.skills.filter((s) => s.name && s.name !== 'ANY').map((s) => s.name).sort();
  $('#f-skill').innerHTML = '<option value="">全部</option>' + skills.map((s) => `<option>${esc(s)}</option>`).join('');
  $('#about-stats').textContent = `資料筆數：道具 ${d.items.length.toLocaleString()}、配方 ${d.recipes.length.toLocaleString()}、裝備 ${d.equipment.length.toLocaleString()}、Cargo ${d.cargo.length.toLocaleString()}、建築 ${d.buildings.length.toLocaleString()}；繁中名稱覆蓋率 91.2%、說明 100%。來源：clockworklabs/BitCraftPublic。`;
}

// ---- 道具卡（仿遊戲 ItemInfo：標頭 圖示+名稱+Tier·Tag+稀有度色、說明、屬性列） ----
function attrRows(item) {
  const rows = [];
  if (item.volume) rows.push(['體積', item.volume]);
  if (item.durability) rows.push(['耐久', item.durability]);
  const f = foodByItem.get(item.id);
  if (f) {
    if (f.hp) rows.push(['回復生命', f.hp]);
    if (f.stamina) rows.push(['回復體力', f.stamina]);
    if (f.hunger) rows.push(['飽食度', f.hunger]);
    if (f.teleportation_energy) rows.push(['傳送能量', f.teleportation_energy]);
  }
  const t = toolByItem.get(item.id);
  if (t) { rows.push(['工具類型', t.tool_type_name]); rows.push(['工具等級', t.level]); rows.push(['工具強度', t.power]); }
  const w = weaponByItem.get(item.id);
  if (w) {
    rows.push(['武器類型', w.weapon_type_name]);
    rows.push(['傷害', `${w.min_damage} – ${w.max_damage}`]);
    rows.push(['冷卻', w.cooldown + ' 秒']);
  }
  const e = equipByItem.get(item.id);
  if (e && e.stats) {
    const STAT = { 0: '力量', 1: '敏捷', 2: '智力', 3: '體質', 4: '精神', 5: '生命', 6: '體力', 7: '護甲', 8: '暴擊', 9: '閃避', 10: '傷害', 11: '治療' };
    for (const s of e.stats) rows.push([STAT[s.stat_type] ?? ('屬性 ' + s.stat_type), s.is_percent ? (s.value * 100) + '%' : s.value]);
    if (e.level_requirement) rows.push(['裝備需求', `${e.level_requirement.skill_name} Lv.${e.level_requirement.level}`]);
  }
  return rows;
}
function itemCardHTML(ent, { compact = false } = {}) {
  const color = RARITY_COLOR[ent.rarity] ?? '#d8d8d8';
  const rows = ent.kind === 'item' ? attrRows(ent.raw) : [];
  return `<div class="d-head">
    <img src="${esc(ent.icon)}" alt="" onerror="this.src='${ICON_UNKNOWN}'">
    <div><h2 style="color:${color}">${esc(displayName(ent))}</h2>
    <div class="d-meta">${ent.tier != null && ent.tier >= 0 ? 'Tier ' + ent.tier + ' · ' : ''}${esc(ent.tag || '')}${ent.name && ent.zh !== ent.name ? ' · ' + esc(ent.name) : ''}</div></div>
  </div>
  ${ent.desc ? `<p class="d-desc">${esc(ent.desc)}</p>` : ''}
  ${rows.length ? rows.map(([k, v]) => `<div class="attr"><span>${esc(k)}</span><span>${esc(v)}</span></div>`).join('') : ''}
  ${compact ? '' : ''}`;
}

// ---- 快速查詢 ----
function runSearch() {
  const q = $('#q').value.trim().toLowerCase();
  const tier = $('#f-tier').value, tag = $('#f-tag').value, rarity = $('#f-rarity').value, skill = $('#f-skill').value;
  const skillSet = skill ? skillItems.get(skill) : null;
  let list = DB.items.filter((it) => {
    if (tier !== '' && String(it.tier) !== tier) return false;
    if (tag && it.tag !== tag) return false;
    if (rarity !== '' && String(it.rarity) !== rarity) return false;
    if (skillSet && !skillSet.has(it.id)) return false;
    if (q) {
      const hay = `${zhName(it)} ${it.name} ${it.tag || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
  const total = list.length;
  list = list.slice(0, 200);
  $('#result-count').textContent = total.toLocaleString() + ' 筆' + (total > 200 ? '（顯示前 200 筆）' : '');
  $('#results').innerHTML = list.map((it) => {
    const color = RARITY_COLOR[it.rarity] ?? '#d8d8d8';
    return `<div class="cell" data-id="${it.id}" tabindex="0">
      <img src="${esc(iconPath(it.icon))}" alt="" loading="lazy" onerror="this.src='${ICON_UNKNOWN}'">
      <div class="nm" style="color:${color}">${esc(zhName(it))}</div>
      <div class="tier">${it.tier >= 0 ? 'Tier ' + it.tier : ''}</div>
    </div>`;
  }).join('') || '<p class="note">沒有符合的道具，換個關鍵字或放寬篩選試試。</p>';
}

function recipeLine(r, qty) {
  const outs = (r.outputs || []).map((o) => { const e = resolveRef(o); return e ? `${esc(displayName(e))} × ${o.quantity}` : ''; }).filter(Boolean).join('、');
  return `<li><span>${esc(r.name || r.asset_name || '配方')}</span><span class="qty">產出 ${outs}${qty ? ' · ' + qty : ''}</span></li>`;
}

function showDetail(itemId) {
  const it = itemsById.get(itemId);
  if (!it) return;
  const ent = resolveRef({ item_id: itemId, cargo_id: null });
  document.querySelectorAll('.cell.selected').forEach((c) => c.classList.remove('selected'));
  const cell = document.querySelector(`.cell[data-id="${itemId}"]`);
  if (cell) cell.classList.add('selected');
  const madeBy = recipesByOutput.get('i:' + itemId) || [];
  const usedIn = recipesByInput.get('i:' + itemId) || [];
  const inputsHTML = (r) => (r.inputs || []).map((inp) => {
    const e = resolveRef(inp);
    if (!e) return '';
    return `<li><img src="${esc(e.icon)}" alt="" onerror="this.src='${ICON_UNKNOWN}'"><button type="button" data-goto="${e.kind}:${e.id}">${esc(displayName(e))}</button><span class="qty">× ${inp.quantity}</span></li>`;
  }).join('');
  $('#detail').innerHTML = itemCardHTML(ent) + `
    <div class="d-sec"><h3>由哪個配方製作</h3>
      ${madeBy.length ? `<ul class="mini-list">${madeBy.slice(0, 10).map((r) => `<li><span>${esc(r.name || r.asset_name)}</span><span class="qty">${r.time_required ? r.time_required + ' 秒' : ''}</span></li>`).join('')}</ul>
      <ul class="mini-list">${madeBy.slice(0, 3).map((r) => inputsHTML(r)).join('')}</ul>` : '<p class="note">沒有配方可以製作（採集／掉落／商店取得）。</p>'}
    </div>
    <div class="d-sec"><h3>可用於哪些配方（${usedIn.length}）</h3>
      ${usedIn.length ? `<ul class="mini-list">${usedIn.slice(0, 50).map((r) => recipeLine(r)).join('')}</ul>${usedIn.length > 50 ? '<p class="note">僅顯示前 50 筆。</p>' : ''}` : '<p class="note">沒有配方使用它。</p>'}
    </div>`;
  $('#detail').querySelectorAll('[data-goto]').forEach((b) => b.addEventListener('click', () => {
    const [kind, id] = b.dataset.goto.split(':');
    if (kind === 'item') { showDetail(Number(id)); $('#detail').scrollIntoView({ behavior: 'smooth', block: 'nearest' }); }
  }));
}

// ---- hover tooltip（仿遊戲：滑鼠移到道具格才顯示） ----
const tip = $('#tooltip');
function bindTooltip() {
  $('#results').addEventListener('mouseover', (ev) => {
    const cell = ev.target.closest('.cell');
    if (!cell) return;
    const it = itemsById.get(Number(cell.dataset.id));
    if (!it) return;
    tip.innerHTML = itemCardHTML(resolveRef({ item_id: it.id, cargo_id: null }), { compact: true });
    tip.classList.remove('hidden');
  });
  $('#results').addEventListener('mousemove', (ev) => {
    if (tip.classList.contains('hidden')) return;
    const x = Math.min(ev.clientX + 16, window.innerWidth - 340);
    const y = Math.min(ev.clientY + 16, window.innerHeight - 240);
    tip.style.left = x + 'px'; tip.style.top = y + 'px';
  });
  $('#results').addEventListener('mouseout', (ev) => {
    if (!ev.relatedTarget || !ev.relatedTarget.closest || !ev.relatedTarget.closest('.cell')) tip.classList.add('hidden');
  });
  $('#results').addEventListener('click', (ev) => {
    const cell = ev.target.closest('.cell');
    if (cell) showDetail(Number(cell.dataset.id));
  });
}

// ---- 製作規劃器 v2（展開到基礎道具為止） ----
// 配方選擇：只用「生產配方」集合 — 排除 asset_name 含 Unpack/Package/Reroll 的配方，
// 以及任一 input/output 是名稱含 Package 的 Cargo 的配方（詳情頁仍顯示全部配方，不受影響）。
// 同一道具多條生產配方時，確定性排序：show_in_progression 優先 → 材料全為原始物的配方優先
// （走「從原始物生產」的路線，而非把精煉品拆回去的逆向配方）→ input 種類少 → asset_name 排序。
// 展開時再加一層：優先選 input 不含目前路徑祖先的配方，避免資料中的循環配方（如粗糙皮革↔精煉粗糙皮革）繞圈；
// 全部候選都繞圈時才用 path 去重停下，並在樹上標示「循環參照」。
// 基礎道具：其（選定）生產配方的全部 input 都是原始物（Cargo，或沒有生產配方的道具）且至少 1 個 input。
// 展開時遇到基礎道具或原始物就停，計入最終表格；用 path 去重防止循環配方無限展開。
const prodRecipesByOutput = new Map(); // key -> [recipe]（已排序，[0] 為選定配方）
let defaultBaseSet = new Set();
let baseSet = new Set();
const BASE_LS_KEY = 'bitcraft-planner-base-v2';

function refKey(ref) { return ref.cargo_id != null ? 'c:' + ref.cargo_id : 'i:' + ref.item_id; }
function keyToRef(key) {
  const [kind, id] = key.split(':');
  return kind === 'c' ? { item_id: null, cargo_id: Number(id) } : { item_id: Number(id), cargo_id: null };
}
function isPlannerExcludedRecipe(r) {
  const an = String(r.asset_name || r.name || '').toLowerCase();
  if (an.includes('unpack') || an.includes('package') || an.includes('reroll')) return true;
  for (const ref of [...(r.inputs || []), ...(r.outputs || [])]) {
    if (ref.cargo_id != null) {
      const c = cargoById.get(ref.cargo_id);
      if (c && String(c.name || '').toLowerCase().includes('package')) return true;
    }
  }
  return false;
}
function buildPlannerIndex() {
  for (const r of DB.recipes) {
    if (!r.outputs || !r.outputs.length) continue;
    if (isPlannerExcludedRecipe(r)) continue;
    for (const o of r.outputs) {
      const k = refKey(o);
      if (!prodRecipesByOutput.has(k)) prodRecipesByOutput.set(k, []);
      prodRecipesByOutput.get(k).push(r);
    }
  }
  const cmp = (a, b) =>
    ((b.show_in_progression ? 1 : 0) - (a.show_in_progression ? 1 : 0)) ||
    ((recipeAllRaw(b) ? 1 : 0) - (recipeAllRaw(a) ? 1 : 0)) ||
    ((a.inputs || []).length - (b.inputs || []).length) ||
    String(a.asset_name || '').localeCompare(String(b.asset_name || ''));
  for (const list of prodRecipesByOutput.values()) list.sort(cmp);
  // 基礎道具預設清單
  defaultBaseSet = new Set();
  for (const [key, list] of prodRecipesByOutput.entries()) {
    if (key.startsWith('c:')) continue;
    const r = list[0];
    const ins = r.inputs || [];
    if (ins.length >= 1 && ins.every((inp) => isRawKey(refKey(inp)))) defaultBaseSet.add(key);
  }
}
function chosenRecipe(key) {
  const list = prodRecipesByOutput.get(key);
  return list && list.length ? list[0] : null;
}
function recipeAllRaw(r) {
  const ins = r.inputs || [];
  return ins.length >= 1 && ins.every((inp) => isRawKey(refKey(inp)));
}
// 展開當下選配方：在確定性排序下，優先選 input 不含路徑祖先的配方（避免循環配方繞圈）。
function chosenRecipeForPath(key, path) {
  const list = prodRecipesByOutput.get(key);
  if (!list || !list.length) return null;
  for (const r of list) {
    const ins = r.inputs || [];
    if (!ins.some((inp) => path.has(refKey(inp)))) return r;
  }
  return list[0];
}
function isRawKey(key) {
  if (key.startsWith('c:')) return true; // Cargo 視為採集／搬運物
  return !prodRecipesByOutput.has(key);   // 沒有生產配方的道具
}
function loadBaseSet() {
  try {
    const raw = localStorage.getItem(BASE_LS_KEY);
    if (raw) {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) {
        baseSet = new Set(arr.filter((k) => typeof k === 'string' && k.startsWith('i:') && itemsById.has(Number(k.slice(2)))));
        return;
      }
    }
  } catch (e) { /* localStorage 不可用時用預設 */ }
  baseSet = new Set(defaultBaseSet);
}
function saveBaseSet() {
  try { localStorage.setItem(BASE_LS_KEY, JSON.stringify([...baseSet])); } catch (e) { /* 忽略 */ }
}

// 展開：回傳樹節點。leaf 節點計入最終表格（leafType: 'base' 基礎道具 | 'raw' 直接採集）。
function expandPlan(key, qty, path) {
  const ent = resolveRef(keyToRef(key));
  const node = { key, qty, ent, recipe: null, runs: 0, produced: 0, children: [], leaf: false, leafType: null, cycle: false };
  if (key.startsWith('c:')) { node.leaf = true; node.leafType = 'raw'; return node; }
  if (baseSet.has(key)) { node.leaf = true; node.leafType = 'base'; return node; }
  const r = chosenRecipeForPath(key, path);
  if (!r || !(r.inputs || []).length) { node.leaf = true; node.leafType = 'raw'; return node; }
  if (path.has(key)) { node.leaf = true; node.leafType = 'raw'; node.cycle = true; return node; }
  const out = (r.outputs || []).find((o) => refKey(o) === key);
  const outQty = out ? out.quantity : 1;
  const runs = Math.ceil(qty / outQty);
  node.recipe = r; node.runs = runs; node.produced = outQty * runs;
  const nextPath = new Set(path); nextPath.add(key);
  for (const inp of r.inputs || []) {
    const e = resolveRef(inp);
    if (!e) continue;
    node.children.push(expandPlan(e.key, inp.quantity * runs, nextPath));
  }
  return node;
}
function collectTotals(node, totals) {
  if (node.leaf) {
    const cur = totals.get(node.key) || { ent: node.ent, qty: 0, type: node.leafType };
    cur.qty += node.qty;
    totals.set(node.key, cur);
    return;
  }
  for (const ch of node.children) collectTotals(ch, totals);
}
function typeLabel(t) { return t === 'base' ? '基礎道具' : '直接採集'; }
function treeNodeHTML(node) {
  const e = node.ent;
  const head = e
    ? `<img src="${esc(e.icon)}" alt="" onerror="this.src='${ICON_UNKNOWN}'"> ${esc(displayName(e))} <span class="qty-inline">× ${node.qty}</span>${e.name && e.zh !== e.name ? ` <span class="sub-name">${esc(e.name)}</span>` : ''}`
    : `${esc(node.key)} × ${node.qty}`;
  if (node.leaf) {
    return `<li><span class="tree-leaf">${head} <span class="${node.leafType === 'base' ? 'tag-base' : 'tag-raw'}">${typeLabel(node.leafType)}</span>${node.cycle ? ' <span class="sub-name">（循環參照，停止展開）</span>' : ''}</span></li>`;
  }
  const rec = node.recipe ? `<span class="tree-recipe">配方 ${esc(node.recipe.asset_name || node.recipe.name || '')} × ${node.runs} 次（產出 ${node.produced}）</span>` : '';
  return `<li><details open><summary>${head} ${rec}</summary><ul>${node.children.map(treeNodeHTML).join('')}</ul></details></li>`;
}

let plannerTarget = null;
function runPlanner() {
  if (!plannerTarget) { $('#p-result').innerHTML = '<p class="note">先在上方搜尋並點選一個成品。</p>'; return; }
  const qty = Math.max(1, Number($('#p-qty').value) || 1);
  const tree = expandPlan(plannerTarget.key, qty, new Set());
  const totals = new Map();
  collectTotals(tree, totals);
  const ent = resolveRef({ item_id: plannerTarget.id, cargo_id: null });
  $('#p-target').innerHTML = `目標：<strong>${esc(displayName(ent))} × ${qty}</strong>`;
  const rows = [...totals.values()].filter((t) => t.ent).sort((a, b) => (b.qty - a.qty) || displayName(a.ent).localeCompare(displayName(b.ent)));
  $('#p-result').innerHTML = `
    <div class="d-sec"><h3>最終清單 — 基礎道具與直接採集物（${rows.length} 種）</h3>
      <table class="plan-table"><thead><tr><th></th><th>名稱</th><th>Tier</th><th>類型</th><th class="qty-cell">總數量</th></tr></thead>
      <tbody>${rows.map(({ ent: e, qty: q, type }) => `<tr>
        <td><img src="${esc(e.icon)}" alt="" onerror="this.src='${ICON_UNKNOWN}'"></td>
        <td>${esc(displayName(e))}${e.name && e.zh !== e.name ? `<div class="sub-name">${esc(e.name)}</div>` : ''}</td>
        <td>${e.tier != null && e.tier >= 0 ? e.tier : '—'}</td>
        <td><span class="${type === 'base' ? 'tag-base' : 'tag-raw'}">${typeLabel(type)}</span></td>
        <td class="qty-cell">× ${q}</td></tr>`).join('')}</tbody></table>
    </div>
    <div class="d-sec"><h3>展開明細（樹狀）</h3>
      <ul class="tree">${treeNodeHTML(tree)}</ul>
    </div>`;
}
function bindPlanner() {
  $('#p-q').addEventListener('input', () => {
    const q = $('#p-q').value.trim().toLowerCase();
    const box = $('#p-suggest');
    if (q.length < 2) { box.innerHTML = ''; return; }
    const hits = DB.items.filter((it) => `${zhName(it)} ${it.name}`.toLowerCase().includes(q)).slice(0, 8);
    box.innerHTML = hits.map((it) => `<div data-id="${it.id}"><img src="${esc(iconPath(it.icon))}" alt="" onerror="this.src='${ICON_UNKNOWN}'"><span>${esc(zhName(it))}</span><span style="color:var(--muted)"> ${esc(it.name)}</span></div>`).join('');
    box.querySelectorAll('div').forEach((d) => d.addEventListener('click', () => {
      const it = itemsById.get(Number(d.dataset.id));
      plannerTarget = { key: 'i:' + it.id, id: it.id };
      $('#p-q').value = zhName(it);
      box.innerHTML = '';
      runPlanner();
    }));
  });
  $('#p-go').addEventListener('click', runPlanner);
  $('#p-qty').addEventListener('change', () => { if (plannerTarget) runPlanner(); });
}

// ---- 基礎道具清單編輯 ----
function renderBaseList() {
  $('#base-count').textContent = baseSet.size.toLocaleString();
  const q = ($('#base-q').value || '').trim().toLowerCase();
  const entries = [...baseSet].map((k) => resolveRef(keyToRef(k))).filter(Boolean)
    .sort((a, b) => ((a.tier ?? 99) - (b.tier ?? 99)) || displayName(a).localeCompare(displayName(b)));
  const filtered = q ? entries.filter((e) => `${e.zh} ${e.name}`.toLowerCase().includes(q)) : entries;
  const shown = filtered.slice(0, 200);
  $('#base-list').innerHTML =
    shown.map((e) => `<div class="base-row"><img src="${esc(e.icon)}" alt="" onerror="this.src='${ICON_UNKNOWN}'"><span>${esc(displayName(e))}</span><span class="sub-name">${esc(e.name || '')}</span><span class="sub-name">${e.tier != null && e.tier >= 0 ? 'Tier ' + e.tier : ''}</span><button type="button" data-remove="${esc(e.key)}">移除</button></div>`).join('') +
    (filtered.length > shown.length ? `<p class="note">共 ${filtered.length} 項符合，只顯示前 ${shown.length} 項，用篩選縮小範圍。</p>` : '') +
    (!filtered.length ? '<p class="note">清單是空的，或沒有符合篩選的項目。</p>' : '');
}
function bindBaseEditor() {
  renderBaseList();
  $('#base-q').addEventListener('input', renderBaseList);
  $('#base-list').addEventListener('click', (ev) => {
    const btn = ev.target.closest('button[data-remove]');
    if (!btn) return;
    baseSet.delete(btn.dataset.remove);
    saveBaseSet();
    renderBaseList();
    if (plannerTarget) runPlanner();
  });
  $('#base-add-q').addEventListener('input', () => {
    const q = $('#base-add-q').value.trim().toLowerCase();
    const box = $('#base-add-suggest');
    if (q.length < 2) { box.innerHTML = ''; return; }
    const hits = DB.items.filter((it) => !baseSet.has('i:' + it.id) && `${zhName(it)} ${it.name}`.toLowerCase().includes(q)).slice(0, 8);
    box.innerHTML = hits.map((it) => `<div data-id="${it.id}"><img src="${esc(iconPath(it.icon))}" alt="" onerror="this.src='${ICON_UNKNOWN}'"><span>${esc(zhName(it))}</span><span style="color:var(--muted)"> ${esc(it.name)}</span></div>`).join('');
    box.querySelectorAll('div').forEach((dv) => dv.addEventListener('click', () => {
      baseSet.add('i:' + Number(dv.dataset.id));
      saveBaseSet();
      $('#base-add-q').value = '';
      box.innerHTML = '';
      renderBaseList();
      if (plannerTarget) runPlanner();
    }));
  });
  $('#base-reset').addEventListener('click', () => {
    baseSet = new Set(defaultBaseSet);
    saveBaseSet();
    renderBaseList();
    if (plannerTarget) runPlanner();
  });
}

// ---- 頁籤 ----
function bindTabs() {
  const views = { 'tab-search': 'view-search', 'tab-planner': 'view-planner', 'tab-about': 'view-about' };
  for (const [tab, view] of Object.entries(views)) {
    $('#' + tab).addEventListener('click', () => {
      document.querySelectorAll('.tab').forEach((t) => t.classList.remove('active'));
      $('#' + tab).classList.add('active');
      document.querySelectorAll('.view').forEach((v) => v.classList.add('hidden'));
      $('#' + view).classList.remove('hidden');
    });
  }
}

fetch('data/bitcraft-data.json').then((r) => r.json()).then((d) => {
  DB = d;
  indexData(d);
  buildPlannerIndex();
  loadBaseSet();
  buildFilters(d);
  $('#loading').remove();
  runSearch();
  bindTooltip();
  bindPlanner();
  bindBaseEditor();
  bindTabs();
  let t;
  $('#q').addEventListener('input', () => { clearTimeout(t); t = setTimeout(runSearch, 150); });
  for (const id of ['f-tier', 'f-tag', 'f-rarity', 'f-skill']) $('#' + id).addEventListener('change', runSearch);
}).catch((err) => {
  $('#loading').textContent = '資料載入失敗：' + err.message + '（請用本機伺服器開啟，例如 python3 -m http.server）';
});
