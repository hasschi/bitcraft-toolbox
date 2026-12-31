// BitCraft 查詢站 v2 — 快速查詢 + hover tooltip + 製作規劃器（展開到基礎道具為止）
// 資料：bitcraft-site/data/bitcraft-data.json（由 BitCraftPublic 靜態資料解析）
// 名稱文字的稀有度顏色為本站顯示慣例（可讀性優先）；圖示底色/外框用遊戲 dark 主題配色（見 TIER_BG_COLOR）。
const $ = (s) => document.querySelector(s);
const RARITY_COLOR = { 0: '#9a9a9a', 1: '#d8d8d8', 2: '#7ec850', 3: '#5aa9e6', 4: '#b678e6', 5: '#f0a13c', 6: '#e64545' };
// 圖示配色（遊戲 dark 主題，BitCraftPublic global-variables.uss --tier-*/--<rarity>--100；
// 遊戲邏輯 AbstractFrame.cs：底色 tint-{tier}、外框 item-frame-{rarity}-dark sprite）
const TIER_BG_COLOR = { 0: '#413a64', 1: '#636974', 2: '#875f45', 3: '#5c6f4d', 4: '#49619c', 5: '#814f87', 6: '#983a44', 7: '#947014', 8: '#538484', 9: '#464953', 10: '#97afbf' };
const RARITY_FRAME_COLOR = { 0: '#636363', 1: '#857051', 2: '#846052', 3: '#606a85', 4: '#915e12', 5: '#13738b', 6: '#5c5ad3' };
// 道具圖示：Tier 底色 + 稀有度外框（ent 需有 icon/tier/rarity；raw item 的 icon 會自動轉路徑）
function iconHTML(ent, attrs = '') {
  if (!ent) return '';
  const src = ent.icon && ent.icon.startsWith('icons/') ? ent.icon : iconPath(ent.icon);
  const tier = Math.min(10, Math.max(0, ent.tier ?? 0));
  const bg = TIER_BG_COLOR[tier] ?? TIER_BG_COLOR[0];
  const frame = RARITY_FRAME_COLOR[ent.rarity] ?? RARITY_FRAME_COLOR[0];
  return `<span class="item-icon" style="background:${bg};border-color:${frame}"><img src="${esc(src)}" alt="" ${attrs} onerror="this.src='${ICON_UNKNOWN}'"></span>`;
}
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
  // ref 真身由 type 決定（0=Item、1=Cargo）；部分靜態資料同時帶 item_id 與 cargo_id
  if (ref.type === 1 || (ref.type == null && ref.cargo_id != null)) {
    const c = cargoById.get(ref.cargo_id);
    return c ? { key: 'c:' + c.id, kind: 'cargo', id: c.id, name: c.name, zh: zhName(c), desc: zhDesc(c), tier: c.tier, tag: c.tag, rarity: c.rarity, icon: iconPath(c.icon), raw: c } : null;
  }
  const it = itemsById.get(ref.item_id);
  return it ? { key: 'i:' + it.id, kind: 'item', id: it.id, name: it.name, zh: zhName(it), desc: zhDesc(it), tier: it.tier, tag: it.tag, rarity: it.rarity, icon: iconPath(it.icon), raw: it } : null;
}
function displayName(e) { return e.zh || e.name; }

// ---- 搜尋建議共用元件（多關鍵字 + 分類頁籤，仿 Brico） ----
// 分類：All｜物品｜貨物｜鋪路｜可放置物｜建築物，只顯示有結果的分類，All 永遠顯示；
// 每列上方有分類小標籤。鍵盤：↑↓ 移動選取、Enter 選定、Esc 關閉；
// ←→ 保留給輸入框游標移動，不拿來切頁籤（頁籤以滑鼠點擊切換）。
let allSearchEnts = null; // items + cargo + buildings 的正規化實體（DB 載入後建立一次）
function buildingEnt(b) {
  return { key: 'b:' + b.id, kind: 'building', id: b.id, name: b.name, zh: zhName(b), tier: null, rarity: null, tag: '', icon: iconPath(b.icon), raw: b };
}
function getAllSearchEnts() {
  if (!allSearchEnts) {
    allSearchEnts = [
      ...DB.items.map((it) => resolveRef({ item_id: it.id, cargo_id: null })),
      ...DB.cargo.map((c) => resolveRef({ item_id: null, cargo_id: c.id, type: 1 })),
      ...(DB.buildings || []).map(buildingEnt),
    ].filter(Boolean);
    for (const e of allSearchEnts) e.category = SearchCore.categoryOf(e);
  }
  return allSearchEnts;
}
// opts: { initialShown, isSelectable(ent), disabledNote(ent), onSelect(ent) }
function makeSuggest(input, box, opts) {
  let hits = [], activeTab = 'all', shown = opts.initialShown || 8, activeIdx = -1;
  const selectable = (e) => !opts.isSelectable || opts.isSelectable(e);
  function visible() {
    return activeTab === 'all' ? hits : hits.filter((e) => e.category === activeTab);
  }
  function render() {
    const list = visible();
    const groups = SearchCore.groupCounts(hits);
    const tabs = [{ id: 'all', label: 'All', count: hits.length }, ...groups];
    const rows = list.slice(0, shown);
    const remain = list.length - rows.length;
    box.innerHTML = (hits.length ? `<div class="suggest-tabs">${tabs.map((t) =>
      `<button type="button" data-suggest-tab="${t.id}" class="${t.id === activeTab ? 'active' : ''}">${esc(t.label)} <span class="suggest-tab-count">${t.count}</span></button>`).join('')}</div>` : '')
      + rows.map((e, i) => {
        const dis = !selectable(e);
        return `<div class="suggest-row${dis ? ' disabled' : ''}${i === activeIdx ? ' active' : ''}" data-suggest-row="${i}"${dis ? ` title="${esc(opts.disabledNote ? opts.disabledNote(e) : '此分類僅供查詢')}"` : ''}>
          <div class="suggest-cat">${esc(SearchCore.CATEGORY_LABEL[e.category] || e.category)}</div>
          <div class="suggest-main">${iconHTML(e)}<span>${esc(displayName(e))}</span><span class="sub-name">${esc(e.name || '')}</span>${e.tier != null && e.tier >= 0 ? `<span class="sub-name">Tier ${e.tier}</span>` : ''}${dis ? `<span class="sub-name">${esc(opts.disabledNote ? opts.disabledNote(e) : '僅供查詢')}</span>` : ''}</div>
        </div>`;
      }).join('')
      + (remain > 0 ? `<div class="suggest-more" data-suggest-more>顯示更多（還有 ${remain} 筆，共 ${list.length} 筆）</div>` : '')
      + (hits.length && !list.length ? '<div class="suggest-empty">此分類沒有結果</div>' : '');
    box.style.display = hits.length ? '' : 'none';
    box.querySelectorAll('[data-suggest-tab]').forEach((btn) => btn.addEventListener('mousedown', (ev) => {
      ev.preventDefault(); // 保持輸入框焦點
      activeTab = btn.dataset.suggestTab;
      shown = opts.initialShown || 8;
      activeIdx = -1;
      render();
    }));
    box.querySelectorAll('[data-suggest-row]').forEach((row) => row.addEventListener('mousedown', (ev) => {
      ev.preventDefault();
      const e = rows[Number(row.dataset.suggestRow)];
      if (e && selectable(e)) opts.onSelect(e);
    }));
    const more = box.querySelector('[data-suggest-more]');
    if (more) more.addEventListener('mousedown', (ev) => { ev.preventDefault(); shown += 20; render(); });
  }
  input.addEventListener('keydown', (ev) => {
    if (!hits.length) return;
    const list = visible().slice(0, shown);
    if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
      ev.preventDefault();
      const dir = ev.key === 'ArrowDown' ? 1 : -1;
      let i = activeIdx;
      for (let n = 0; n < list.length; n++) {
        i = (i + dir + list.length) % list.length;
        if (selectable(list[i])) break;
      }
      activeIdx = i;
      render();
      const el = box.querySelector(`[data-suggest-row="${activeIdx}"]`);
      if (el) el.scrollIntoView({ block: 'nearest' });
    } else if (ev.key === 'Enter' && activeIdx >= 0 && list[activeIdx] && selectable(list[activeIdx])) {
      ev.preventDefault();
      opts.onSelect(list[activeIdx]);
    } else if (ev.key === 'Escape') {
      hits = []; box.innerHTML = ''; box.style.display = 'none';
    }
  });
  return {
    update(newHits) { hits = newHits; activeTab = 'all'; shown = opts.initialShown || 8; activeIdx = -1; render(); },
    clear() { hits = []; box.innerHTML = ''; box.style.display = 'none'; },
  };
}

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
      const k = (o.type === 1 || (o.type == null && o.cargo_id != null)) ? 'c:' + o.cargo_id : 'i:' + o.item_id;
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
    ${iconHTML(ent)}
    <div><h2 style="color:${color}">${esc(displayName(ent))}</h2>
    <div class="d-meta">${ent.tier != null && ent.tier >= 0 ? 'Tier ' + ent.tier + ' · ' : ''}${esc(ent.tag || '')}${ent.name && ent.zh !== ent.name ? ' · ' + esc(ent.name) : ''}</div></div>
  </div>
  ${ent.desc ? `<p class="d-desc">${esc(ent.desc)}</p>` : ''}
  ${rows.length ? rows.map(([k, v]) => `<div class="attr"><span>${esc(k)}</span><span>${esc(v)}</span></div>`).join('') : ''}
  ${compact ? '' : ''}`;
}

// ---- 快速查詢 ----
function runSearch() {
  const q = $('#q').value.trim();
  const tier = $('#f-tier').value, tag = $('#f-tag').value, rarity = $('#f-rarity').value, skill = $('#f-skill').value;
  const skillSet = skill ? skillItems.get(skill) : null;
  let list = DB.items.filter((it) => {
    if (tier !== '' && String(it.tier) !== tier) return false;
    if (tag && it.tag !== tag) return false;
    if (rarity !== '' && String(it.rarity) !== rarity) return false;
    if (skillSet && !skillSet.has(it.id)) return false;
    return true;
  });
  list = SearchCore.search(list, q); // 多關鍵字 AND（plank t4、精良 木板、史詩 斧），依相關性排序
  const total = list.length;
  list = list.slice(0, 200);
  $('#result-count').textContent = total.toLocaleString() + ' 筆' + (total > 200 ? '（顯示前 200 筆）' : '');
  $('#results').innerHTML = list.map((it) => {
    const color = RARITY_COLOR[it.rarity] ?? '#d8d8d8';
    return `<div class="cell" data-id="${it.id}" tabindex="0">
      ${iconHTML(it, 'loading="lazy"')}
      <div class="nm" style="color:${color}">${esc(zhName(it))}</div>
      <div class="tier">${it.tier >= 0 ? 'Tier ' + it.tier : ''}</div>
    </div>`;
  }).join('') || '<p class="note">沒有符合的道具，換個關鍵字或放寬篩選試試。</p>';
}

function recipeLine(r, qty) {
  const outs = (r.outputs || []).map((o) => { const e = resolveRef(o); return e ? `${esc(displayName(e))} × ${o.quantity}` : ''; }).filter(Boolean).join('、');
  return `<li><span>${esc(r.name || r.asset_name || '配方')}</span><span class="qty">產出 ${outs}${qty ? ' · ' + qty : ''}</span></li>`;
}

function showDetail(itemId, opts = {}) {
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
    return `<li>${iconHTML(e)}<button type="button" data-goto="${e.kind}:${e.id}">${esc(displayName(e))}</button><span class="qty">× ${inp.quantity}</span></li>`;
  }).join('');
  $('#detail').innerHTML = `<button id="detail-close" type="button" class="detail-close">← 返回列表</button>` + itemCardHTML(ent) + `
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
  const closeBtn = $('#detail-close');
  if (closeBtn) closeBtn.addEventListener('click', closeDetail);
  if (opts.push !== false) pushItemURL(itemId);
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
// 另外，「排除材料」清單（excludedSet，可編輯）內的道具只要出現在配方 inputs，該配方同樣不採用；
// 某道具因此失去全部可用生產配方時，比照基礎道具當停點（最終表格列它本身、標示「基礎道具」，不再展開）。
// 同一道具多條可用配方時，確定性排序：show_in_progression 優先 → 材料全為原始物的配方優先
// （走「從原始物生產」的路線，而非把精煉品拆回去的逆向配方）→ input 種類少 → asset_name 排序。
// 展開時再加一層：優先選 input 不含目前路徑祖先的配方，避免資料中的循環配方（如粗糙皮革↔精煉粗糙皮革）繞圈；
// 全部候選都繞圈時才用 path 去重停下，並在樹上標示「循環參照」。
// 基礎道具：其（選定）生產配方的全部 input 都是原始物（Cargo，或沒有生產配方的道具）且至少 1 個 input；
// 另依使用者指定，預設清單額外加入瀝青（Pitch）與全部小瓶（name 含 Vial 的道具）——展開到它們為止，不再往下追；
// 反之，紡織品家族（name 以 ' Textile' 結尾的 10 項）依使用者指定自預設清單移除，規劃器會展開到其原料為止（仍可在編輯器手動加回）。
// 展開時遇到基礎道具或原始物就停，計入最終表格；用 path 去重防止循環配方無限展開。
const prodRecipesByOutput = new Map(); // key -> [recipe]（候選生產配方，已排序；實際選用時再依排除清單過濾）
let defaultBaseSet = new Set();
let baseSet = new Set();
let baseCustomized = false; // 使用者是否自訂過基礎清單（有存檔）；未自訂時，排除清單變更會連動重算預設基礎清單
const BASE_LS_KEY = 'bitcraft-planner-base-v4'; // v4：預設清單移除紡織品家族（name 以 ' Textile' 結尾的 10 項），故換 key 讓新預設生效
const EXTRA_BASE_KEYS = ['i:11009']; // 瀝青 Pitch（小瓶類於 computeDefaultBaseSet 依 name 含 'Vial' 自動加入）
// 排除材料：預設為地下城產出、極難獲得的 Hexite 木材殘片與遠古砂漿；清單可編輯，存 localStorage。
const DEFAULT_EXCLUDED_KEYS = ['i:1939049017', 'i:1903879412']; // Hexite Wood Fragment、Ancient Mortar
let excludedSet = new Set(DEFAULT_EXCLUDED_KEYS);
const EXCLUDED_LS_KEY = 'bitcraft-planner-excluded-v1';

