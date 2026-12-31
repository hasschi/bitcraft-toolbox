// 多關鍵字智慧搜尋核心（純函式，可在瀏覽器與 node 測試共用）
// 規則：
// - 以空白（半形/全形）切分關鍵字，每個關鍵字都須匹配（AND）。
// - 匹配欄位：中文名、英文名、Tag、類型（物品/道具/貨物）、稀有度、Tier。
// - Tier 寫法：t4 / T4 / tier4 / tier 4 / 4階 / 階4 / 第4階（多關鍵字時純數字 4 亦視為 Tier）。
// - 稀有度寫法：普通/優良/稀有/史詩/傳說/神話（可加「級」）或 common/uncommon/rare/epic/legendary/mythic。
// - 其餘關鍵字為子字串匹配（不分大小寫，中文子字串）。
// - 排序：完全匹配 > 開頭匹配 > 單字開頭 > 子字串（位置越前越優先）> Tag 匹配；
//   同分時名稱較短優先，其次 Tier 較低、名稱字典序。
(function (global) {
  'use strict';

  const RARITY_ALIASES = {
    0: ['basic', 'none', '基本', '無'],
    1: ['common', '普通'],
    2: ['uncommon', '優良'],
    3: ['rare', '稀有'],
    4: ['epic', '史詩', '史詩級'],
    5: ['legendary', '傳說', '傳說級'],
    6: ['mythic', '神話', '神話級'],
  };
  const RARITY_BY_ALIAS = {};
  for (const [rarity, aliases] of Object.entries(RARITY_ALIASES)) {
    for (const a of aliases) RARITY_BY_ALIAS[a] = Number(rarity);
  }
  const KIND_ALIASES = {
    item: ['item', '物品', '道具'],
    cargo: ['cargo', '貨物', '貨包'],
    paving: ['paving', '鋪路', '道路'],
    deployable: ['deployable', '可放置物', '放置物'],
    building: ['building', '建築物', '建築'],
  };
  // 分類頁籤（仿 Brico）：順序與顯示名稱；只顯示有結果的分類，All 永遠顯示
  const CATEGORIES = [
    { id: 'item', label: '物品' },
    { id: 'cargo', label: '貨物' },
    { id: 'paving', label: '鋪路' },
    { id: 'deployable', label: '可放置物' },
    { id: 'building', label: '建築物' },
  ];
  const CATEGORY_LABEL = Object.fromEntries(CATEGORIES.map((c) => [c.id, c.label]));

  // 依資料類型欄位分類：cargo/building 為獨立資料集；鋪路/可放置物/建築物由道具 tag 判定
  function categoryOf(ent) {
    if (!ent) return 'item';
    if (ent.category) return ent.category;
    if (ent.kind === 'cargo') return 'cargo';
    if (ent.kind === 'building') return 'building';
    const tag = ent.tag || '';
    const name = String(ent.name || '').toLowerCase();
    if (tag === 'Deployable Deed' || tag === 'Furniture') return 'deployable';
    if (tag === 'Recipe' && (name.includes('road') || name.includes('paving'))) return 'paving';
    if (tag === 'Deed' || tag === 'House Deed' || tag.startsWith('Interior ')) return 'building';
    return 'item';
  }

  // 各分類筆數（依 CATEGORIES 順序，只回傳有結果的分類）
  function groupCounts(list) {
    const counts = new Map();
    for (const ent of list) {
      const c = categoryOf(ent);
      counts.set(c, (counts.get(c) || 0) + 1);
    }
    return CATEGORIES.filter((c) => counts.has(c.id))
      .map((c) => ({ id: c.id, label: c.label, count: counts.get(c.id) }));
  }
  const KIND_BY_ALIAS = {};
  for (const [kind, aliases] of Object.entries(KIND_ALIASES)) {
    for (const a of aliases) KIND_BY_ALIAS[a] = kind;
  }

  // 全形英數轉半形、轉小寫
  function normalizeText(s) {
    return String(s ?? '')
      .replace(/[！-～]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
      .toLowerCase();
  }

  // 把查詢字串切成關鍵字 token：{type:'text'|'tier'|'rarity'|'kind', value}
  function parseQuery(query) {
    let q = normalizeText(query).trim();
    if (!q) return [];
    // 「tier 4」「4 階」這類分開寫的先併成單一 token
    q = q.replace(/\btier\s+(\d{1,2})\b/g, 'tier$1').replace(/(\d{1,2})\s+階/g, '$1階');
    const parts = q.split(/[\s　]+/).filter(Boolean);
    return parts.map((part) => {
      const tierMatch = part.match(/^(?:t|tier|階|第)?(\d{1,2})(?:階|級)?$/);
      const isTierForm = /^(?:t|tier)\d{1,2}$/.test(part)
        || /^\d{1,2}(?:階|級)$/.test(part)
        || /^(?:階|第)\d{1,2}(?:階|級)?$/.test(part)
        || (parts.length > 1 && /^\d{1,2}$/.test(part)); // 多關鍵字時純數字視為 Tier，如「plank 4」
      if (isTierForm && tierMatch) return { type: 'tier', value: Number(tierMatch[1]) };
      if (RARITY_BY_ALIAS[part] != null) return { type: 'rarity', value: RARITY_BY_ALIAS[part] };
      if (KIND_BY_ALIAS[part]) return { type: 'kind', value: KIND_BY_ALIAS[part] };
      return { type: 'text', value: part };
    });
  }

  // 統一 raw item（zh 為物件）與 resolved ent（zh 為字串、帶 kind）兩種形狀
  function fieldsOf(ent) {
    const zh = ent.zh && typeof ent.zh === 'object' ? (ent.zh.name || '') : (ent.zh || '');
    return {
      zh: normalizeText(zh),
      en: normalizeText(ent.name || ''),
      tag: normalizeText(ent.tag || ''),
      tier: ent.tier != null ? Number(ent.tier) : null,
      rarity: ent.rarity != null ? Number(ent.rarity) : null,
      kind: ent.kind || 'item',
      category: categoryOf(ent),
    };
  }

  // 單一關鍵字對實體的匹配分數；不匹配回傳 null
  function tokenScore(f, token) {
    if (token.type === 'tier') return f.tier === token.value ? 40 : null;
    if (token.type === 'rarity') return f.rarity === token.value ? 40 : null;
    if (token.type === 'kind') return (f.kind === token.value || f.category === token.value) ? 40 : null;
    const t = token.value;
    let best = null;
    for (const name of [f.zh, f.en]) {
      if (!name) continue;
      if (name === t) best = Math.max(best ?? 0, 100);
      else if (name.startsWith(t)) best = Math.max(best ?? 0, 60);
      else {
        const idx = name.indexOf(t);
        if (idx >= 0) {
          const wordStart = /[\s\-/'’]/.test(name[idx - 1] || '');
          best = Math.max(best ?? 0, (wordStart ? 50 : 30) - Math.min(idx, 10));
        }
      }
    }
    if (best != null) return best;
    if (f.tag && f.tag.includes(t)) return 15;
    // 稀有度/類型標籤子字串（如「史」不算，完整別名已在 parseQuery 處理；此處供 tag 式查詢）
    return null;
  }

  // 實體是否符合全部關鍵字（AND）；空查詢視為符合
  function matches(ent, query) {
    const tokens = Array.isArray(query) ? query : parseQuery(query);
    if (!tokens.length) return true;
    const f = fieldsOf(ent);
    return tokens.every((token) => tokenScore(f, token) != null);
  }

  // 搜尋並依相關性排序；空查詢回傳原清單（不排序，保留呼叫端既有順序）
  function search(list, query) {
    const tokens = parseQuery(query);
    if (!tokens.length) return list.slice();
    const whole = normalizeText(query).trim();
    const scored = [];
    for (const ent of list) {
      if (!ent) continue;
      const f = fieldsOf(ent);
      let score = 0;
      let ok = true;
      for (const token of tokens) {
        const s = tokenScore(f, token);
        if (s == null) { ok = false; break; }
        score += s;
      }
      if (!ok) continue;
      if (f.zh === whole || f.en === whole) score += 200; // 整串完全匹配最優先
      const nameLen = Math.min(f.zh.length || 999, f.en.length || 999);
      scored.push({ ent, score, nameLen, tier: f.tier ?? 99, sortName: f.zh || f.en });
    }
    scored.sort((a, b) => (b.score - a.score)
      || (a.nameLen - b.nameLen)
      || (a.tier - b.tier)
      || a.sortName.localeCompare(b.sortName));
    return scored.map((s) => s.ent);
  }

  const api = { parseQuery, matches, search, normalizeText, categoryOf, groupCounts, CATEGORIES, CATEGORY_LABEL };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.SearchCore = api;
})(typeof window !== 'undefined' ? window : globalThis);
