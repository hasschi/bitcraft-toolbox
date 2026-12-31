// 多關鍵字智慧搜尋測試：node search-core.test.js
'use strict';
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const DB = JSON.parse(fs.readFileSync(path.join(__dirname, 'data/bitcraft-data.json'), 'utf8'));
const SearchCore = require('./search-core.js');

let passed = 0;
function check(name, fn) { fn(); passed++; console.log('ok -', name); }
const names = (list) => list.map((i) => i.name);
const zh = (i) => (i.zh && i.zh.name) || i.name;

// 使用者截圖情境：plank t4 → Fine Plank（精良木板）在結果且靠前（第一）
check('plank t4 -> Fine Plank first', () => {
  const hits = SearchCore.search(DB.items, 'plank t4');
  assert(hits.length > 0);
  assert.strictEqual(hits[0].name, 'Fine Plank', names(hits.slice(0, 5)).join(', '));
  assert(hits.every((i) => i.tier === 4));
});

// 中文多關鍵字
check('精良 木板 -> 精良木板 first', () => {
  const hits = SearchCore.search(DB.items, '精良 木板');
  assert.strictEqual(zh(hits[0]), '精良木板', hits.slice(0, 5).map(zh).join(', '));
});

// Tier 在前、全形空白
check('t5　木板 -> 精緻木板 first', () => {
  const hits = SearchCore.search(DB.items, 't5　木板');
  assert.strictEqual(zh(hits[0]), '精緻木板', hits.slice(0, 5).map(zh).join(', '));
  assert(hits.every((i) => i.tier === 5));
});

// 稀有度中英文等價
check('epic 斧 == 史詩 斧, all rarity 4', () => {
  const a = SearchCore.search(DB.items, 'epic 斧');
  const b = SearchCore.search(DB.items, '史詩 斧');
  assert(a.length > 0);
  assert.deepStrictEqual(a.map((i) => i.id), b.map((i) => i.id));
  assert(a.every((i) => i.rarity === 4 && zh(i).includes('斧')));
});

// Tier 寫法變體
check('tier variants', () => {
  const base = SearchCore.search(DB.items, 'plank t4').map((i) => i.id);
  for (const q of ['plank T4', 'plank tier4', 'plank tier 4', 'plank 4階', 'plank 階4', 'plank 第4階', 'plank 4']) {
    assert.deepStrictEqual(SearchCore.search(DB.items, q).map((i) => i.id), base, q);
  }
});

// 單關鍵字不退步：plank 仍找得到各 Tier 木板、完全匹配優先
check('single keyword plank', () => {
  const hits = SearchCore.search(DB.items, 'plank');
  assert(names(hits).includes('Fine Plank'));
  assert(names(hits).includes('Exquisite Plank'));
  const exact = SearchCore.search(DB.items, 'Fine Plank');
  assert.strictEqual(exact[0].name, 'Fine Plank');
});

// 空搜尋回傳原清單；無結果回傳空陣列
check('empty / no-result query', () => {
  assert.strictEqual(SearchCore.search(DB.items, '').length, DB.items.length);
  assert.strictEqual(SearchCore.search(DB.items, '   ').length, DB.items.length);
  assert.strictEqual(SearchCore.search(DB.items, 'plank t99').length, 0);
  assert.strictEqual(SearchCore.search(DB.items, '不存在的道具xyz').length, 0);
});

// 類型關鍵字（resolved ent 形狀：zh 字串 + kind）
check('kind token cargo', () => {
  const ents = DB.cargo.map((c) => ({ kind: 'cargo', zh: zh(c), name: c.name, tier: c.tier, rarity: c.rarity, tag: c.tag }));
  const hits = SearchCore.search(ents, '木板 貨物');
  assert(hits.length > 0 && hits.every((e) => e.kind === 'cargo'));
  assert.strictEqual(SearchCore.search(ents, '木板 物品').length, 0);
});

// AND 語意：任一關鍵字不匹配即排除
check('AND semantics', () => {
  assert.strictEqual(SearchCore.search(DB.items, 'plank 史詩 t4').filter((i) => i.rarity !== 4).length, 0);
  const fine = DB.items.find((i) => i.name === 'Fine Plank');
  assert(SearchCore.matches(fine, 'plank t4'));
  assert(!SearchCore.matches(fine, 'plank t5'));
});

// 分類頁籤：plank t4 含物品與貨物，筆數正確、只顯示有結果的分類
check('category tabs plank t4', () => {
  const ents = [
    ...DB.items.map((i) => ({ kind: 'item', zh: zh(i), name: i.name, tier: i.tier, rarity: i.rarity, tag: i.tag })),
    ...DB.cargo.map((c) => ({ kind: 'cargo', zh: zh(c), name: c.name, tier: c.tier, rarity: c.rarity, tag: c.tag })),
    ...DB.buildings.map((b) => ({ kind: 'building', zh: zh(b), name: b.name, tier: null, rarity: null, tag: '' })),
  ];
  const hits = SearchCore.search(ents, 'plank t4');
  const groups = SearchCore.groupCounts(hits);
  const byId = Object.fromEntries(groups.map((g) => [g.id, g.count]));
  assert(byId.item > 0 && byId.cargo > 0, JSON.stringify(byId));
  assert.strictEqual(groups.reduce((a, g) => a + g.count, 0), hits.length);
  assert(groups.every((g) => g.count > 0));
  // 分類篩選（頁籤點擊等效）：貨物頁籤只剩 cargo
  const cargoOnly = hits.filter((e) => SearchCore.categoryOf(e) === 'cargo');
  assert.strictEqual(cargoOnly.length, byId.cargo);
  assert(cargoOnly.every((e) => e.kind === 'cargo'));
});

// 分類判定：鋪路 / 可放置物 / 建築物由 tag 判定
check('categoryOf paving/deployable/building', () => {
  assert.strictEqual(SearchCore.categoryOf({ kind: 'item', tag: 'Recipe', name: 'Dark Plank Road Recipe' }), 'paving');
  assert.strictEqual(SearchCore.categoryOf({ kind: 'item', tag: 'Deployable Deed', name: "'Deed: Cart'" }), 'deployable');
  assert.strictEqual(SearchCore.categoryOf({ kind: 'item', tag: 'Furniture', name: 'Chair' }), 'deployable');
  assert.strictEqual(SearchCore.categoryOf({ kind: 'item', tag: 'Deed', name: "'Deed: House'" }), 'building');
  assert.strictEqual(SearchCore.categoryOf({ kind: 'building', tag: '', name: 'Town Hall' }), 'building');
  assert.strictEqual(SearchCore.categoryOf({ kind: 'item', tag: 'Plank', name: 'Fine Plank' }), 'item');
  // 分類關鍵字也可搜：plank 貨物
  const ents = DB.cargo.map((c) => ({ kind: 'cargo', zh: zh(c), name: c.name, tier: c.tier, rarity: c.rarity, tag: c.tag }));
  assert(SearchCore.search(ents, 'plank 貨物').length > 0);
});

console.log(`\n${passed} tests passed`);