function refKey(ref) {
  if (ref.type === 1) return 'c:' + ref.cargo_id;
  if (ref.type === 0) return 'i:' + ref.item_id;
  return ref.cargo_id != null ? 'c:' + ref.cargo_id : 'i:' + ref.item_id;
}
function keyToRef(key) {
  const [kind, id] = key.split(':');
  return kind === 'c' ? { item_id: null, cargo_id: Number(id) } : { item_id: Number(id), cargo_id: null };
}
function isPlannerExcludedRecipe(r) {
  const an = String(r.asset_name || r.name || '').toLowerCase();
  if (an.includes('unpack') || an.includes('package') || an.includes('reroll')) return true;
  for (const ref of [...(r.inputs || []), ...(r.outputs || [])]) {
    if (refKey(ref).startsWith('c:')) {
      const c = cargoById.get(Number(refKey(ref).slice(2)));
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
  computeDefaultBaseSet();
}
// 預設基礎清單：自動規則（選定配方的 inputs 全為原始物）＋使用者指定的瀝青與全部小瓶，
// 再扣掉使用者指定移除的紡織品家族（name 以 ' Textile' 結尾）。
// 排除清單變更後會重算（選定配方可能改變）。
function computeDefaultBaseSet() {
  defaultBaseSet = new Set();
  for (const key of prodRecipesByOutput.keys()) {
    if (key.startsWith('c:')) continue;
    const r = chosenRecipe(key);
    if (!r) continue;
    const ins = r.inputs || [];
    if (ins.length >= 1 && ins.every((inp) => isRawKey(refKey(inp)))) defaultBaseSet.add(key);
  }
  for (const it of DB.items) {
    if (String(it.name || '').includes('Vial')) defaultBaseSet.add('i:' + it.id);
  }
  for (const it of DB.items) {
    if (String(it.name || '').endsWith(' Textile')) defaultBaseSet.delete('i:' + it.id);
  }
  for (const k of EXTRA_BASE_KEYS) {
    if (itemsById.has(Number(k.slice(2)))) defaultBaseSet.add(k);
  }
}
// 配方 inputs 含任一排除材料 → 不採用（與 Unpack/Package/Reroll 排除同層）。
function recipeUsesExcluded(r) {
  return (r.inputs || []).some((inp) => excludedSet.has(refKey(inp)));
}
function usableRecipes(key) {
  const list = prodRecipesByOutput.get(key);
  return list ? list.filter((r) => !recipeUsesExcluded(r)) : [];
}
function chosenRecipe(key) {
  const list = usableRecipes(key);
  return list.length ? list[0] : null;
}
function recipeAllRaw(r) {
  const ins = r.inputs || [];
  return ins.length >= 1 && ins.every((inp) => isRawKey(refKey(inp)));
}
// 展開當下選配方：在確定性排序下，優先選 input 不含路徑祖先的配方（避免循環配方繞圈）。
function chosenRecipeForPath(key, path) {
  const list = usableRecipes(key);
  if (!list.length) return null;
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
  baseCustomized = false;
  try {
    const raw = localStorage.getItem(BASE_LS_KEY);
    if (raw) {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) {
        baseSet = new Set(arr.filter((k) => typeof k === 'string' && k.startsWith('i:') && itemsById.has(Number(k.slice(2)))));
        baseCustomized = true;
        return;
      }
    }
  } catch (e) { /* localStorage 不可用時用預設 */ }
  baseSet = new Set(defaultBaseSet);
}
function saveBaseSet() {
  baseCustomized = true;
  try { localStorage.setItem(BASE_LS_KEY, JSON.stringify([...baseSet])); } catch (e) { /* 忽略 */ }
}
function loadExcludedSet() {
  try {
    const raw = localStorage.getItem(EXCLUDED_LS_KEY);
    if (raw) {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) {
        excludedSet = new Set(arr.filter((k) => typeof k === 'string' && k.startsWith('i:') && itemsById.has(Number(k.slice(2)))));
        return;
      }
    }
  } catch (e) { /* localStorage 不可用時用預設 */ }
  excludedSet = new Set(DEFAULT_EXCLUDED_KEYS);
}
function saveExcludedSet() {
  try { localStorage.setItem(EXCLUDED_LS_KEY, JSON.stringify([...excludedSet])); } catch (e) { /* 忽略 */ }
}
// 排除清單變更後：存檔 → 重算預設基礎清單（未自訂基礎清單時連動套用）→ 重畫兩個編輯器
// → 有規劃目標時自動重算 → 成本計算同步以新排除清單重建引擎並重算。
function onExcludedChanged() {
  saveExcludedSet();
  computeDefaultBaseSet();
  if (!baseCustomized) baseSet = new Set(defaultBaseSet);
  renderBaseList();
  renderExcludedList();
  if (plannerTarget) runPlanner();
  refreshCostEngine();
}

// 展開：回傳樹節點。leaf 節點計入最終表格（leafType: 'base' 基礎道具 | 'raw' 直接採集）。
function expandPlan(key, qty, path) {
  const ent = resolveRef(keyToRef(key));
  const node = { key, qty, ent, recipe: null, runs: 0, produced: 0, children: [], leaf: false, leafType: null, cycle: false };
  if (key.startsWith('c:')) { node.leaf = true; node.leafType = 'raw'; return node; }
  if (baseSet.has(key)) { node.leaf = true; node.leafType = 'base'; return node; }
  const r = chosenRecipeForPath(key, path);
  if (!r || !(r.inputs || []).length) {
    node.leaf = true;
    // 有候選生產配方、但全被排除材料擋下（或配方無 inputs）→ 比照基礎道具停點，不再展開；
    // 真的沒有任何生產配方才是直接採集。
    node.leafType = prodRecipesByOutput.has(key) ? 'base' : 'raw';
    return node;
  }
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
    ? `${iconHTML(e)} ${esc(displayName(e))} <span class="qty-inline">× ${node.qty}</span>${e.name && e.zh !== e.name ? ` <span class="sub-name">${esc(e.name)}</span>` : ''}`
    : `${esc(node.key)} × ${node.qty}`;
  if (node.leaf) {
    return `<li><span class="tree-leaf">${head} <span class="${node.leafType === 'base' ? 'tag-base' : 'tag-raw'}">${typeLabel(node.leafType)}</span>${node.cycle ? ' <span class="sub-name">（循環參照，停止展開）</span>' : ''}</span></li>`;
  }
  const rec = node.recipe ? `<span class="tree-recipe">配方 ${esc(node.recipe.asset_name || node.recipe.name || '')} × ${node.runs} 次（產出 ${node.produced}）</span>` : '';
  return `<li><details open><summary>${head} ${rec}</summary><ul>${node.children.map(treeNodeHTML).join('')}</ul></details></li>`;
}

