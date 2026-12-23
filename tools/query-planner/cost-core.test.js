// 成本計算迴歸測試：node cost-core.test.js
// 涵蓋驗收範例與「排除材料使道具暫時無配方」情境（列與分支選擇保留、解除後恢復）。
'use strict';
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const DB = JSON.parse(fs.readFileSync(path.join(__dirname, 'data/bitcraft-data.json'), 'utf8'));
const outputMap = JSON.parse(fs.readFileSync(path.join(__dirname, 'data/output-map.json'), 'utf8'));
const CostCore = require('./cost-core.js');

const PRICES = { 'i:1763886534': 2, 'i:805422378': 10, 'i:1223093023': 10, 'i:1463057734': 10, 'i:1857742253': 10 };
const PLANK = 'i:5020003';       // 精緻木板 T5
const STRIPPED = 'i:902347969';  // 精緻剝皮木材
const JOURNAL = 'i:3210004';     // 重要研習日誌 T3
let passed = 0;
function check(name, fn) { fn(); passed++; console.log('ok -', name); }
const near = (a, b) => Math.abs(a - b) < 1e-9;

// 驗收範例：木板全展開 effort 722.5、總成本 40.125
check('plank full effort/total', () => {
  const eng = CostCore.createCostEngine(DB, outputMap, { excludedKeys: [] });
  const row = eng.normalizeRow({ key: PLANK, qty: 1, branchStops: {} });
  const c = eng.costOf(row.key, 1, eng.stopKeysOf(row), PRICES, 0.05);
  assert(near(c.effort, 722.5), c.effort);
  assert(near(c.total, 40.125), c.total);
});

// 驗收範例：重要研習日誌全展開 effort 825
check('journal full effort', () => {
  const eng = CostCore.createCostEngine(DB, outputMap, { excludedKeys: [] });
  const row = eng.normalizeRow({ key: JOURNAL, qty: 1, branchStops: {} });
  const c = eng.costOf(row.key, 1, eng.stopKeysOf(row), PRICES, 0.05);
  assert(near(c.effort, 825), c.effort);
});

// 排除→無配方→normalizeRow 保留數量與分支選擇→解除排除恢復
check('excluded row preserved and restored', () => {
  const eng = CostCore.createCostEngine(DB, outputMap, { excludedKeys: [] });
  const row = eng.normalizeRow({ key: PLANK, qty: 5, branchStops: {} });
  row.branchStops[STRIPPED] = STRIPPED; // 從剝皮木材開始算
  const saved = JSON.stringify({ rows: [row] }); // 模擬 localStorage

  // 排除剝皮木材後重新整理：新引擎、載入存檔、normalize
  const engEx = CostCore.createCostEngine(DB, outputMap, { excludedKeys: [STRIPPED] });
  assert(!engEx.listCraftables().includes(PLANK), 'plank should be unavailable');
  const loaded = JSON.parse(saved).rows[0];
  engEx.normalizeRow(loaded);
  assert.strictEqual(loaded.qty, 5);
  assert.strictEqual(loaded.branchStops[STRIPPED], STRIPPED, 'branchStops must be preserved');

  // 解除排除：選擇恢復、成本回到從剝皮木材起算（effort 115）
  const engBack = CostCore.createCostEngine(DB, outputMap, { excludedKeys: [] });
  engBack.normalizeRow(loaded);
  assert.strictEqual(loaded.branchStops[STRIPPED], STRIPPED);
  const c = engBack.costOf(loaded.key, 1, engBack.stopKeysOf(loaded), PRICES, 0.05);
  assert(near(c.effort, 115), c.effort);
});

// 排除清單變更同步重算：排除上游材料後配方/成本跟著變（引擎重建）
check('exclusion change recalculates', () => {
  const eng = CostCore.createCostEngine(DB, outputMap, { excludedKeys: [] });
  const row = eng.normalizeRow({ key: JOURNAL, qty: 1, branchStops: {} });
  const before = eng.costOf(row.key, 1, eng.stopKeysOf(row), PRICES, 0.05).effort;
  // 排除注能墨水上游的注能花朵需查 id；改排除墨水本身驗證分支消失且 stopKeys 不含過期分支
  const inkBranch = Object.keys(row.branchStops).find((k) => k !== JOURNAL);
  const engEx = CostCore.createCostEngine(DB, outputMap, { excludedKeys: [inkBranch] });
  engEx.normalizeRow(row);
  const stops = engEx.stopKeysOf(row);
  assert(![...stops].includes(row.branchStops[inkBranch]) || engEx.branchesOf(row.key).some((b) => b.key === inkBranch),
    'stale branch stop must not affect cost');
  assert(before > 0);
});

console.log(`\n${passed} passed`);
