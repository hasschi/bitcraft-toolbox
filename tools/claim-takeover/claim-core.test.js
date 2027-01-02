// 可接管領地核心邏輯測試：node claim-core.test.js
'use strict';
const assert = require('assert');
const Core = require('./claim-core.js');

let passed = 0;
function check(name, fn) { fn(); passed++; console.log('ok -', name); }
const near = (a, b, eps = 1e-9) => Math.abs(a - b) < eps;

// 維護費：標準最小領地 1,261 格、鄰居 7,320（R18 實查）→ 13.2625/h，倍率 1
check('tilesMaintenance brackets', () => {
  assert(near(Core.tilesMaintenance(0), 0));
  assert(near(Core.tilesMaintenance(1000), 10));
  assert(near(Core.tilesMaintenance(1261), 10 + 261 * 0.0125)); // 13.2625
  assert(near(Core.tilesMaintenance(2000), 22.5));
  assert(near(Core.tilesMaintenance(16000),
    10 + 12.5 + 20 + 25 + 60 + 70 + 80 + 150 + 180));
  assert(near(Core.tilesMaintenance(17000),
    10 + 12.5 + 20 + 25 + 60 + 70 + 80 + 150 + 180 + 70));
});

check('upkeepMultiplier compact vs sprawling', () => {
  assert.strictEqual(Core.upkeepMultiplier(1261, 7320), 1); // 鄰居比 5.8 > 5.65
  assert.strictEqual(Core.upkeepMultiplier(0, 0), 1);
  const m = Core.upkeepMultiplier(1000, 3000); // 比 3.0
  assert(near(m, Math.exp(5.5 * (5.65 - 3)), 1e-6), m);
  assert(m > 1);
});

check('fullMaintenance includes building_maintenance', () => {
  const local = { num_tiles: 1261, num_tile_neighbors: 7320, building_maintenance: 5 };
  assert(near(Core.fullMaintenance(local), 18.2625));
  assert.strictEqual(Core.fullMaintenance(null), 0);
});

// 門檻 trunc：維護費 13.2625 → 成員 13×24=312、officer 624、co-owner 936（非 318/637/955）
check('requiredSupplies truncates maintenance first', () => {
  assert.strictEqual(Core.requiredSupplies(13.2625, 24), 312);
  assert.strictEqual(Core.requiredSupplies(13.2625, 48), 624);
  assert.strictEqual(Core.requiredSupplies(13.2625, 72), 936);
  assert.strictEqual(Core.requiredSupplies(0.5, 24), 0);
});

// 嚴格小於：supplies 恰等於門檻不可接管
check('lowestTakeoverLevel strict boundary', () => {
  const maint = 13.2625;
  assert.strictEqual(Core.lowestTakeoverLevel(311, maint), 'member');
  assert.strictEqual(Core.lowestTakeoverLevel(312, maint), 'officer');
  assert.strictEqual(Core.lowestTakeoverLevel(623, maint), 'officer');
  assert.strictEqual(Core.lowestTakeoverLevel(624, maint), 'co-owner');
  assert.strictEqual(Core.lowestTakeoverLevel(935, maint), 'co-owner');
  assert.strictEqual(Core.lowestTakeoverLevel(936, maint), null);
});

check('hoursLeft countdown', () => {
  assert(near(Core.hoursLeft(10, 13.2625), 10 / 13.2625)); // R18 Frometon sur Tose ≈0.75h
  assert.strictEqual(Core.hoursLeft(0, 13.2625), 0);
  assert.strictEqual(Core.hoursLeft(-5, 13.2625), 0);
  assert.strictEqual(Core.hoursLeft(100, 0), Infinity);
});

check('classify layers', () => {
  const maint = 13.2625;
  assert.strictEqual(Core.classify({ supplies: 0, maintenance: maint, memberCount: 3 }).layer, 'outsider');
  assert.strictEqual(Core.classify({ supplies: 5000, maintenance: maint, memberCount: 0 }).layer, 'outsider');
  const m = Core.classify({ supplies: 311, maintenance: maint, memberCount: 1 });
  assert.strictEqual(m.layer, 'member');
  assert.strictEqual(m.takeoverLevel, 'member');
  const o = Core.classify({ supplies: 500, maintenance: maint, memberCount: 1 });
  assert.strictEqual(o.layer, 'member');
  assert.strictEqual(o.takeoverLevel, 'officer');
  // 440 supplies ≈33.2h：未達 co-owner 門檻 936？440<936 → member 層（officer）
  // 取 950 supplies ≈71.6h：未達任何門檻但倒數 <72h → countdown
  const c = Core.classify({ supplies: 950, maintenance: maint, memberCount: 1 });
  assert.strictEqual(c.layer, 'countdown');
  assert(c.hoursLeft < 72 && c.hoursLeft > 71);
  // 健康領地不入列
  assert.strictEqual(Core.classify({ supplies: 216941, maintenance: 100, memberCount: 5 }).layer, null);
  // 成員數未知（null）不誤判零成員
  assert.strictEqual(Core.classify({ supplies: 5000, maintenance: maint, memberCount: null }).layer, null);
});