// ---- 材料總表 todo（蒐集追蹤） ----
// 勾選狀態存 localStorage，key 依「目標道具 id × 數量」分組：bitcraft-todo-<targetId>x<qty>，
// 值為已勾選材料 key 的 JSON 陣列（key 格式同 totals："i:<itemId>" 或 "c:<cargoId>"，避免 item/cargo id 撞號）。
// 重新規劃同一目標同數量時自動還原；數量不同視為另一組規劃。
let todoStorageKey = null;
let todoChecked = new Set();
function todoKeyFor(targetId, qty) { return `bitcraft-todo-${targetId}x${qty}`; }
function loadTodoChecked(storageKey) {
  try {
    const raw = localStorage.getItem(storageKey);
    if (raw) {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) return new Set(arr.filter((k) => typeof k === 'string'));
    }
  } catch (e) { /* localStorage 不可用時不還原 */ }
  return new Set();
}
function saveTodoChecked(storageKey, set) {
  try {
    if (set.size) localStorage.setItem(storageKey, JSON.stringify([...set]));
    else localStorage.removeItem(storageKey);
  } catch (e) { /* 忽略 */ }
}
function bindTodo(total) {
  const boxes = document.querySelectorAll('#todo-table input[type="checkbox"][data-todo-key]');
  const update = () => {
    let done = 0;
    boxes.forEach((b) => {
      const tr = b.closest('tr');
      if (b.checked) { done++; if (tr) tr.classList.add('done'); }
      else if (tr) tr.classList.remove('done');
    });
    const pct = total ? Math.round((done / total) * 100) : 0;
    const txt = $('#todo-progress-text');
    if (txt) txt.textContent = `已蒐集 ${done} / ${total} 項`;
    const fill = $('#todo-bar-fill');
    if (fill) fill.style.width = pct + '%';
    const pctEl = $('#todo-pct');
    if (pctEl) pctEl.textContent = pct + '%';
  };
  boxes.forEach((b) => b.addEventListener('change', () => {
    if (b.checked) todoChecked.add(b.dataset.todoKey);
    else todoChecked.delete(b.dataset.todoKey);
    saveTodoChecked(todoStorageKey, todoChecked);
    update();
  }));
  const clearBtn = $('#todo-clear');
  if (clearBtn) clearBtn.addEventListener('click', () => {
    todoChecked.clear();
    saveTodoChecked(todoStorageKey, todoChecked);
    boxes.forEach((b) => { b.checked = false; });
    update();
  });
  update();
}

// ---- 背包比對（社群 relay：relay.bitcraftsync.app，瀏覽器直連，不需 token） ----
// 流程：GET /player?name=<username> 搜玩家 → 抓三種持有來源並合併：
//   個人背包 GET /player/<entity_id>/inventory（必抓）
//   房屋倉庫 GET /player/<entity_id>/housing 的 buildings[].items（自動一併抓，預設範圍）
//   領地倉庫 GET /claim/<claim_id>/inventory 的 dimensions[].buildings[].items（選填，使用者選定領地後才抓）
// 領地倉庫計入前先查權限：GET /claim/<claim_id>/members 比對玩家成員列的
// inventory_permission／co_owner_permission／officer_permission，或玩家是領地 owner
// （GET /claim/<claim_id> 的 owner_player_entity_id）；無權限或查無成員紀錄 → 領地倉庫不計入並註明原因。
// 建築以 entity_id 去重：同一棟建築在房屋與領地兩個來源都出現時只算一次，以先處理的房屋倉庫為準。
// 房屋／領地任一來源抓取失敗不整批失敗：略過該來源並在摘要顯示警告，其餘來源照常比對。
// 持有量同時保留出處（provenance）：每個道具的持有拆成來源段 {source, label, qty}，
// 樹狀抵扣依 personal → housing → claim 順序消耗，「背包已有成品」清單逐項註明扣除地點。
// 持有量 key 沿用 totals 格式："i:<itemId>"（Item）／"c:<cargoId>"（Cargo），同 id 的 Item 與 Cargo 分開計。
// username 存 localStorage（bitcraft-inventory-username）、選定領地存 bitcraft-inventory-claim（{entity_id, name}），
// 方便下次自動帶入；背包資料本身不落地保存。
const RELAY_BASE = 'https://relay.bitcraftsync.app';
const INV_USER_LS_KEY = 'bitcraft-inventory-username';
const INV_CLAIM_LS_KEY = 'bitcraft-inventory-claim';
let invHoldings = null;   // Map key -> 合併後持有總量（未抓取時為 null）
let invProv = null;       // Map key -> [{source, label, qty}] 帶出處的持有（來源段依 personal→housing→claim 排序）
let invSources = null;    // { personal: Map, housing: Map|null, claim: Map|null } 各來源分項（失敗的來源為 null）
let invWarnings = [];     // 抓取失敗被略過的來源名稱（顯示在摘要警告）
let invPermNotes = [];    // 權限相關註記（完整句子，直接顯示在摘要警告區）
let invClaim = null;      // 使用者選定的領地 { entity_id, name }（未選為 null）
let invPlayer = null;     // { entity_id, username, region, signed_in, ... }
let invFetchedAt = null;  // Date
let currentRows = [];     // 最近一次規劃的材料總表 rows（{ent, qty, type}）

