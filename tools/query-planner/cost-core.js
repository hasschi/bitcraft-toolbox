// 成本計算核心邏輯（純函式，可在瀏覽器與 node 測試共用）
// 規則：
// - 配方沿用規劃器的「生產配方」集合：排除 asset_name 含 Unpack/Package/Reroll、
//   任一 input/output 為名稱含 Package 的 Cargo、inputs 含排除材料（預設 Hexite 木材殘片、遠古砂漿）的配方。
// - ref 的真身由 type 決定（0=Item、1=Cargo）；部分靜態資料同時帶 item_id 與 cargo_id，不可只看 cargo_id。
// - Output 類道具（名稱以 " Output" 結尾）：配方產出的是「多重可能結果」的包裝道具，
//   依 data/output-map.json（由 ItemList 靜態資產解析的期望數量）換算為主產物數量；
//   例如 Exquisite Trunk×1 → Exquisite Wood Log Output×1，期望 = 原木×6（另有 6% 機率附帶副產物，不計入成本）。
// - effort = 配方 actions_required；數量用分數比例換算（不進位到整數製作次數）。
// - 無生產配方且 tag 為 Trade Good 的輸入（木工砂紙等 Rumbagh 販售消耗品）以單價計入額外成本；
//   其他原始物（Cargo、採集物）視為已取得，不計 effort 與價格。
// - 「從」選項：沿配方樹主幹（每層取上游總 effort 貢獻最大的非消耗品輸入）列出上游節點；
//   選定某節點＝該材料視為已取得，其上游 effort 與消耗品不計（所有分支中出現該材料皆同），
//   其餘分支照常全額計算。消耗品不列入「從」選項。
(function (global) {
  'use strict';

  function refKey(ref) {
    // type 決定真身：0=Item、1=Cargo
    if (ref.type === 1) return 'c:' + ref.cargo_id;
    if (ref.type === 0) return 'i:' + ref.item_id;
    return ref.cargo_id != null ? 'c:' + ref.cargo_id : 'i:' + ref.item_id;
  }

  function createCostEngine(DB, outputMap, opts) {
    opts = opts || {};
    // Hexite 木材殘片、遠古砂漿硬性排除：即使規劃器排除清單被清空，成本計算仍不採用含它們的配方
    const ALWAYS_EXCLUDED = ['i:1939049017', 'i:1903879412'];
    const excluded = new Set([...ALWAYS_EXCLUDED, ...(opts.excludedKeys || [])]);
    const itemsById = new Map(DB.items.map((i) => [i.id, i]));
    const cargoById = new Map(DB.cargo.map((c) => [c.id, c]));
    const buildingNames = new Set((DB.buildings || []).map((b) => b.name));

    // Output 道具 id -> 主產物 [key, 期望數量]（取期望數量最大者）
    const outputMain = new Map();
    for (const [id, entries] of Object.entries(outputMap || {})) {
      if (entries && entries.length) outputMain.set(Number(id), entries[0]);
    }
    function isOutputItem(key) {
      return key.startsWith('i:') && outputMain.has(Number(key.slice(2)));
    }
    // 把 ref 正規化：Output 道具換成主產物，數量乘上期望數量
    function normalizeRef(ref) {
      const key = refKey(ref);
      if (isOutputItem(key)) {
        const [mainKey, expQty] = outputMain.get(Number(key.slice(2)));
        return { key: mainKey, quantity: ref.quantity * expQty };
      }
      return { key, quantity: ref.quantity };
    }

    function isExcludedRecipe(r) {
      const an = String(r.asset_name || r.name || '').toLowerCase();
      if (an.includes('unpack') || an.includes('package') || an.includes('reroll')) return true;
      for (const ref of [...(r.inputs || []), ...(r.outputs || [])]) {
        if (refKey(ref).startsWith('c:')) {
          const c = cargoById.get(Number(refKey(ref).slice(2)));
          if (c && String(c.name || '').toLowerCase().includes('package')) return true;
        }
      }
      return (r.inputs || []).some((inp) => excluded.has(refKey(inp)));
    }

    // 生產配方索引：key（正規化後）-> [{recipe, outQty}]
    const prodByOutput = new Map();
    for (const r of DB.recipes) {
      if (!r.outputs || !r.outputs.length) continue;
      if (isExcludedRecipe(r)) continue;
      for (const o of r.outputs) {
        const n = normalizeRef(o);
        if (!prodByOutput.has(n.key)) prodByOutput.set(n.key, []);
        prodByOutput.get(n.key).push({ recipe: r, outQty: n.quantity });
      }
    }
    function isRawKey(key) {
      return key.startsWith('c:') || !prodByOutput.has(key);
    }
    function recipeAllRaw(r) {
      const ins = r.inputs || [];
      return ins.length >= 1 && ins.every((inp) => isRawKey(normalizeRef(inp).key));
    }
    // 與規劃器相同的確定性排序
    const cmp = (a, b) =>
      ((b.recipe.show_in_progression ? 1 : 0) - (a.recipe.show_in_progression ? 1 : 0)) ||
      ((recipeAllRaw(b.recipe) ? 1 : 0) - (recipeAllRaw(a.recipe) ? 1 : 0)) ||
      ((a.recipe.inputs || []).length - (b.recipe.inputs || []).length) ||
      String(a.recipe.asset_name || '').localeCompare(String(b.recipe.asset_name || ''));
    for (const list of prodByOutput.values()) list.sort(cmp);

    function chosenEntry(key, path) {
      const list = prodByOutput.get(key);
      if (!list || !list.length) return null;
      if (path) {
        for (const e of list) {
          const ins = e.recipe.inputs || [];
          if (!ins.some((inp) => path.has(normalizeRef(inp).key))) return e;
        }
      }
      return list[0];
    }

    function isConsumable(key) {
      if (!key.startsWith('i:')) return false;
      const it = itemsById.get(Number(key.slice(2)));
      return !!it && it.tag === 'Trade Good' && !prodByOutput.has(key);
    }

    // 遞迴計算：回傳 {effort, consumables: Map(key->qty)}
    // stopKey：視為已取得的材料（「從」選項），遇到即停、不計其上游。
    function compute(key, qty, stopKey, path) {
      const zero = { effort: 0, consumables: new Map() };
      if (key === stopKey || excluded.has(key)) return zero;
      if (isConsumable(key)) {
        zero.consumables.set(key, qty);
        return zero;
      }
      if (path.has(key)) return zero; // 循環配方停損
      const entry = chosenEntry(key, path);
      if (!entry || !(entry.recipe.inputs || []).length) return zero; // 原始物
      const runs = qty / entry.outQty;
      // 被動配方（熔爐等，effort 固定 1）不計勞力；材料分支（含燃料）照常往上算
      const out = { effort: entry.recipe.is_passive ? 0 : runs * (entry.recipe.actions_required || 0), consumables: new Map() };
      const nextPath = new Set(path); nextPath.add(key);
      for (const inp of entry.recipe.inputs) {
        const n = normalizeRef(inp);
        const sub = compute(n.key, n.quantity * runs, stopKey, nextPath);
        out.effort += sub.effort;
        for (const [k, v] of sub.consumables) out.consumables.set(k, (out.consumables.get(k) || 0) + v);
      }
      return out;
    }

    // 「從」選項：主幹節點（由近到遠），每層取上游 effort 貢獻最大的非消耗品輸入
    function chainOptions(key) {
      const options = [];
      let cur = key;
      const seen = new Set([key]);
      for (let depth = 0; depth < 50; depth++) {
        const entry = chosenEntry(cur, seen);
        if (!entry || !(entry.recipe.inputs || []).length) break;
        let best = null;
        for (const inp of entry.recipe.inputs) {
          const n = normalizeRef(inp);
          if (isConsumable(n.key) || excluded.has(n.key) || seen.has(n.key)) continue;
          const sub = compute(n.key, n.quantity / entry.outQty, null, new Set(seen));
          // 主幹判定：上游 effort + 該層配方 effort 占比；以單位成品的上游 effort 為準，
          // 同分時取數量大者（原料主幹通常數量最大）
          const score = sub.effort;
          if (!best || score > best.score || (score === best.score && n.quantity > best.qty)) {
            best = { key: n.key, qty: n.quantity, score };
          }
        }
        if (!best) break;
        options.push(best.key);
        seen.add(best.key);
        if (isRawKey(best.key)) break;
        cur = best.key;
      }
      return options; // [最近上游, ..., 最上游]
    }

    // 可列入成本表的製作物：有生產配方、effort>=2、非建築物、非 Output 包裝道具
    function listCraftables() {
      const out = [];
      for (const [key, list] of prodByOutput) {
        if (!key.startsWith('i:') || excluded.has(key)) continue;
        const it = itemsById.get(Number(key.slice(2)));
        if (!it) continue;
        if (buildingNames.has(it.name)) continue;
        const entry = list[0];
        if ((entry.recipe.actions_required || 0) < 2) continue;
        out.push(key);
      }
      return out;
    }

    function costOf(key, qty, fromKey, consumablePrices, effortPrice) {
      const r = compute(key, qty, fromKey || null, new Set());
      let consumableCost = 0;
      const consumableDetail = [];
      for (const [k, q] of r.consumables) {
        const price = (consumablePrices && consumablePrices[k]) || 0;
        consumableCost += q * price;
        consumableDetail.push({ key: k, qty: q, price, cost: q * price });
      }
      const laborCost = r.effort * effortPrice;
      return {
        effort: r.effort,
        laborCost,
        consumableCost,
        consumableDetail,
        total: laborCost + consumableCost,
      };
    }

    return { refKey, normalizeRef, isOutputItem, isConsumable, isRawKey, chosenEntry, chainOptions, listCraftables, costOf, prodByOutput };
  }

  const api = { refKey, createCostEngine };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.CostCore = api;
})(typeof window !== 'undefined' ? window : globalThis);