check('memberLevel from permission flags', () => {
  assert.strictEqual(Core.memberLevel({ co_owner_permission: true, officer_permission: true }), 'co-owner');
  assert.strictEqual(Core.memberLevel({ officer_permission: true }), 'officer');
  assert.strictEqual(Core.memberLevel({}), 'member');
  assert.strictEqual(Core.memberLevel(null), null);
});

check('canTake personal check', () => {
  const maint = 13.2625;
  const row = { layer: 'member', supplies: 500, maintenance: maint };
  assert.strictEqual(Core.canTake(row, 'member'), false);   // 500 ≥ 312
  assert.strictEqual(Core.canTake(row, 'officer'), true);   // 500 < 624
  assert.strictEqual(Core.canTake(row, 'co-owner'), true);
  assert.strictEqual(Core.canTake(row, null), false);       // 非成員 supplies>0 不可
  assert.strictEqual(Core.canTake({ layer: 'outsider', supplies: 0, maintenance: maint }, null), true);
});

check('parseLocation to E/N', () => {
  // 以自動命名領地驗證：x=19344, z=26156 → E 6448, N 8719
  const loc = Core.parseLocation([0, { x: 19344, z: 26156, dimension: 1 }]);
  assert.strictEqual(loc.e, 6448);
  assert.strictEqual(loc.n, 8719);
  assert.strictEqual(loc.dimension, 1);
  assert.strictEqual(Core.parseLocation(null), null);
  assert.strictEqual(Core.parseLocation([1, {}]), null);
});

check('tierFromLearned max tier', () => {
  const tierById = { '1': 2, '200': 3, '254714033': 4, '300': 3 };
  assert.strictEqual(Core.tierFromLearned([1, 200, 254714033, 300], tierById), 4);
  assert.strictEqual(Core.tierFromLearned([], tierById), null);
  assert.strictEqual(Core.tierFromLearned([999], tierById), null);
  assert.strictEqual(Core.tierFromLearned(null, tierById), null);
});

// 在線交集：九區聯集（成員在別區上線也算在線），id 字串/數字混用
check('countOnlineMembers union intersection', () => {
  const members = [
    { player_entity_id: '111' }, { player_entity_id: '222' }, { player_entity_id: '333' },
  ];
  const signedInUnion = new Set(['222', '999']); // 222 在別區上線
  assert.strictEqual(Core.countOnlineMembers(members, signedInUnion), 1);
  assert.strictEqual(Core.countOnlineMembers(members, ['111', '333']), 2);
  assert.strictEqual(Core.countOnlineMembers([], signedInUnion), 0);
  assert.strictEqual(Core.countOnlineMembers(members, new Set()), 0);
});

check('buildRows join + unknown supplies', () => {
  const region = { id: 18, name: 'Keldan' };
  const claims = [
    { entity_id: '1001', owner_player_entity_id: '501', name: 'Low', neutral: false },
    { entity_id: '1002', owner_player_entity_id: '502', name: 'Healthy', neutral: false },
    { entity_id: '1003', owner_player_entity_id: '503', name: 'Unknown', neutral: false },
    { entity_id: '1004', owner_player_entity_id: '0', name: 'Cave', neutral: true },
  ];
  const locals = [
    { entity_id: '1001', supplies: 10, treasury: 0, num_tiles: 1261, num_tile_neighbors: 7320, building_maintenance: 0, location: [0, { x: 20227, z: 24855, dimension: 1 }] },
    { entity_id: '1002', supplies: 90000, treasury: 100, num_tiles: 1261, num_tile_neighbors: 7320, building_maintenance: 0, location: [0, { x: 0, z: 0, dimension: 1 }] },
  ];
  const { rows, unknownClaimIds } = Core.buildRows(region, claims, locals);
  assert.strictEqual(rows.length, 1);
  assert.strictEqual(rows[0].name, 'Low');
  assert.strictEqual(rows[0].layer, 'member');
  assert.strictEqual(rows[0].takeoverLevel, 'member');
  assert.strictEqual(rows[0].coord.e, Math.round(20227 / 3));
  assert.deepStrictEqual(unknownClaimIds, ['1003']); // 中立 1004 不列入未知
});