function addItemsToMap(map, items) {
  for (const it of items || []) {
    const key = it.item_type === 'Cargo' ? 'c:' + it.item_id : 'i:' + it.item_id;
    map.set(key, (map.get(key) || 0) + (Number(it.quantity) || 0));
  }
  return map;
}
function mergeHoldings(maps) {
  const out = new Map();
  for (const m of maps) {
    if (!m) continue;
    for (const [k, v] of m) out.set(k, (out.get(k) || 0) + v);
  }
  return out;
}
// ---- 出處（provenance）彙總 ----
// 容器標籤：name＋nickname（如『Logcraft Item Storage（Equipment）』）；個人背包容器用其 name（如 Pockets、Regional Bank (12)），無 name 時退回 category。
const SOURCE_LABEL = { personal: '個人背包', housing: '房屋倉庫', claim: '領地倉庫' };
function containerLabel(o) {
  const name = (o && (o.name || o.category)) || '未命名容器';
  return o && o.nickname ? `${name}（${o.nickname}）` : String(name);
}
function addItemsToProv(prov, items, source, label) {
  for (const it of items || []) {
    const qty = Number(it.quantity) || 0;
    if (qty <= 0) continue;
    const key = it.item_type === 'Cargo' ? 'c:' + it.item_id : 'i:' + it.item_id;
    if (!prov.has(key)) prov.set(key, []);
    const segs = prov.get(key);
    const seg = segs.find((s) => s.source === source && s.label === label);
    if (seg) seg.qty += qty;
    else segs.push({ source, label, qty });
  }
  return prov;
}
// 回傳 { totals: Map, prov: Map }：totals 為該來源的持有總量，prov 保留每個容器的出處段。
function aggregateInventoryProv(data) {
  const totals = new Map();
  const prov = new Map();
  for (const inv of (data && data.inventories) || []) {
    addItemsToMap(totals, inv.items);
    addItemsToProv(prov, inv.items, 'personal', containerLabel(inv));
  }
  return { totals, prov };
}
// 建築版（房屋／領地共用）：seen 去重規則同 aggregateBuildings，同棟建築只在先處理的來源出現。
function aggregateBuildingsProv(buildings, seen, source) {
  const totals = new Map();
  const prov = new Map();
  for (const b of buildings || []) {
    const bid = b && b.entity_id != null ? String(b.entity_id) : null;
    if (bid && seen) {
      if (seen.has(bid)) continue;
      seen.add(bid);
    }
    addItemsToMap(totals, b && b.items);
    addItemsToProv(prov, b && b.items, source, containerLabel(b || {}));
  }
  return { totals, prov };
}
// 合併多個來源的 prov：依傳入順序（personal → housing → claim）串接來源段，同 source+label 合併數量。
function mergeProvHoldings(provMaps) {
  const out = new Map();
  for (const pm of provMaps) {
    if (!pm) continue;
    for (const [k, segs] of pm) {
      if (!out.has(k)) out.set(k, []);
      const arr = out.get(k);
      for (const s of segs) {
        const seg = arr.find((x) => x.source === s.source && x.label === s.label);
        if (seg) seg.qty += s.qty;
        else arr.push({ source: s.source, label: s.label, qty: s.qty });
      }
    }
  }
  return out;
}
function sourceStats(map) {
  let total = 0;
  for (const v of map.values()) total += v;
  return { distinct: map.size, total };
}
// 名稱搜尋可能回多筆：優先精確比對 username（不分大小寫）；只有一筆時直接用；
// 多筆且無精確命中時回傳 candidates 讓使用者點選。
function pickPlayer(players, query) {
  const q = String(query || '').trim().toLowerCase();
  const exact = players.filter((p) => String(p.username || '').toLowerCase() === q);
  if (exact.length) return { player: exact[0], candidates: null };
  if (players.length === 1) return { player: players[0], candidates: null };
  return { player: null, candidates: players };
}
// ---- 樹狀感知比對 ----
// 不是拿背包量直接比最終材料總表，而是由樹根開始 top-down 分配持有量：
// 每個節點先用該道具的持有餘額抵扣（同一道具出現在多個分支時共用同一個餘額池，
// 總分配不超過持有量）；節點被完全抵扣時整個子樹剪除、下層不再計入需求；
// 部分抵扣時依剩餘需求重算製作次數（runs = ceil(剩餘需求 / 每 run 產出)），
// 子節點需求以整數運算縮放（子需求 = 每 run 用量 × 剩餘 runs），不用浮點硬乘。
// 葉節點（基礎道具／直接採集）同樣先抵扣，剩餘量才計入還缺。
// 持有池是「帶出處的持有」：Map key -> [{source, label, qty}]，來源段已依 personal → housing → claim 排序，
// 分配時由前往後消耗來源段，並把每個節點實際動用的來源段明細記進 allocations（同容器合併數量）。
// 回傳：
//   allocations — 所有被分配到抵扣的節點（依 key 彙總：{key, ent, need, alloc, sources:[{source, label, qty}]}），供「背包已有成品」清單顯示
//   rowsCmp     — 與材料總表 rows 對齊的比對結果 {ent, qty(總需求), type, covered(抵扣), lack(還缺), ready}
let currentCmpRows = null;   // 最近一次規劃在有背包資料時的 rowsCmp（無背包資料時為 null）
let currentAllocations = []; // 最近一次比對的 allocations
function allocatePlanNode(node, pool, allocByKey, remaining) {
  let rec = allocByKey.get(node.key);
  if (!rec) { rec = { key: node.key, ent: node.ent, need: 0, alloc: 0, sources: new Map() }; allocByKey.set(node.key, rec); }
  rec.need += node.qty;
  let want = node.qty;
  const segs = pool.get(node.key) || [];
  for (const seg of segs) {
    if (want <= 0) break;
    if (seg.qty <= 0) continue;
    const take = Math.min(want, seg.qty);
    seg.qty -= take;
    want -= take;
    rec.alloc += take;
    const sk = seg.source + '|' + seg.label;
    if (!rec.sources.has(sk)) rec.sources.set(sk, { source: seg.source, label: seg.label, qty: 0 });
    rec.sources.get(sk).qty += take;
  }
  const rest = want;
  if (rest <= 0) return; // 完全抵扣：整個子樹剪除
  if (node.leaf || !node.children.length) {
    remaining.set(node.key, (remaining.get(node.key) || 0) + rest);
    return;
  }
  const outQty = node.runs > 0 ? node.produced / node.runs : 1; // produced = 每 run 產出 × runs，整除
  const remRuns = Math.ceil(rest / outQty);
  for (const ch of node.children) {
    // ch.qty = 每 run 用量 × 原 runs；改以剩餘 runs 計：每 run 用量 × remRuns（整數運算）
    const scaledQty = Math.round((ch.qty * remRuns) / node.runs);
    if (scaledQty > 0) allocatePlanNode({ ...ch, qty: scaledQty }, pool, allocByKey, remaining);
  }
}
function comparePlanWithInventory(tree, rows, provHoldings) {
  // 持有池：深拷貝來源段（消耗時不動到 invProv 本身）
  const pool = new Map();
  for (const [k, segs] of provHoldings || []) pool.set(k, segs.map((s) => ({ ...s })));
  const allocByKey = new Map();
  const remaining = new Map(); // 葉 key -> 抵扣後剩餘需求
  if (tree) allocatePlanNode(tree, pool, allocByKey, remaining);
  const rowsCmp = rows.map(({ ent, qty, type }) => {
    const lack = Math.max(0, remaining.get(ent.key) || 0);
    return { ent, qty, type, covered: qty - lack, lack, ready: lack === 0 };
  });
  const allocations = [...allocByKey.values()].filter((a) => a.alloc > 0)
    .map((a) => ({ key: a.key, ent: a.ent, need: a.need, alloc: a.alloc, sources: [...a.sources.values()].filter((s) => s.qty > 0) }));
  return { rowsCmp, allocations };
}
async function relayFetchJSON(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`relay 回應 HTTP ${r.status}`);
  return r.json();
}
function setInvMsg(text, isError) {
  const el = $('#inv-msg');
  if (!el) return;
  el.textContent = text || '';
  el.classList.toggle('error', !!isError);
}
function renderInvSummary() {
  const box = $('#inv-summary');
  if (!box) return;
  if (!invPlayer || !invHoldings) { box.innerHTML = ''; return; }
  const timeStr = invFetchedAt ? invFetchedAt.toLocaleString('zh-TW', { hour12: false }) : '';
  let html = `<p class="inv-player">玩家：<strong>${esc(invPlayer.username)}</strong>（Region ${esc(String(invPlayer.region ?? '—'))}${invPlayer.signed_in ? ' · 在線' : ''}）· 抓取時間：${esc(timeStr)}</p>`;
  if (invSources) {
    const fmtSrc = (label, m) => { const s = sourceStats(m); return `${label} ${s.distinct} 種（共 ${s.total.toLocaleString('zh-TW')} 個）`; };
    const parts = [];
    if (invSources.personal) parts.push(fmtSrc('個人背包', invSources.personal));
    if (invSources.housing) parts.push(fmtSrc('房屋倉庫', invSources.housing));
    if (invClaim && invSources.claim) parts.push(fmtSrc(`領地倉庫「${invClaim.name}」`, invSources.claim));
    if (parts.length) html += `<p>持有來源：${parts.join(' ／ ')}</p>`;
  }
  if (invWarnings.length) {
    html += `<p class="inv-warn">⚠ ${esc(invWarnings.join('、'))} 抓取失敗，未計入本次比對；其餘來源已照常比對。</p>`;
  }
  for (const note of invPermNotes) {
    html += `<p class="inv-warn">⚠ ${esc(note)}</p>`;
  }
  if (plannerTarget && currentRows.length) {
    const ready = (currentCmpRows || []).filter((r) => r.ready).length;
    html += `<p>與材料總表比對：<strong>${ready} / ${currentRows.length} 項已備齊</strong>（背包已有的成品會先抵扣其下層需求），總表已加上「持有／抵扣／還缺」欄，被抵扣的成品列在總表上方的「背包已有成品」區。</p>
      <button id="inv-autocheck" type="button">依背包自動勾選備齊項</button>`;
  } else {
    html += '<p class="note">已抓到背包。請先在上方選擇目標成品並執行規劃，比對結果會顯示在材料總表的「持有／抵扣／還缺」欄。</p>';
  }
  html += '<p class="note">資料來源：relay.bitcraftsync.app（社群 relay 鏡像，可能有延遲）。</p>';
  box.innerHTML = html;
  const btn = $('#inv-autocheck');
  if (btn) btn.addEventListener('click', autoCheckFromInventory);
}
function autoCheckFromInventory() {
  if (!invHoldings || !currentRows.length || !todoStorageKey) return;
  if (!currentCmpRows) runPlanner(); // 尚未比對過時先重算（runPlanner 會產生樹狀比對結果）
  for (const r of currentCmpRows || []) {
    if (r.ready) todoChecked.add(r.ent.key); // 勾選所有還缺 = 0 的材料列
  }
  saveTodoChecked(todoStorageKey, todoChecked);
  runPlanner(); // 重新渲染總表，勾選狀態與進度會依儲存的 todoChecked 還原
  setInvMsg('已依背包自動勾選備齊的項目。');
}
// 領地權限檢查：比對玩家在領地成員列的權限旗標，或玩家是否為領地 owner。
// 成員命中方式：player_entity_id 與玩家全域 entity_id 相等，或 user_name 與 username 不分大小寫相等（擇一命中）。
// 有權限 = inventory_permission / co_owner_permission / officer_permission 任一為 true，或玩家是領地 owner。
// members 抓取失敗會 throw（由呼叫端比照來源失敗處理）；claim 詳情抓取失敗只視為無法確認 owner，不整批失敗。
async function checkClaimAccess(player, claim) {
  const cid = encodeURIComponent(claim.entity_id);
  const membersData = await relayFetchJSON(`${RELAY_BASE}/claim/${cid}/members`);
  const claimData = await relayFetchJSON(`${RELAY_BASE}/claim/${cid}`).catch(() => null);
  const members = (membersData && membersData.members) || [];
  const pidStr = String(player.entity_id);
  const uname = String(player.username || '').toLowerCase();
  const member = members.find((m) => String(m.player_entity_id) === pidStr
    || String(m.user_name || '').toLowerCase() === uname);
  const isOwner = !!claimData && String(claimData.owner_player_entity_id) === pidStr;
  const allowed = isOwner || !!(member && (member.inventory_permission || member.co_owner_permission || member.officer_permission));
  return { allowed, memberFound: !!member, isOwner };
}
async function loadInventoryFor(player) {
  setInvMsg(`找到玩家 ${player.username}，正在抓取背包與倉庫…`);
  const pid = encodeURIComponent(player.entity_id);
  // 個人背包是必要來源，失敗就整批失敗（沿用原行為，錯誤由呼叫端顯示）
  const personalData = await relayFetchJSON(`${RELAY_BASE}/player/${pid}/inventory`);
  const personal = aggregateInventoryProv(personalData);
  const sources = { personal: personal.totals, housing: null, claim: null };
  const provs = { personal: personal.prov, housing: null, claim: null };
  const warnings = [];
  const permNotes = [];
  const seenBuildings = new Set(); // 建築去重：房屋先處理，領地後處理，同棟只算一次（以房屋為準）
  // 房屋倉庫：自動一併抓，失敗只警告、略過
  try {
    const h = await relayFetchJSON(`${RELAY_BASE}/player/${pid}/housing`);
    if (h && h.status && h.status !== 'ok') throw new Error(`housing 回應 status=${h.status}`);
    const hp = aggregateBuildingsProv(h && h.buildings, seenBuildings, 'housing');
    sources.housing = hp.totals;
    provs.housing = hp.prov;
  } catch (e) { warnings.push('房屋倉庫'); }
  // 領地倉庫：有選定領地才抓；先查權限，有權限才抓 inventory 並計入，無權限註明原因、領地不計入
  if (invClaim) {
    try {
      const access = await checkClaimAccess(player, invClaim);
      if (!access.allowed) {
        permNotes.push(`你在領地「${invClaim.name}」沒有倉庫存取權限，領地倉庫未計入`);
      } else {
        const c = await relayFetchJSON(`${RELAY_BASE}/claim/${encodeURIComponent(invClaim.entity_id)}/inventory`);
        const buildings = [];
        for (const dim of (c && c.dimensions) || []) buildings.push(...(dim.buildings || []));
        const cp = aggregateBuildingsProv(buildings, seenBuildings, 'claim');
        sources.claim = cp.totals;
        provs.claim = cp.prov;
      }
    } catch (e) { warnings.push(`領地倉庫「${invClaim.name}」`); }
  }
  invSources = sources;
  invWarnings = warnings;
  invPermNotes = permNotes;
  invHoldings = mergeHoldings([sources.personal, sources.housing, sources.claim]);
  invProv = mergeProvHoldings([provs.personal, provs.housing, provs.claim]);
  invPlayer = player;
  invFetchedAt = new Date();
  const msgs = [];
  if (warnings.length) msgs.push(`背包已抓取，但 ${warnings.join('、')} 抓取失敗，未計入本次比對。`);
  for (const n of permNotes) msgs.push(n + '。');
  setInvMsg(msgs.join(' '));
  renderInvSummary();
  if (plannerTarget) runPlanner(); // 已有規劃時重畫總表，補上持有／還缺欄
}
// ---- 領地倉庫（選填）：搜尋領地 → 點選 → 存 localStorage，下次抓背包自動一併抓取 ----
function loadSavedClaim() {
  try {
    const s = localStorage.getItem(INV_CLAIM_LS_KEY);
    if (!s) return;
    const o = JSON.parse(s);
    if (o && o.entity_id) invClaim = { entity_id: String(o.entity_id), name: String(o.name || '') };
  } catch (e) { /* 忽略 */ }
}
function saveClaim() {
  try {
    if (invClaim) localStorage.setItem(INV_CLAIM_LS_KEY, JSON.stringify(invClaim));
    else localStorage.removeItem(INV_CLAIM_LS_KEY);
  } catch (e) { /* 忽略 */ }
}
function renderClaimSelected() {
  const box = $('#inv-claim-selected');
  if (!box) return;
  if (invClaim) {
    box.innerHTML = `<p>已選領地倉庫：<strong>${esc(invClaim.name)}</strong> <button id="inv-claim-clear" type="button">清除／更換領地</button></p>
      <p class="note">領地倉庫為成員共用，計入的是領地內可用總量。抓取背包時會自動一併抓取；計入前會先檢查你在該領地的倉庫存取權限，沒有權限就不計入並註明原因。</p>`;
    $('#inv-claim-clear').addEventListener('click', async () => {
      invClaim = null;
      saveClaim();
      renderClaimSelected();
      if (invPlayer) { // 已有比對結果時，移除領地來源後重抓重比
        try { await loadInventoryFor(invPlayer); }
        catch (err) { setInvMsg('重新抓取失敗：' + err.message, true); }
      }
    });
  } else {
    box.innerHTML = '<p class="note">尚未選擇領地倉庫（選填）。領地倉庫為成員共用，計入的是領地內可用總量。</p>';
  }
}
async function onSearchClaim() {
  const input = $('#inv-claim-q');
  const q = input.value.trim();
  const box = $('#inv-claim-candidates');
  box.innerHTML = '';
  if (!q) { setInvMsg('請先輸入領地名稱關鍵字。', true); input.focus(); return; }
  const btn = $('#inv-claim-search');
  btn.disabled = true; btn.textContent = '搜尋中…';
  try {
    const claims = await relayFetchJSON(`${RELAY_BASE}/claim?name=${encodeURIComponent(q)}`);
    if (!Array.isArray(claims) || !claims.length) {
      setInvMsg(`查無領地「${q}」，請確認名稱是否正確。`, true);
      return;
    }
    setInvMsg(`找到 ${claims.length} 個領地，請點選要計入的領地倉庫：`);
    box.innerHTML = claims.slice(0, 12).map((c, i) => `<button type="button" data-claim-cand="${i}">${esc(c.name || '')}<span class="sub-name">Region ${esc(String(c.region ?? '—'))} · Tier ${esc(String(c.tier ?? '—'))} · 領主 ${esc(c.owner_player_username || '—')}</span></button>`).join('');
    box.querySelectorAll('[data-claim-cand]').forEach((b) => b.addEventListener('click', async () => {
      const c = claims[Number(b.dataset.claimCand)];
      box.innerHTML = '';
      invClaim = { entity_id: String(c.entity_id), name: String(c.name || '') };
      saveClaim();
      renderClaimSelected();
      if (invPlayer) { // 已抓過背包：帶入領地倉庫重抓重比
        const fb = $('#inv-fetch');
        if (fb) { fb.disabled = true; fb.textContent = '抓取中…'; }
        try { await loadInventoryFor(invPlayer); }
        catch (err) { setInvMsg('重新抓取失敗：' + err.message + '（relay 可能暫時無法連線，請稍後再試）', true); }
        finally { if (fb) { fb.disabled = false; fb.textContent = '抓取背包'; } }
      } else {
        setInvMsg(`已選擇領地「${invClaim.name}」，下次抓取背包時會一併計入領地倉庫。`);
      }
    }));
  } catch (err) {
    setInvMsg('搜尋領地失敗：' + err.message + '（relay 可能暫時無法連線，請稍後再試）', true);
  } finally {
    btn.disabled = false; btn.textContent = '搜尋領地';
  }
}
function renderInvCandidates(players) {
  const box = $('#inv-candidates');
  box.innerHTML = players.map((p, i) => `<button type="button" data-inv-cand="${i}">${esc(p.username)}<span class="sub-name">Region ${esc(String(p.region ?? '—'))}${p.signed_in ? ' · 在線' : ''}</span></button>`).join('');
  box.querySelectorAll('[data-inv-cand]').forEach((b) => b.addEventListener('click', async () => {
    box.innerHTML = '';
    const btn = $('#inv-fetch');
    if (btn) { btn.disabled = true; btn.textContent = '抓取中…'; }
    try { await loadInventoryFor(players[Number(b.dataset.invCand)]); }
    catch (err) { setInvMsg('抓取背包失敗：' + err.message + '（relay 可能暫時無法連線，請稍後再試）', true); }
    finally { if (btn) { btn.disabled = false; btn.textContent = '抓取背包'; } }
  }));
}
async function onFetchInventory() {
  const input = $('#inv-username');
  const name = input.value.trim();
  $('#inv-candidates').innerHTML = '';
  if (!name) { setInvMsg('請先輸入 username。', true); input.focus(); return; }
  try { localStorage.setItem(INV_USER_LS_KEY, name); } catch (e) { /* 忽略 */ }
  const btn = $('#inv-fetch');
  btn.disabled = true; btn.textContent = '抓取中…';
  setInvMsg('搜尋玩家中…');
  try {
    const players = await relayFetchJSON(`${RELAY_BASE}/player?name=${encodeURIComponent(name)}`);
    if (!Array.isArray(players) || !players.length) {
      setInvMsg(`查無玩家「${name}」，請確認 username 是否正確。`, true);
      return;
    }
    const { player, candidates } = pickPlayer(players, name);
    if (!player) {
      setInvMsg(`找到 ${candidates.length} 位名稱相近的玩家，請點選正確的一位：`);
      renderInvCandidates(candidates);
      return;
    }
    await loadInventoryFor(player);
  } catch (err) {
    setInvMsg('抓取失敗：' + err.message + '（relay 可能暫時無法連線，請稍後再試）', true);
  } finally {
    btn.disabled = false; btn.textContent = '抓取背包';
  }
}
function bindInventory() {
  const input = $('#inv-username');
  if (!input) return;
  try {
    const saved = localStorage.getItem(INV_USER_LS_KEY);
    if (saved) input.value = saved;
  } catch (e) { /* 忽略 */ }
  $('#inv-fetch').addEventListener('click', onFetchInventory);
  input.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') onFetchInventory(); });
  loadSavedClaim();
  renderClaimSelected();
  const claimBtn = $('#inv-claim-search');
  if (claimBtn) claimBtn.addEventListener('click', onSearchClaim);
  const claimInput = $('#inv-claim-q');
  if (claimInput) claimInput.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') onSearchClaim(); });
}

