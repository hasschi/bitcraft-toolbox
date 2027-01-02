// 可接管領地核心邏輯（純函式，可在瀏覽器與 node 測試共用）
//
// 機制（2026-12-04 BitCraftPublic 快照 claim_take_ownership ＋ 2027-01-02 live relay 參數實查）：
// - 接管須站在 claim totem 距離 ≤ 3 小格內。
// - 零成員或 supplies ≤ 0：任何人（外人）可接管。
// - supplies > 0：僅現有成員，且 supplies 嚴格小於該等級門檻
//   required = trunc(full_maintenance) × 小時數（成員 24h / officer 48h / co-owner 72h）。
// - 無費用、無冷卻、無保護期；接管後 supplies 不重置，原成員與 treasury 保留。
// - 維護費 full_maintenance = tiles_maintenance × upkeep_multiplier + building_maintenance
//   tiles_maintenance 依 claim_tile_cost 級距邊際累計；
//   upkeep_multiplier = max(1, exp(5.5 × (5.65 − num_tile_neighbors / num_tiles)))。
// - 歸零倒數（小時）≈ supplies / full_maintenance（每小時 tick 扣除、四捨五入，誤差 < 1 小時）。
// - 開放加入＝有招募單（claim_recruitment_state，remaining_stock > 0）：申請即加入
//   （claim_apply_for_recruitment 只查 stock 與技能門檻、無距離/費用；required_approval
//   欄位存在但快照未實作，申請不需核准）。新成員權限全關、無加入冷卻，立刻適用
//   成員 24h 門檻 → 開放加入且 supplies < 成員門檻 = 外人加入後可直接接管。
//
// 注意：判定為依公開資料推導，非伺服端旗標；live 版（1.1）機制未驗證，
// 歸零窗口可能極短，不承諾歸零後領地還在。
(function (global) {
  'use strict';

  // claim_tile_cost 級距（live 實查）：[該級距上限格數, 每格每小時維護費]，邊際累計
  var TILE_COST_BRACKETS = [
    [1000, 0.01], [2000, 0.0125], [3000, 0.02], [4000, 0.025],
    [6000, 0.03], [8000, 0.035], [10000, 0.04], [13000, 0.05],
    [16000, 0.06], [Infinity, 0.07],
  ];

  // 成員等級 → 接管門檻小時數（live parameters_desc 實查）
  var TAKEOVER_HOURS = { member: 24, officer: 48, 'co-owner': 72 };
  var LEVEL_LABEL = { member: '成員', officer: 'officer', 'co-owner': 'co-owner' };

  var COUNTDOWN_WINDOW_HOURS = 72; // 「即將歸零」主列表窗口

  // 招募單技能門檻 skill_id → 繁中名（靜態資料 skills 表；1 = ANY 任何技能）
  var SKILL_NAMES = {
    1: '任何', 2: '伐木', 3: '木工', 4: '石工', 5: '採礦', 6: '鍛造', 7: '學者',
    8: '製皮', 9: '狩獵', 10: '裁縫', 11: '農耕', 12: '釣魚', 13: '烹飪',
    14: '採集', 15: '建造', 17: '馴服', 18: '獵殺者', 19: '經商',
    21: '航海', 22: 'Hexite採集',
  };

  function tilesMaintenance(numTiles) {
    var tiles = Math.max(0, Number(numTiles) || 0);
    var total = 0, prevCap = 0;
    for (var i = 0; i < TILE_COST_BRACKETS.length && tiles > prevCap; i++) {
      var cap = TILE_COST_BRACKETS[i][0], rate = TILE_COST_BRACKETS[i][1];
      total += (Math.min(tiles, cap) - prevCap) * rate;
      prevCap = cap;
    }
    return total;
  }

  function upkeepMultiplier(numTiles, numTileNeighbors) {
    var tiles = Number(numTiles) || 0;
    if (tiles <= 0) return 1;
    var ratio = (Number(numTileNeighbors) || 0) / tiles;
    return Math.max(1, Math.exp(5.5 * (5.65 - ratio)));
  }

  // local: claim_local_state 列（或同形物件）
  function fullMaintenance(local) {
    if (!local) return 0;
    return tilesMaintenance(local.num_tiles) *
      upkeepMultiplier(local.num_tiles, local.num_tile_neighbors) +
      (Number(local.building_maintenance) || 0);
  }

  // 門檻：trunc(full_maintenance) × 小時數（先截斷再乘，伺服端同法）
  function requiredSupplies(maintenance, hours) {
    return Math.trunc(maintenance) * Math.ceil(hours);
  }

  // 歸零倒數小時；supplies ≤ 0 回 0，維護費 ≤ 0（不會歸零）回 Infinity
  function hoursLeft(supplies, maintenance) {
    var s = Number(supplies);
    if (!(s > 0)) return 0;
    if (!(maintenance > 0)) return Infinity;
    return s / maintenance;
  }

  // claim_member_state 列 → 成員等級（權限旗標判定）
  function memberLevel(member) {
    if (!member) return null;
    if (member.co_owner_permission) return 'co-owner';
    if (member.officer_permission) return 'officer';
    return 'member';
  }

  // 目前 supplies 下「最低哪個成員等級已可接管」；未達任何門檻回 null。
  // supplies ≤ 0 時外人已可接管，此函式回 'member'（成員當然也可）。
  function lowestTakeoverLevel(supplies, maintenance) {
    var s = Number(supplies);
    if (s < requiredSupplies(maintenance, TAKEOVER_HOURS.member)) return 'member';
    if (s < requiredSupplies(maintenance, TAKEOVER_HOURS.officer)) return 'officer';
    if (s < requiredSupplies(maintenance, TAKEOVER_HOURS['co-owner'])) return 'co-owner';
    return null;
  }

  // 距成員（24h）門檻還要幾小時：已低於門檻回 0；維護費 ≤ 0 回 Infinity。
  // 門檻為嚴格小於，故分子 +1（supplies 須降到 required-1）。
  function hoursToMemberThreshold(supplies, maintenance) {
    var s = Number(supplies);
    var req = requiredSupplies(maintenance, TAKEOVER_HOURS.member);
    if (s < req) return 0;
    if (!(maintenance > 0)) return Infinity;
    return (s - req + 1) / maintenance;
  }

  // 招募單陣列 → 開放加入摘要；無有效單（stock ≤ 0）回 null。
  // easiest = 門檻最低的一張（ANY 優先、再比等級），代表外人加入的最低條件。
  function summarizeRecruitment(orders) {
    var open = (orders || []).filter(function (o) { return Number(o.remaining_stock) > 0; });
    if (!open.length) return null;
    var easiest = open.slice().sort(function (a, b) {
      var ka = (Number(a.required_skill_id) === 1 ? 0 : 1) * 1000 + (Number(a.required_skill_level) || 0);
      var kb = (Number(b.required_skill_id) === 1 ? 0 : 1) * 1000 + (Number(b.required_skill_level) || 0);
      return ka - kb;
    })[0];
    return {
      openJoin: true,
      orderCount: open.length,
      totalStock: open.reduce(function (n, o) { return n + Number(o.remaining_stock); }, 0),
      requiredSkillId: Number(easiest.required_skill_id) || 1,
      requiredSkillLevel: Number(easiest.required_skill_level) || 0,
      anyApproval: open.some(function (o) { return !!o.required_approval; }),
    };
  }

  // 分層判定：
  // - 'outsider'：外人可接管（supplies ≤ 0，或已知零成員）
  // - 'open-join'：開放加入（有招募單）且 supplies 已低於成員 24h 門檻，
  //   外人加入成為成員後可直接接管（視同可接管，須先加入）
  // - 'member'：supplies > 0 且已低於某成員等級門檻（需為該等級以上成員）
  // - 'countdown'：supplies > 0、未達門檻，但歸零倒數 < 72h；
  //   開放加入者改以「距成員門檻 < 72h」入列（可行動時間點較歸零早）
  // - null：不在列表範圍
  // memberCount 未知時傳 null（零成員判定僅涵蓋已查成員的候選領地）。
  // actionableHours = 外人最早可行動時間：開放加入取距成員門檻與歸零較早者。
  function classify(input) {
    var supplies = Number(input.supplies);
    var maintenance = Number(input.maintenance) || 0;
    var left = hoursLeft(supplies, maintenance);
    var toMember = hoursToMemberThreshold(supplies, maintenance);
    var actionable = input.openJoin ? Math.min(left, toMember) : left;
    var base = { hoursLeft: left, hoursToMember: toMember, actionableHours: actionable };
    if (supplies <= 0 || input.memberCount === 0) {
      return Object.assign(base, { layer: 'outsider', takeoverLevel: null });
    }
    if (input.openJoin && toMember === 0) {
      return Object.assign(base, { layer: 'open-join', takeoverLevel: 'member' });
    }
    var level = lowestTakeoverLevel(supplies, maintenance);
    if (level) return Object.assign(base, { layer: 'member', takeoverLevel: level });
    if (actionable < COUNTDOWN_WINDOW_HOURS) {
      return Object.assign(base, { layer: 'countdown', takeoverLevel: null });
    }
    return Object.assign(base, { layer: null, takeoverLevel: null });
  }

  // 我（level 等級成員；null = 非成員）現在能否接管此列
  function canTake(row, level) {
    if (row.layer === 'outsider' || row.layer === 'open-join') return true;
    if (!level || !(Number(row.supplies) > 0)) return false;
    return Number(row.supplies) <
      requiredSupplies(row.maintenance, TAKEOVER_HOURS[level]);
  }

  // claim_local_state.location：[0, {x, z, dimension}]（小格座標）→ 遊戲內座標 E/N
  function parseLocation(location) {
    var loc = null;
    if (Array.isArray(location)) {
      for (var i = 0; i < location.length; i++) {
        if (location[i] && typeof location[i] === 'object' && 'x' in location[i]) loc = location[i];
      }
    } else if (location && typeof location === 'object' && 'x' in location) {
      loc = location;
    }
    if (!loc) return null;
    return {
      x: Number(loc.x), z: Number(loc.z),
      dimension: Number(loc.dimension),
      e: Math.round(Number(loc.x) / 3),
      n: Math.round(Number(loc.z) / 3),
    };
  }

  // claim_tech_state.learned（tech id 陣列）對 claim_tech_desc tier 對照取 max
  function tierFromLearned(learned, tierByTechId) {
    if (!Array.isArray(learned) || !tierByTechId) return null;
    var max = null;
    for (var i = 0; i < learned.length; i++) {
      var id = learned[i];
      if (id && typeof id === 'object') id = id.id != null ? id.id : id[0];
      var tier = tierByTechId[String(id)];
      if (tier != null && (max == null || tier > max)) max = tier;
    }
    return max;
  }

  // 成員列 ∩ 九區在線聯集（signedInIds 為 Set 或陣列，元素轉字串比對）
  function countOnlineMembers(members, signedInIds) {
    var set = signedInIds instanceof Set ? signedInIds
      : new Set((signedInIds || []).map(String));
    var n = 0;
    for (var i = 0; i < (members || []).length; i++) {
      if (set.has(String(members[i].player_entity_id))) n++;
    }
    return n;
  }

  // 把一區的 claim_state（neutral=false）＋ claim_local_state join 成候選列。
  // locals 只含 supplies 在 (0, 上限) 的列時，沒有 local 的 claim 標 unknownSupplies，
  // 由呼叫端逐筆補查後再呼叫 buildRows（或直接把補查結果併入 locals）。
  // 回傳 { rows, unknownClaimIds }；rows 只含分層不為 null 者。
  // membersByClaimId 可選：已查到成員資料的領地（候選＋未知 supplies 者）以實際
  // 成員數判定，零成員即使 supplies 很高也列為 outsider；未查者成員數未知（null），
  // 零成員判定待 applyMembers 併入後重算。
  function buildRows(region, claims, locals, membersByClaimId, recruitmentByClaimId) {
    var localById = new Map();
    (locals || []).forEach(function (l) { localById.set(String(l.entity_id), l); });
    var rows = [], unknownClaimIds = [];
    (claims || []).forEach(function (claim) {
      if (claim.neutral) return;
      var id = String(claim.entity_id);
      var local = localById.get(id);
      if (!local) { unknownClaimIds.push(id); return; }
      var maintenance = fullMaintenance(local);
      var knownMembers = membersByClaimId ? membersByClaimId[id] : undefined;
      var recruit = recruitmentByClaimId
        ? summarizeRecruitment(recruitmentByClaimId[id]) : null;
      var c = classify({
        supplies: local.supplies, maintenance: maintenance,
        memberCount: knownMembers ? knownMembers.length : null,
        openJoin: !!recruit,
      });
      if (!c.layer) return;
      rows.push({
        claimId: id,
        region: region.id,
        regionName: region.name,
        name: claim.name || '',
        ownerId: String(claim.owner_player_entity_id || '0'),
        ownerName: null,
        supplies: Number(local.supplies),
        treasury: Number(local.treasury) || 0,
        numTiles: Number(local.num_tiles) || 0,
        maintenance: maintenance,
        hoursLeft: c.hoursLeft,
        hoursToMember: c.hoursToMember,
        actionableHours: c.actionableHours,
        openJoin: !!recruit,
        recruit: recruit,
        layer: c.layer,
        takeoverLevel: c.takeoverLevel,
        coord: parseLocation(local.location),
        tier: null,
        memberCount: null,
        onlineCount: null,
      });
    });
    return { rows: rows, unknownClaimIds: unknownClaimIds };
  }

  // 併入成員資料後重算分層（零成員 → outsider）與在線數。
  // membersByClaimId: { claimId: [claim_member_state 列] }；查過但無成員者給空陣列。
  function applyMembers(rows, membersByClaimId, signedInIds) {
    rows.forEach(function (row) {
      var members = membersByClaimId ? membersByClaimId[row.claimId] : undefined;
      if (!members) return;
      row.memberCount = members.length;
      row.onlineCount = countOnlineMembers(members, signedInIds);
      if (!row.ownerName) {
        for (var i = 0; i < members.length; i++) {
          if (String(members[i].player_entity_id) === row.ownerId) {
            row.ownerName = members[i].user_name || null;
            break;
          }
        }
      }
      var c = classify({
        supplies: row.supplies, maintenance: row.maintenance, memberCount: row.memberCount,
        openJoin: !!row.openJoin,
      });
      row.layer = c.layer;
      row.takeoverLevel = c.takeoverLevel;
      row.hoursLeft = c.hoursLeft;
      row.hoursToMember = c.hoursToMember;
      row.actionableHours = c.actionableHours;
    });
    return rows.filter(function (r) { return r.layer; });
  }

  // 篩選＋排序（純函式，UI 與測試共用）
  // opts: { regions:Set|陣列|null, query, onlyNoOnline, sort }
  // sort: 'countdown'（預設）| 'supplies' | 'maintenance' | 'treasury' | 'members' | 'tier'
  function filterRows(rows, opts) {
    opts = opts || {};
    var regions = opts.regions
      ? (opts.regions instanceof Set ? opts.regions : new Set(opts.regions)) : null;
    var q = String(opts.query || '').trim().toLowerCase();
    var out = (rows || []).filter(function (r) {
      if (regions && !regions.has(r.region)) return false;
      if (q && String(r.name).toLowerCase().indexOf(q) === -1) return false;
      if (opts.onlyNoOnline && !(r.onlineCount === 0)) return false;
      return true;
    });
    var key = {
      countdown: function (r) { return r.actionableHours != null ? r.actionableHours : r.hoursLeft; },
      supplies: function (r) { return r.supplies; },
      maintenance: function (r) { return -r.maintenance; },
      treasury: function (r) { return -r.treasury; },
      members: function (r) { return -(r.memberCount || 0); },
      tier: function (r) { return -(r.tier || 0); },
    }[opts.sort || 'countdown'] || function (r) { return r.hoursLeft; };
    out.sort(function (a, b) {
      var d = key(a) - key(b);
      if (d) return d;
      return ((a.actionableHours != null ? a.actionableHours : a.hoursLeft) -
        (b.actionableHours != null ? b.actionableHours : b.hoursLeft)) ||
        String(a.name).localeCompare(String(b.name));
    });
    return out;
  }

  // 倒數文字：<1h 以分鐘、<72h 以小時（一位小數）、其餘以天
  function formatCountdown(hours) {
    if (hours == null || !isFinite(hours)) return '—';
    if (hours <= 0) return '已歸零';
    if (hours < 1) return '約 ' + Math.max(1, Math.round(hours * 60)) + ' 分鐘';
    if (hours < 72) return '約 ' + (Math.round(hours * 10) / 10) + ' 小時';
    return '約 ' + (Math.round(hours / 24 * 10) / 10) + ' 天';
  }

  var api = {
    TILE_COST_BRACKETS: TILE_COST_BRACKETS,
    TAKEOVER_HOURS: TAKEOVER_HOURS,
    LEVEL_LABEL: LEVEL_LABEL,
    COUNTDOWN_WINDOW_HOURS: COUNTDOWN_WINDOW_HOURS,
    tilesMaintenance: tilesMaintenance,
    upkeepMultiplier: upkeepMultiplier,
    fullMaintenance: fullMaintenance,
    requiredSupplies: requiredSupplies,
    hoursLeft: hoursLeft,
    memberLevel: memberLevel,
    lowestTakeoverLevel: lowestTakeoverLevel,
    hoursToMemberThreshold: hoursToMemberThreshold,
    summarizeRecruitment: summarizeRecruitment,
    SKILL_NAMES: SKILL_NAMES,
    classify: classify,
    canTake: canTake,
    parseLocation: parseLocation,
    tierFromLearned: tierFromLearned,
    countOnlineMembers: countOnlineMembers,
    buildRows: buildRows,
    applyMembers: applyMembers,
    filterRows: filterRows,
    formatCountdown: formatCountdown,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.ClaimCore = api;
})(typeof window !== 'undefined' ? window : globalThis);