check('buildRows with known members: zero-member healthy claim is outsider', () => {
  const region = { id: 18, name: 'Keldan' };
  const claims = [
    { entity_id: '2001', owner_player_entity_id: '501', name: 'RichNoMembers', neutral: false },
    { entity_id: '2002', owner_player_entity_id: '502', name: 'RichWithMembers', neutral: false },
  ];
  const locals = [2001, 2002].map(id => ({
    entity_id: String(id), supplies: 500000, treasury: 0, num_tiles: 1261,
    num_tile_neighbors: 7320, building_maintenance: 0,
    location: [0, { x: 0, z: 0, dimension: 1 }],
  }));
  const members = { '2001': [], '2002': [{ player_entity_id: '502', user_name: 'B' }] };
  const { rows } = Core.buildRows(region, claims, locals, members);
  assert.strictEqual(rows.length, 1);
  assert.strictEqual(rows[0].name, 'RichNoMembers');
  assert.strictEqual(rows[0].layer, 'outsider');
});

check('applyMembers zero-member reclassify + owner name + online', () => {
  const rows = [
    { claimId: '1', supplies: 950, maintenance: 13.2625, layer: 'countdown', takeoverLevel: null, hoursLeft: 71.6, ownerId: '501', ownerName: null, memberCount: null, onlineCount: null },
    { claimId: '2', supplies: 950, maintenance: 13.2625, layer: 'countdown', takeoverLevel: null, hoursLeft: 71.6, ownerId: '502', ownerName: null, memberCount: null, onlineCount: null },
  ];
  const members = {
    '1': [], // 零成員 → outsider
    '2': [
      { player_entity_id: '502', user_name: 'OwnerB' },
      { player_entity_id: '777', user_name: 'Alt' },
    ],
  };
  const out = Core.applyMembers(rows, members, new Set(['777']));
  assert.strictEqual(out[0].layer, 'outsider');
  assert.strictEqual(out[0].memberCount, 0);
  assert.strictEqual(out[0].onlineCount, 0);
  assert.strictEqual(out[1].layer, 'countdown');
  assert.strictEqual(out[1].ownerName, 'OwnerB');
  assert.strictEqual(out[1].onlineCount, 1);
});

check('filterRows region/query/no-online/sort', () => {
  const rows = [
    { name: 'Alpha', region: 18, hoursLeft: 30, supplies: 400, maintenance: 13, treasury: 0, memberCount: 1, tier: 3, onlineCount: 0 },
    { name: 'beta', region: 7, hoursLeft: 5, supplies: 60, maintenance: 13, treasury: 900, memberCount: 2, tier: 5, onlineCount: 1 },
    { name: 'Alphabet', region: 18, hoursLeft: 10, supplies: 130, maintenance: 13, treasury: 50, memberCount: 1, tier: 4, onlineCount: 0 },
  ];
  // 預設倒數排序
  assert.deepStrictEqual(Core.filterRows(rows, {}).map(r => r.name), ['beta', 'Alphabet', 'Alpha']);
  // 只看成員無人在線
  assert.deepStrictEqual(
    Core.filterRows(rows, { onlyNoOnline: true }).map(r => r.name), ['Alphabet', 'Alpha']);
  // region + 搜尋（大小寫不敏感）
  assert.deepStrictEqual(
    Core.filterRows(rows, { regions: new Set([18]), query: 'ALPHA' }).map(r => r.name),
    ['Alphabet', 'Alpha']);
  // treasury 排序（高→低）
  assert.deepStrictEqual(
    Core.filterRows(rows, { sort: 'treasury' }).map(r => r.name), ['beta', 'Alphabet', 'Alpha']);
  // onlineCount 未知（null）不算無人在線
  const unknown = [{ name: 'X', region: 18, hoursLeft: 1, supplies: 1, maintenance: 1, treasury: 0, onlineCount: null }];
  assert.strictEqual(Core.filterRows(unknown, { onlyNoOnline: true }).length, 0);
});

check('formatCountdown', () => {
  assert.strictEqual(Core.formatCountdown(0), '已歸零');
  assert.strictEqual(Core.formatCountdown(0.75), '約 45 分鐘');
  assert.strictEqual(Core.formatCountdown(33.24), '約 33.2 小時');
  assert.strictEqual(Core.formatCountdown(100), '約 4.2 天');
  assert.strictEqual(Core.formatCountdown(Infinity), '—');
});