// ---- 規劃結果表格排序 ----
// 點「最終清單」與「材料總表」的欄位標題排序，再點一次切換升／降冪。
// 狀態存 localStorage（bitcraft-plan-sort），跨規劃與重整保留；預設為總數量由大到小（與舊版行為相同）。
const PLAN_SORT_KEY = 'bitcraft-plan-sort';
const SORT_DEFAULT_DIR = { name: 1, tier: 1, type: 1, done: 1, qty: -1, covered: -1, lack: -1 };
let planSort = (() => {
  try {
    const s = JSON.parse(localStorage.getItem(PLAN_SORT_KEY));
    if (s && typeof s.key === 'string' && (s.dir === 1 || s.dir === -1)) return s;
  } catch (e) { /* 忽略 */ }
  return { key: 'qty', dir: -1 };
})();
function savePlanSort() { try { localStorage.setItem(PLAN_SORT_KEY, JSON.stringify(planSort)); } catch (e) { /* 忽略 */ } }
function planSortValue(r, key) {
  const e = r.ent;
  switch (key) {
    case 'name': return displayName(e);
    case 'tier': return e.tier != null && e.tier >= 0 ? e.tier : -1;
    case 'type': return r.type === 'base' ? 0 : 1; // 基礎道具排在直接採集前
    case 'qty': return r.qty;
    case 'covered': return r.covered || 0;
    case 'lack': return r.lack != null ? r.lack : r.qty; // 無背包比對時以總數量代替
    case 'done': return todoChecked.has(e.key) ? 1 : 0; // 升冪＝未完成在前
    default: return 0;
  }
}
function sortedPlanRows(list) {
  const { key, dir } = planSort;
  return [...list].sort((a, b) => {
    const va = planSortValue(a, key), vb = planSortValue(b, key);
    const c = (typeof va === 'string' || typeof vb === 'string') ? String(va).localeCompare(String(vb)) : va - vb;
    if (c !== 0) return c * dir;
    return (b.qty - a.qty) || displayName(a.ent).localeCompare(displayName(b.ent)); // 次排序固定：數量多在前、再依名稱（不受升降冪影響）
  });
}
function sortTh(key, label, cls) {
  const active = planSort.key === key;
  const arrow = active ? (planSort.dir === 1 ? ' ▲' : ' ▼') : '';
  return `<th class="${cls || ''}${active ? ' sorted' : ''}" data-sort="${key}" title="點擊排序">${label}${arrow}</th>`;
}

let plannerTarget = null;
function runPlanner() {
  if (!plannerTarget) { $('#p-result').innerHTML = '<p class="note">先在上方搜尋並點選一個成品。</p>'; return; }
  const qty = Math.max(1, Number($('#p-qty').value) || 1);
  const tree = expandPlan(plannerTarget.key, qty, new Set());
  const totals = new Map();
  collectTotals(tree, totals);
  const ent = resolveRef(keyToRef(plannerTarget.key));
  $('#p-target').innerHTML = `目標：<strong>${esc(displayName(ent))} × ${qty}</strong>`;
  const rows = [...totals.values()].filter((t) => t.ent).sort((a, b) => (b.qty - a.qty) || displayName(a.ent).localeCompare(displayName(b.ent)));
  todoStorageKey = todoKeyFor(plannerTarget.key.startsWith('c:') ? 'c' + plannerTarget.id : plannerTarget.id, qty);
  todoChecked = loadTodoChecked(todoStorageKey);
  currentRows = rows;
  // 有背包資料時做樹狀感知比對：背包已有的成品先抵扣其下層需求，還缺以抵扣後為準。
  let cmp = null;
  currentCmpRows = null;
  currentAllocations = [];
  if (invHoldings) {
    cmp = comparePlanWithInventory(tree, rows, invProv);
    currentCmpRows = cmp.rowsCmp;
    currentAllocations = cmp.allocations;
    // 葉材料被完全抵扣（還缺 = 0）→ 同步勾進 todo 勾選（沿用 todoChecked 機制與同一組儲存 key）
    let changed = false;
    for (const r of cmp.rowsCmp) {
      if (r.ready && !todoChecked.has(r.ent.key)) { todoChecked.add(r.ent.key); changed = true; }
    }
    if (changed) saveTodoChecked(todoStorageKey, todoChecked);
  }
  const viewRows = sortedPlanRows(rows);
  const viewCmpRows = cmp ? sortedPlanRows(cmp.rowsCmp) : null;
  $('#p-result').innerHTML = `
    <div class="plan-actions"><button id="plan-copy" type="button">🔗 複製此規劃的連結</button><span class="note">連結含目標與數量（?plan=道具id&amp;qty=數量），打開即還原這個規劃畫面。</span></div>
    <div class="d-sec"><h3>最終清單 — 基礎道具與直接採集物（${rows.length} 種）</h3>
      <table class="plan-table"><thead><tr><th></th>${sortTh('name', '名稱')}${sortTh('tier', 'Tier')}${sortTh('type', '類型')}${sortTh('qty', '總數量', 'qty-cell')}</tr></thead>
      <tbody>${viewRows.map(({ ent: e, qty: q, type }) => `<tr>
        <td>${iconHTML(e)}</td>
        <td>${esc(displayName(e))}${e.name && e.zh !== e.name ? `<div class="sub-name">${esc(e.name)}</div>` : ''}</td>
        <td>${e.tier != null && e.tier >= 0 ? e.tier : '—'}</td>
        <td><span class="${type === 'base' ? 'tag-base' : 'tag-raw'}">${typeLabel(type)}</span></td>
        <td class="qty-cell">× ${q}</td></tr>`).join('')}</tbody></table>
    </div>
    <div class="d-sec"><h3>展開明細（樹狀）</h3>
      <ul class="tree">${treeNodeHTML(tree)}</ul>
    </div>
    ${cmp && currentAllocations.length ? `<div class="d-sec owned-sec"><h3>背包已有成品 — 已抵扣（${currentAllocations.length} 項）</h3>
      <p class="note">以下道具在玩家 ${esc(invPlayer ? invPlayer.username : '')} 的持有（個人背包＋房屋倉庫＋已選領地倉庫）中已有存貨，已由樹狀上層先行抵扣：被抵扣成品底下的材料需求會同步扣除，不必重複準備。每項下方註明實際扣除地點（來源與容器）。</p>
      <table class="plan-table todo-table owned-table"><thead><tr><th class="todo-check-cell">完成</th><th></th><th>名稱</th><th class="qty-cell">需求</th><th class="qty-cell">抵扣</th><th>狀態</th></tr></thead>
      <tbody>${currentAllocations.map((a) => { const e = a.ent; const full = a.alloc >= a.need; const srcText = (a.sources || []).map((s) => `${SOURCE_LABEL[s.source] || s.source}『${esc(s.label)}』×${s.qty}`).join('、'); return `<tr>
        <td class="todo-check-cell"><input type="checkbox" checked disabled aria-label="${esc(e ? displayName(e) : a.key)} 已抵扣"></td>
        <td>${e ? iconHTML(e) : ''}</td>
        <td>${e ? esc(displayName(e)) : esc(a.key)}${e && e.name && e.zh !== e.name ? `<div class="sub-name">${esc(e.name)}</div>` : ''}${srcText ? `<div class="sub-name alloc-src">來自：${srcText}</div>` : ''}</td>
        <td class="qty-cell">× ${a.need}</td>
        <td class="qty-cell">× ${a.alloc}</td>
        <td>${full ? '<span class="tag-ready">完全抵扣</span>' : '<span class="tag-partial">部分抵扣</span>'}</td></tr>`; }).join('')}</tbody></table>
    </div>` : ''}
    <div class="d-sec todo-sec"><h3>材料總表 — 蒐集追蹤（Todo）</h3>
      <p class="note">把這次規劃需要的全部材料當成待辦清單：蒐集到一項就勾起來。勾選狀態會存在瀏覽器（localStorage），同一目標、同數量重新規劃時自動還原。點欄位標題可排序（完成／名稱／Tier／類型／總需求／持有・抵扣／還缺），再點一次切換升降冪，最終清單同步套用同一排序。${cmp && invPlayer ? `目前正與玩家 ${esc(invPlayer.username)} 的背包比對中：背包已有的成品會先抵扣其下層需求，見「總需求／持有・抵扣／還缺」欄；還缺為 0 的材料會自動勾選。` : ''}</p>
      <div class="todo-progress">
        <span id="todo-progress-text">已蒐集 0 / ${rows.length} 項</span>
        <div class="todo-bar"><div id="todo-bar-fill" class="todo-bar-fill"></div></div>
        <span id="todo-pct" class="todo-pct">0%</span>
        <button id="todo-clear" type="button">清除勾選</button>
      </div>
      <table class="plan-table todo-table" id="todo-table"><thead><tr>${sortTh('done', '完成', 'todo-check-cell')}<th></th>${sortTh('name', '名稱')}${sortTh('tier', 'Tier')}${sortTh('type', '類型')}${sortTh('qty', cmp ? '總需求' : '總數量', 'qty-cell')}${cmp ? sortTh('covered', '持有／抵扣', 'qty-cell') + sortTh('lack', '還缺', 'qty-cell') : ''}</tr></thead>
      <tbody>${(cmp ? viewCmpRows : viewRows).map((r) => { const e = r.ent, q = r.qty, type = r.type; return `<tr${todoChecked.has(e.key) ? ' class="done"' : ''}>
        <td class="todo-check-cell"><input type="checkbox" data-todo-key="${esc(e.key)}"${todoChecked.has(e.key) ? ' checked' : ''} aria-label="標記 ${esc(displayName(e))} 已蒐集"></td>
        <td>${iconHTML(e)}</td>
        <td class="todo-name">${esc(displayName(e))}${e.name && e.zh !== e.name ? `<div class="sub-name">${esc(e.name)}</div>` : ''}</td>
        <td>${e.tier != null && e.tier >= 0 ? e.tier : '—'}</td>
        <td><span class="${type === 'base' ? 'tag-base' : 'tag-raw'}">${typeLabel(type)}</span></td>
        <td class="qty-cell">× ${q}</td>${cmp ? `<td class="qty-cell">${r.covered}</td><td class="qty-cell">${r.ready ? `0 <span class="tag-ready">已備齊</span>` : r.lack}</td>` : ''}</tr>`; }).join('')}</tbody></table>
    </div>`;
  bindTodo(rows.length);
  bindCopyLink();
  renderInvSummary();
}
function bindPlanner() {
  $('#p-result').addEventListener('click', (ev) => {
    const th = ev.target.closest('th[data-sort]');
    if (!th) return;
    const key = th.dataset.sort;
    if (planSort.key === key) planSort.dir = -planSort.dir;
    else planSort = { key, dir: SORT_DEFAULT_DIR[key] || 1 };
    savePlanSort();
    if (plannerTarget) runPlanner();
  });
  const plannerSuggest = makeSuggest($('#p-q'), $('#p-suggest'), {
    initialShown: 8,
    isSelectable: (e) => e.kind === 'item' || e.kind === 'cargo',
    disabledNote: () => '建築物僅供查詢，規劃器不支援',
    onSelect: (e) => {
      plannerTarget = { key: e.key, id: e.id };
      $('#p-q').value = displayName(e);
      plannerSuggest.clear();
      runPlanner();
      pushPlanURL();
    },
  });
  $('#p-q').addEventListener('input', () => {
    const q = $('#p-q').value.trim();
    if (!q) { plannerSuggest.clear(); return; }
    plannerSuggest.update(SearchCore.search(getAllSearchEnts(), q));
  });
  $('#p-go').addEventListener('click', () => { runPlanner(); pushPlanURL(); });
  $('#p-qty').addEventListener('change', () => { if (plannerTarget) { runPlanner(); pushPlanURL(); } });
}

// ---- 基礎道具清單編輯 ----
function renderBaseList() {
  $('#base-count').textContent = baseSet.size.toLocaleString();
  const q = ($('#base-q').value || '').trim();
  const entries = [...baseSet].map((k) => resolveRef(keyToRef(k))).filter(Boolean)
    .sort((a, b) => ((a.tier ?? 99) - (b.tier ?? 99)) || displayName(a).localeCompare(displayName(b)));
  const filtered = SearchCore.search(entries, q);
  const shown = filtered.slice(0, 200);
  $('#base-list').innerHTML =
    shown.map((e) => `<div class="base-row">${iconHTML(e)}<span>${esc(displayName(e))}</span><span class="sub-name">${esc(e.name || '')}</span><span class="sub-name">${e.tier != null && e.tier >= 0 ? 'Tier ' + e.tier : ''}</span><button type="button" data-remove="${esc(e.key)}">移除</button></div>`).join('') +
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
  const baseSuggest = makeSuggest($('#base-add-q'), $('#base-add-suggest'), {
    initialShown: 8,
    onSelect: (e) => {
      baseSet.add(e.key);
      saveBaseSet();
      $('#base-add-q').value = '';
      baseSuggest.clear();
      renderBaseList();
      if (plannerTarget) runPlanner();
    },
  });
  $('#base-add-q').addEventListener('input', () => {
    const q = $('#base-add-q').value.trim();
    if (!q) { baseSuggest.clear(); return; }
    baseSuggest.update(SearchCore.search(getAllSearchEnts().filter((e) => e.kind === 'item' && !baseSet.has(e.key)), q));
  });
  $('#base-reset').addEventListener('click', () => {
    baseSet = new Set(defaultBaseSet);
    saveBaseSet();
    renderBaseList();
    if (plannerTarget) runPlanner();
  });
}

// ---- 排除材料清單編輯（UI 比照基礎清單編輯器） ----
function renderExcludedList() {
  const countEl = $('#excl-count');
  if (!countEl) return;
  countEl.textContent = excludedSet.size.toLocaleString();
  const q = ($('#excl-q').value || '').trim();
  const entries = [...excludedSet].map((k) => resolveRef(keyToRef(k))).filter(Boolean)
    .sort((a, b) => ((a.tier ?? 99) - (b.tier ?? 99)) || displayName(a).localeCompare(displayName(b)));
  const filtered = SearchCore.search(entries, q);
  const shown = filtered.slice(0, 200);
  $('#excl-list').innerHTML =
    shown.map((e) => `<div class="base-row">${iconHTML(e)}<span>${esc(displayName(e))}</span><span class="sub-name">${esc(e.name || '')}</span><span class="sub-name">${e.tier != null && e.tier >= 0 ? 'Tier ' + e.tier : ''}</span><button type="button" data-excl-remove="${esc(e.key)}">移除</button></div>`).join('') +
    (filtered.length > shown.length ? `<p class="note">共 ${filtered.length} 項符合，只顯示前 ${shown.length} 項，用篩選縮小範圍。</p>` : '') +
    (!filtered.length ? '<p class="note">清單是空的，或沒有符合篩選的項目。</p>' : '');
}
function bindExcludedEditor() {
  if (!$('#excl-list')) return;
  renderExcludedList();
  $('#excl-q').addEventListener('input', renderExcludedList);
  $('#excl-list').addEventListener('click', (ev) => {
    const btn = ev.target.closest('button[data-excl-remove]');
    if (!btn) return;
    excludedSet.delete(btn.dataset.exclRemove);
    onExcludedChanged();
  });
  const exclSuggest = makeSuggest($('#excl-add-q'), $('#excl-add-suggest'), {
    initialShown: 8,
    onSelect: (e) => {
      excludedSet.add(e.key);
      $('#excl-add-q').value = '';
      exclSuggest.clear();
      onExcludedChanged();
    },
  });
  $('#excl-add-q').addEventListener('input', () => {
    const q = $('#excl-add-q').value.trim();
    if (!q) { exclSuggest.clear(); return; }
    exclSuggest.update(SearchCore.search(getAllSearchEnts().filter((e) => e.kind === 'item' && !excludedSet.has(e.key)), q));
  });
  $('#excl-reset').addEventListener('click', () => {
    excludedSet = new Set(DEFAULT_EXCLUDED_KEYS);
    onExcludedChanged();
  });
}