check('summarizeRecruitment open orders only + easiest', () => {
  assert.strictEqual(Core.summarizeRecruitment([]), null);
  assert.strictEqual(Core.summarizeRecruitment([{ remaining_stock: 0 }]), null);
  const r = Core.summarizeRecruitment([
    { remaining_stock: 5, required_skill_id: 5, required_skill_level: 30, required_approval: false },
    { remaining_stock: 3, required_skill_id: 1, required_skill_level: 1, required_approval: false },
    { remaining_stock: 0, required_skill_id: 1, required_skill_level: 1 },
  ]);
  assert.strictEqual(r.openJoin, true);
  assert.strictEqual(r.orderCount, 2);
  assert.strictEqual(r.totalStock, 8);
  assert.strictEqual(r.requiredSkillId, 1); // ANY 優先
  assert.strictEqual(r.requiredSkillLevel, 1);
});

check('hoursToMemberThreshold', () => {
  const maint = 13.2625; // 成員門檻 312
  assert.strictEqual(Core.hoursToMemberThreshold(311, maint), 0);
  assert(near(Core.hoursToMemberThreshold(312, maint), 1 / maint));
  assert(near(Core.hoursToMemberThreshold(944, maint), (944 - 312 + 1) / maint)); // R18 Raistlund ≈47.7h
  assert.strictEqual(Core.hoursToMemberThreshold(10000, 0), Infinity);
});

check('classify open-join layer + actionable window', () => {
  const maint = 13.2625;
  // 開放加入 + supplies < 312 → open-join（視同可接管）
  const oj = Core.classify({ supplies: 311, maintenance: maint, memberCount: 3, openJoin: true });
  assert.strictEqual(oj.layer, 'open-join');
  assert.strictEqual(oj.actionableHours, 0);
  // 未開放加入同 supplies → member
  assert.strictEqual(Core.classify({ supplies: 311, maintenance: maint, memberCount: 3 }).layer, 'member');
  // 開放加入、歸零 78h（>72）但距成員門檻 54.6h → 以可行動時間入列 countdown
  const c = Core.classify({ supplies: 1035, maintenance: maint, memberCount: 3, openJoin: true });
  assert.strictEqual(c.layer, 'countdown');
  assert(c.hoursLeft > 72 && c.actionableHours < 72);
  // 未開放加入同 supplies → 不入列
  assert.strictEqual(Core.classify({ supplies: 1035, maintenance: maint, memberCount: 3 }).layer, null);
  // supplies ≤ 0 優先 outsider，不因開放加入降級
  assert.strictEqual(Core.classify({ supplies: 0, maintenance: maint, memberCount: 3, openJoin: true }).layer, 'outsider');
});

check('canTake open-join for non-member', () => {
  const row = { layer: 'open-join', supplies: 311, maintenance: 13.2625 };
  assert.strictEqual(Core.canTake(row, null), true); // 加入後接管
});

check('buildRows with recruitment: open-join + actionable countdown', () => {
  const region = { id: 18, name: 'Keldan' };
  const claims = [
    { entity_id: '3001', owner_player_entity_id: '501', name: 'OpenLow', neutral: false },
    { entity_id: '3002', owner_player_entity_id: '502', name: 'OpenSoon', neutral: false },
    { entity_id: '3003', owner_player_entity_id: '503', name: 'ClosedSoon', neutral: false },
  ];
  const locals = [
    { entity_id: '3001', supplies: 200, treasury: 0, num_tiles: 1261, num_tile_neighbors: 7320, building_maintenance: 0, location: [0, { x: 0, z: 0, dimension: 1 }] },
    { entity_id: '3002', supplies: 1035, treasury: 0, num_tiles: 1261, num_tile_neighbors: 7320, building_maintenance: 0, location: [0, { x: 0, z: 0, dimension: 1 }] },
    { entity_id: '3003', supplies: 1035, treasury: 0, num_tiles: 1261, num_tile_neighbors: 7320, building_maintenance: 0, location: [0, { x: 0, z: 0, dimension: 1 }] },
  ];
  const recruitment = {
    '3001': [{ remaining_stock: 10, required_skill_id: 1, required_skill_level: 1 }],
    '3002': [{ remaining_stock: 2, required_skill_id: 5, required_skill_level: 20 }],
  };
  const { rows } = Core.buildRows(region, claims, locals, null, recruitment);
  assert.strictEqual(rows.length, 2); // ClosedSoon 歸零 >72h 且未開放，不入列
  const low = rows.find(r => r.name === 'OpenLow');
  assert.strictEqual(low.layer, 'open-join');
  assert.strictEqual(low.openJoin, true);
  assert.strictEqual(low.recruit.totalStock, 10);
  const soon = rows.find(r => r.name === 'OpenSoon');
  assert.strictEqual(soon.layer, 'countdown');
  assert(soon.actionableHours < 72 && soon.hoursLeft > 72);
});

console.log(`\n${passed} tests passed`);