// ---- 成本計算 ----
// 邏輯在 cost-core.js；此處負責 UI 與狀態（localStorage）。
const COST_LS_KEY = 'bitcraft-cost-v1';
let costEngine = null;
let costOutputMap = {};
let costCraftables = []; // 可加入的製作物 key 清單（隨排除清單變更更新）
// 排除清單變更時以新清單重建成本引擎並重算；暫時無可用配方的列保留（數量與分支選擇不丟），
// 僅顯示無可用配方狀態、不計入合計，解除排除後自動恢復。
function refreshCostEngine() {
  if (!costEngine) return; // 成本分頁尚未初始化（載入順序）
  costEngine = CostCore.createCostEngine(DB, costOutputMap, { excludedKeys: [...excludedSet] });
  costCraftables = costEngine.listCraftables();
  costState.rows.forEach((r) => costEngine.normalizeRow(r));
  renderCostConsumables();
  renderCostRows();
}
function costRowAvailable(row) {
  return costCraftables.includes(row.key);
}
let costState = { effortPrice: 0.05, rows: [] }; // rows: [{key, qty, branchStops:{分支key:停止key}}]（舊 fromKey 載入時遷移）
// 5 大消耗品固定售價（元）：木工砂紙 2，其餘 10；數量依配方（同類同 Tier 相同），不提供改價
const CONSUMABLE_PRICES = {
  'i:1763886534': 2,  // 木工砂紙 Woodworking Sandpaper
  'i:805422378': 10,  // 冶金助熔劑 Metalworking Flux
  'i:1223093023': 10, // 皮革加工鹽 Hideworking Salt
  'i:1463057734': 10, // 染布匠媒染劑 Clothmaker's Mordant
  'i:1857742253': 10, // 製磚黏結灰 Brickworking Binding Ash
};

function costEnt(key) { return resolveRef(keyToRef(key)); }
function fmtNum(n) {
  if (!isFinite(n)) return '—';
  const r = Math.round(n * 1000) / 1000;
  return r.toLocaleString('zh-Hant', { maximumFractionDigits: 3 });
}
function loadCostState() {
  try {
    const raw = localStorage.getItem(COST_LS_KEY);
    if (raw) {
      const s = JSON.parse(raw);
      if (s && typeof s === 'object') {
        costState.effortPrice = Number(s.effortPrice) >= 0 ? Number(s.effortPrice) : 0.05;
        costState.rows = Array.isArray(s.rows) ? s.rows.filter((r) => r && typeof r.key === 'string') : [];
      }
    }
  } catch (e) { /* 用預設 */ }
}
function saveCostState() {
  try { localStorage.setItem(COST_LS_KEY, JSON.stringify(costState)); } catch (e) { /* 忽略 */ }
}
function consumablePrice(key) {
  return CONSUMABLE_PRICES[key] != null ? CONSUMABLE_PRICES[key] : 0;
}
function entHTML(key, extra) {
  const e = costEnt(key);
  if (!e) return esc(key);
  const tier = e.tier != null && e.tier >= 0 ? ` <span class="sub-name">T${e.tier}</span>` : '';
  return `<span class="cost-ent">${iconHTML(e)} ${esc(displayName(e))}${tier}${extra || ''}</span>`;
}
function renderCostConsumables() {
  const box = $('#cost-consumables');
  if (!box || !costEngine) return;
  const goods = DB.items.filter((i) => CONSUMABLE_PRICES['i:' + i.id] != null);
  box.innerHTML = '<span class="note">消耗品固定售價（元）：</span>' + goods.map((i) => {
    const key = 'i:' + i.id;
    return `<span class="cost-cons">${entHTML(key)} ${consumablePrice(key)}</span>`;
  }).join('');
}
// 只更新數字欄位與合計，不重建 DOM（避免數量輸入框被銷毀而 unfocus）
function updateCostNumbers() {
  const tbody = $('#cost-rows'), foot = $('#cost-foot');
  if (!tbody || !costEngine) return;
  const prices = {};
  for (const i of DB.items) if (i.tag === 'Trade Good') prices['i:' + i.id] = consumablePrice('i:' + i.id);
  let sumEffort = 0, sumLabor = 0, sumCons = 0, sumTotal = 0;
  costState.rows.forEach((row, idx) => {
    if (!costRowAvailable(row)) return; // 無可用配方：數字欄維持「—」、不計入合計
    const c = costEngine.costOf(row.key, row.qty, costEngine.stopKeysOf(row), prices, costState.effortPrice);
    sumEffort += c.effort; sumLabor += c.laborCost; sumCons += c.consumableCost; sumTotal += c.total;
    const set = (sel, val) => { const el = tbody.querySelector(sel); if (el) el.textContent = fmtNum(val); };
    set(`[data-cell-effort="${idx}"]`, c.effort);
    set(`[data-cell-labor="${idx}"]`, c.laborCost);
    set(`[data-cell-cons="${idx}"]`, c.consumableCost);
    set(`[data-cell-total="${idx}"]`, c.total);
    const consEl = tbody.querySelector(`[data-cell-cons="${idx}"]`);
    if (consEl) consEl.title = c.consumableDetail.map((d) => {
      const e = costEnt(d.key);
      return `${e ? displayName(e) : d.key} × ${fmtNum(d.qty)} @ ${fmtNum(d.price)} = ${fmtNum(d.cost)}`;
    }).join('\n');
  });
  foot.innerHTML = costState.rows.length ? `<tr><td colspan="3">合計</td><td class="num">${fmtNum(sumEffort)}</td><td class="num">${fmtNum(sumLabor)}</td><td class="num">${fmtNum(sumCons)}</td><td class="num cost-total">${fmtNum(sumTotal)}</td><td></td></tr>` : '';
}
function renderCostRows() {
  const tbody = $('#cost-rows'), foot = $('#cost-foot'), empty = $('#cost-empty');
  if (!tbody || !costEngine) return;
  const prices = {};
  for (const i of DB.items) if (i.tag === 'Trade Good') prices['i:' + i.id] = consumablePrice('i:' + i.id);
  let sumEffort = 0, sumLabor = 0, sumCons = 0, sumTotal = 0;
  tbody.innerHTML = costState.rows.map((row, idx) => {
    costEngine.normalizeRow(row); // 補齊/遷移分支選擇（舊 fromKey → 所屬分支；無配方時保留原選擇）
    const available = costRowAvailable(row);
    const branches = available ? costEngine.branchesOf(row.key) : [];
    const c = available
      ? costEngine.costOf(row.key, row.qty, costEngine.stopKeysOf(row), prices, costState.effortPrice)
      : { effort: NaN, laborCost: NaN, consumableCost: NaN, consumableDetail: [], total: NaN };
    if (available) { sumEffort += c.effort; sumLabor += c.laborCost; sumCons += c.consumableCost; sumTotal += c.total; }
    const consTitle = c.consumableDetail.map((d) => {
      const e = costEnt(d.key);
      return `${e ? displayName(e) : d.key} × ${fmtNum(d.qty)} @ ${fmtNum(d.price)} = ${fmtNum(d.cost)}`;
    }).join('\n');
    // 每分支一列（flex column）：分支材料＋下拉（選項由最上游到分支材料本身，預設最上游＝全算）
    const fromHTML = branches.length ? `<div class="cost-branches">${branches.map((b, bi) => {
      const sel = row.branchStops[b.key];
      const opts = b.options.slice().reverse();
      return `<div class="cost-branch">
        <span class="cost-branch-label">${entHTML(b.key)} <span class="sub-name">× ${fmtNum(b.quantity)}</span></span>
        <div class="cost-from">
          <button type="button" class="cost-from-btn" data-from-btn="${idx}:${bi}">${entHTML(sel)} <span class="cost-caret">▾</span></button>
          <div class="cost-from-menu hidden" data-from-menu="${idx}:${bi}">
            ${opts.map((k) => `<div data-from-opt="${idx}:${bi}" data-from-key="${k}" class="${k === sel ? 'selected' : ''}">${entHTML(k)}</div>`).join('')}
          </div>
        </div>
      </div>`;
    }).join('')}</div>` : (available ? '<span class="note">（無上游）</span>' : '<span class="note">無可用配方（可能被排除材料擋下，解除排除後恢復）</span>');
    return `<tr>
      <td>${entHTML(row.key)}</td>
      <td><input type="number" min="0" step="any" class="cost-qty" data-qty="${idx}" value="${row.qty}"></td>
      <td>${fromHTML}</td>
      <td class="num" data-cell-effort="${idx}">${fmtNum(c.effort)}</td>
      <td class="num" data-cell-labor="${idx}">${fmtNum(c.laborCost)}</td>
      <td class="num" data-cell-cons="${idx}" title="${esc(consTitle)}">${fmtNum(c.consumableCost)}</td>
      <td class="num cost-total" data-cell-total="${idx}">${fmtNum(c.total)}</td>
      <td><button type="button" class="cost-del" data-del="${idx}" title="刪除">✕</button></td>
    </tr>`;
  }).join('');
  foot.innerHTML = costState.rows.length ? `<tr><td colspan="3">合計</td><td class="num">${fmtNum(sumEffort)}</td><td class="num">${fmtNum(sumLabor)}</td><td class="num">${fmtNum(sumCons)}</td><td class="num cost-total">${fmtNum(sumTotal)}</td><td></td></tr>` : '';
  if (empty) empty.style.display = costState.rows.length ? 'none' : '';
  tbody.querySelectorAll('[data-qty]').forEach((inp) => inp.addEventListener('input', () => {
    costState.rows[Number(inp.dataset.qty)].qty = Math.max(0, Number(inp.value) || 0);
    saveCostState(); updateCostNumbers();
  }));
  tbody.querySelectorAll('[data-del]').forEach((btn) => btn.addEventListener('click', () => {
    costState.rows.splice(Number(btn.dataset.del), 1);
    saveCostState(); renderCostRows();
  }));
  tbody.querySelectorAll('[data-from-btn]').forEach((btn) => btn.addEventListener('click', (ev) => {
    ev.stopPropagation();
    const menu = tbody.querySelector(`[data-from-menu="${btn.dataset.fromBtn}"]`);
    const wasHidden = menu.classList.contains('hidden');
    tbody.querySelectorAll('.cost-from-menu').forEach((m) => m.classList.add('hidden'));
    if (wasHidden) {
      const r = btn.getBoundingClientRect();
      menu.style.left = r.left + 'px';
      menu.style.top = (r.bottom + 4) + 'px';
      menu.classList.remove('hidden');
      // 下方空間不足時改往上開
      const mh = menu.offsetHeight;
      if (r.bottom + 4 + mh > window.innerHeight && r.top - mh - 4 > 0) {
        menu.style.top = (r.top - mh - 4) + 'px';
      }
    }
  }));
  tbody.querySelectorAll('[data-from-opt]').forEach((opt) => opt.addEventListener('click', () => {
    const [idx, bi] = opt.dataset.fromOpt.split(':').map(Number);
    const row = costState.rows[idx];
    const branch = costEngine.branchesOf(row.key)[bi];
    if (!branch) return;
    row.branchStops[branch.key] = opt.dataset.fromKey;
    saveCostState();
    // 就地更新按鈕標籤與選取狀態，數字走 updateCostNumbers（不重建 DOM）
    const menu = tbody.querySelector(`[data-from-menu="${idx}:${bi}"]`);
    const btn = tbody.querySelector(`[data-from-btn="${idx}:${bi}"]`);
    if (btn) btn.innerHTML = `${entHTML(opt.dataset.fromKey)} <span class="cost-caret">▾</span>`;
    if (menu) {
      menu.querySelectorAll('[data-from-opt]').forEach((o) => o.classList.toggle('selected', o === opt));
      menu.classList.add('hidden');
    }
    updateCostNumbers();
  }));
}
function bindCost(outputMap) {
  costOutputMap = outputMap || {};
  costEngine = CostCore.createCostEngine(DB, costOutputMap, { excludedKeys: [...excludedSet] });
  costCraftables = costEngine.listCraftables();
  loadCostState();
  // 只移除資料中已不存在的道具；暫時無可用配方（如被排除材料擋下）的列保留，
  // 數量與分支選擇不丟，解除排除後恢復。載入時不存檔，避免把暫時狀態寫死。
  costState.rows = costState.rows.filter((r) => r.key.startsWith('i:') && itemsById.has(Number(r.key.slice(2))));
  costState.rows.forEach((r) => costEngine.normalizeRow(r)); // 舊 fromKey 遷移為分支選擇（無配方時保留原選擇）
  const priceInp = $('#cost-effort-price');
  priceInp.value = costState.effortPrice;
  priceInp.addEventListener('input', () => {
    costState.effortPrice = Math.max(0, Number(priceInp.value) || 0);
    saveCostState(); renderCostRows();
  });
  renderCostConsumables();
  renderCostRows();
  document.addEventListener('click', () => {
    document.querySelectorAll('.cost-from-menu').forEach((m) => m.classList.add('hidden'));
  });
  const closeFromMenus = () => document.querySelectorAll('.cost-from-menu').forEach((m) => m.classList.add('hidden'));
  window.addEventListener('resize', closeFromMenus);
  document.addEventListener('scroll', closeFromMenus, true);
  const q = $('#cost-q'), box = $('#cost-suggest');
  const costSuggest = makeSuggest(q, box, {
    initialShown: 10,
    isSelectable: (e) => e.kind === 'item' && costCraftables.includes(e.key),
    disabledNote: (e) => (e.kind === 'item' ? '無可用配方，不能加入成本表' : '僅供查詢，不能加入成本表'),
    onSelect: (e) => {
      const row = costEngine.normalizeRow({ key: e.key, qty: 1, branchStops: {} }); // 預設各分支全算
      costState.rows.push(row);
      saveCostState(); renderCostRows();
      q.value = ''; costSuggest.clear();
    },
  });
  q.addEventListener('input', () => {
    const s = q.value.trim();
    if (!s) { costSuggest.clear(); return; }
    costSuggest.update(SearchCore.search(getAllSearchEnts(), s));
  });
}

// ---- 頁籤 ----
const TAB_VIEWS = { search: ['tab-search', 'view-search'], planner: ['tab-planner', 'view-planner'], cost: ['tab-cost', 'view-cost'], about: ['tab-about', 'view-about'] };
function activateTab(name) {
  const target = TAB_VIEWS[name] || TAB_VIEWS.search;
  document.querySelectorAll('.tab').forEach((t) => t.classList.remove('active'));
  const tabEl = document.getElementById(target[0]);
  if (tabEl) tabEl.classList.add('active');
  document.querySelectorAll('.view').forEach((v) => v.classList.add('hidden'));
  const viewEl = document.getElementById(target[1]);
  if (viewEl) viewEl.classList.remove('hidden');
}
function bindTabs() {
  for (const name of Object.keys(TAB_VIEWS)) {
    $('#' + TAB_VIEWS[name][0]).addEventListener('click', () => activateTab(name));
  }
}

// ---- 可分享 URL 路由（History API，只用 query string，GitHub Pages 相容） ----
// 格式：?plan=<itemId>&qty=<數量>  → 規劃器指定成品的規劃畫面（todo 勾選 key 由同組 targetId×qty 推得，分享打開即對應）
//       ?item=<itemId>           → 快速查詢頁籤並開啟該道具詳情
// 開啟詳情／執行規劃（使用者操作）時 pushState 更新網址；載入與 popstate 時依參數還原畫面，不重複 push。
// 兩種參數同時存在時以 item 優先（詳情連結是自包含的）；規劃連結產生時會清掉 item 參數，反之亦然。
function routeURL(mutate) {
  try {
    const url = new URL(location.href);
    mutate(url.searchParams);
    return url;
  } catch (e) { return null; }
}
function pushItemURL(itemId) {
  const cur = new URLSearchParams(location.search).get('item');
  if (cur === String(itemId)) return; // 已是同一道具，避免重複歷史紀錄
  const url = routeURL((p) => { p.set('item', String(itemId)); p.delete('plan'); p.delete('qty'); });
  if (url) { try { history.pushState({ item: itemId }, '', url); } catch (e) { /* 不支援 pushState 的環境略過 */ } }
}
function currentPlanQty() { return Math.max(1, Number(($('#p-qty') || {}).value) || 1); }
function buildPlanURL() {
  if (!plannerTarget) return location.href;
  const url = routeURL((p) => { p.set('plan', String(plannerTarget.id)); p.set('qty', String(currentPlanQty())); p.delete('item'); });
  return url ? url.toString() : location.href;
}
function pushPlanURL() {
  if (!plannerTarget || !plannerTarget.key.startsWith('i:')) return;
  const params = new URLSearchParams(location.search);
  if (params.get('plan') === String(plannerTarget.id) && params.get('qty') === String(currentPlanQty()) && !params.has('item')) return;
  const url = routeURL((p) => { p.set('plan', String(plannerTarget.id)); p.set('qty', String(currentPlanQty())); p.delete('item'); });
  if (url) { try { history.pushState({ plan: plannerTarget.id, qty: currentPlanQty() }, '', url); } catch (e) { /* 略過 */ } }
}
const DETAIL_HINT = '<p class="hint">點一個道具看詳情：屬性、由哪個配方製作、可用於哪些配方。</p>';
function clearDetail() {
  document.querySelectorAll('.cell.selected').forEach((c) => c.classList.remove('selected'));
  const d = $('#detail');
  if (d) d.innerHTML = DETAIL_HINT;
}
// 詳情面板的「返回列表」：清掉詳情並把 item 參數從網址移除（其他參數保留）。
function closeDetail() {
  clearDetail();
  const url = routeURL((p) => p.delete('item'));
  if (url) { try { history.pushState({}, '', url); } catch (e) { /* 略過 */ } }
}
// 依目前 URL 參數還原畫面（初始載入與 popstate 共用；不 pushState）。
function applyRouteFromURL() {
  const params = new URLSearchParams(location.search);
  const itemId = Number(params.get('item'));
  if (params.has('item') && itemsById.has(itemId)) {
    activateTab('search');
    showDetail(itemId, { push: false });
    return;
  }
  const planId = Number(params.get('plan'));
  if (params.has('plan') && itemsById.has(planId)) {
    const qty = Math.max(1, parseInt(params.get('qty'), 10) || 1);
    const it = itemsById.get(planId);
    plannerTarget = { key: 'i:' + planId, id: planId };
    activateTab('planner');
    $('#p-q').value = zhName(it);
    $('#p-qty').value = qty;
    runPlanner();
    return;
  }
  // 無有效參數：回查詢頁籤、清掉詳情選取（popstate 回到無參數網址時不留殘影）
  activateTab('search');
  clearDetail();
}
function bindRouting() {
  window.addEventListener('popstate', applyRouteFromURL);
}

// ---- 複製規劃連結 ----
async function copyPlanLink(btn) {
  const url = buildPlanURL();
  let ok = false;
  try { await navigator.clipboard.writeText(url); ok = true; } catch (e) { /* clipboard API 不可用時走 fallback */ }
  if (!ok) {
    try {
      const ta = document.createElement('textarea');
      ta.value = url;
      ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      ok = document.execCommand('copy');
      ta.remove();
    } catch (e) { ok = false; }
  }
  if (!ok) { window.prompt('複製這個連結：', url); return; }
  const orig = btn.textContent;
  btn.textContent = '已複製 ✓';
  setTimeout(() => { btn.textContent = orig; }, 1600);
}
function bindCopyLink() {
  const btn = $('#plan-copy');
  if (btn) btn.addEventListener('click', () => copyPlanLink(btn));
}

Promise.all([
  fetch('data/bitcraft-data.json').then((r) => r.json()),
  fetch('data/output-map.json').then((r) => r.json()).catch(() => ({})),
]).then(([d, outputMap]) => {
  DB = d;
  indexData(d);
  loadExcludedSet();
  buildPlannerIndex();
  loadBaseSet();
  buildFilters(d);
  $('#loading').remove();
  runSearch();
  bindTooltip();
  bindPlanner();
  bindInventory();
  bindBaseEditor();
  bindExcludedEditor();
  bindCost(outputMap);
  bindTabs();
  bindRouting();
  applyRouteFromURL();
  let t;
  $('#q').addEventListener('input', () => { clearTimeout(t); t = setTimeout(runSearch, 150); });
  for (const id of ['f-tier', 'f-tag', 'f-rarity', 'f-skill']) $('#' + id).addEventListener('change', runSearch);
}).catch((err) => {
  $('#loading').textContent = '資料載入失敗：' + err.message + '（請用本機伺服器開啟，例如 python3 -m http.server）';
});
