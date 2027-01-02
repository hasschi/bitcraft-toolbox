# 可接管領地

列出 BitCraft Online 9 區「外人可接管／開放加入可直接接管／即將補給歸零／
成員門檻內」的領地，依可行動時間（歸零或達門檻較早者）排序，
附座標、Tier、維護費、成員與在線狀態。

## 機制依據

接管 reducer `claim_take_ownership`（2026-12-04 BitCraftPublic 快照）＋
2027-01-02 live relay 參數實查，研究報告見
`~/workspace/projects/bitcraft-research/claim-takeover.md`（本機研究檔，不在 repo 內）：

- 站在 claim totem ≤ 3 小格內操作；零成員或 `supplies ≤ 0` 時任何人可接管；
  `supplies > 0` 僅現有成員，且 supplies 嚴格小於
  `trunc(full_maintenance) × 小時數`（成員 24h／officer 48h／co-owner 72h）。
- 無費用、無冷卻、無保護期；接管後 supplies 不重置、原成員與 treasury 保留。
- 維護費 `full_maintenance = tiles_maintenance × upkeep_multiplier + building_maintenance`，
  tiles 依 `claim_tile_cost` 級距邊際累計（1–1000 格 0.01/格 … 16001+ 格 0.07/格），
  `upkeep_multiplier = max(1, exp(5.5 × (5.65 − num_tile_neighbors / num_tiles)))`。
  歸零倒數（小時）≈ `supplies / full_maintenance`。
- 實查當下九區「外人可接管」為 0 個（非中立領地 1,329 個，supplies≤0 與零成員皆 0），
  故頁面分四層：①可接管（外人）②開放加入可直接接管 ③即將歸零 <72h（主列表）
  ④成員門檻內（③的子集，含②）。
- **開放加入＝有招募單**（`claim_recruitment_state`，`remaining_stock > 0`）：
  `claim_apply_for_recruitment` 只查名額與技能門檻（`required_skill_id/level`，
  skill 1 = ANY），無距離、無費用；`required_approval` 欄位存在但快照未實作
  （`// todo`），申請即加入。新成員權限全關、成員表無加入時間欄位、無冷卻，
  立刻適用成員 24h 門檻。故開放加入且 supplies < 成員門檻者視同可接管（②，
  須先加入）；開放加入但未達門檻者以「距成員門檻時間」為可行動時間點入列 ③
  （較歸零早約 24 小時）。加入仍受成員上限（`max_members`）與技能門檻限制。
- 2027-01-02 實查：九區開放加入領地 405 個（招募單名額 >0、非中立），
  `required_approval` 全為 false、技能門檻中位數為 ANY 1 級（等同無門檻）；
  當下 supplies 已低於成員門檻者 0 個（② 為空），但倒數列表中有 6 個開放加入
  領地距成員門檻 43–70 小時（其中 4 個成員無人在線），是實際可提前行動的目標。

判定為依公開資料推導，非伺服端旗標；現行版本（1.1）機制未實機驗證，
歸零窗口可能極短，不承諾歸零後領地還在。

## 資料來源與查詢策略

瀏覽器直連社群 relay（`relay.bitcraftsync.app`，每區一條 WebSocket，
比照市集攤位頁 stagger 連線），唯讀訂閱公開資料表：

1. `claim_state WHERE neutral = false` ＋
   `claim_local_state WHERE supplies > 0 AND supplies < 100000` ＋
   `signed_in_player_state` ＋ `claim_recruitment_state`（全表，每區約 150 筆）。
   上限 100,000 涵蓋維護費 < 約 1,388/h 領地的 72h 窗口；
   `supplies > 0` 同時擋掉大量 supplies=0 的中立領地。
2. 候選領地（倒數 <72h／已達成員門檻）與 supplies 未知者（不在上表＝ ≤0 或 ≥上限）
   逐筆查 `claim_member_state`（claim 索引）／`claim_tech_state`，
   supplies 未知者另補查 `claim_local_state` 分辨歸零 vs 充足，
   owner 名字查 `player_username_state`。
3. Tier 由 `claim_tech_state.learned` 對 `claim_tech_desc.tier` 取 max；
   desc 為靜態表，只抓一次並快取 24 小時。
4. 座標取 `claim_local_state.location`（totem 小格座標），
   遊戲內座標 `E = round(x/3)`、`N = round(z/3)`。

「成員無人在線」定義（頁面已註明）：該領地成員無人在線，
以九區 `signed_in_player_state` 聯集 ∩ 成員名單判定（成員在任一區上線都算在線）；
非成員路人在領地內不在定義內。列表預設只顯示成員無人在線者，可切換顯示全部。

個人化標記：輸入角色名或 entity id，逐區查
`claim_member_state WHERE user_name = …`（或 `player_entity_id = …`），
標記「★ 你可接管／你是 X 等級，門檻未到」。輸入存於瀏覽器 localStorage。

## 快取

- 領地資料以**區域為單位**快取於 IndexedDB（`bitcraft-claim-takeover` /
  `claim-regions`），**TTL 5 分鐘**，跨重新整理有效；`claim_tech_desc`
  對照表快取 24 小時（key `tech-desc`）。
- 連線失敗不寫入快取；有舊快取時降級顯示並在狀態列標示，
  無舊快取的區域列入失敗、結果可能不完整（在線判定亦可能低估，
  因該區在線名單缺席）。
- 「重新整理資料」按鈕強制略過快取重抓 9 區。
- IndexedDB 不可用時退回同頁面記憶體快取。

## 已知限制

- 開放加入判定依招募單推導；若 1.1 已實作 `required_approval` 核准制，
  ② 與開放加入標記會高估（公開資料無法偵測核准流程）。招募名額可能在
  快取 5 分鐘內被用完，技能門檻與成員上限亦可能擋下加入。
- 零成員判定涵蓋低補給候選與 supplies 超出查詢上限的領地；
  supplies 充足（<100,000）且倒數 ≥72h 的零成員領地不在偵測範圍
  （實查九區零成員為 0 個）。
- 維護費 ≥ 約 1,388/h 且 supplies ≥100,000 的領地，理論上倒數可能 <72h
  而未列入（需極大或形狀極不緊湊的領地）。
- 在線狀態隨 5 分鐘快取延遲；歸零倒數不含原成員補給／路人賣補給的變數。
- relay 偶有連線逾時，前端以錯開連線＋重試緩解，失敗區域在狀態列標示。
- WebSocket 訊息須只認 `InitialSubscription` 為訂閱回應：已訂閱表的即時變更
  （`TransactionUpdate`）會穿插進來，誤認為下一筆訂閱結果會造成整批資料錯位
  （2027-01-02 實查踩到：成員/tier 全遺失、31 個領地誤判零成員）。
  市集攤位頁的 Conn 有相同寫法，尚未修正。

## 測試

```bash
node claim-core.test.js   # 維護費公式、門檻 trunc、倒數、分層、在線交集、篩選排序
node --check app.js && node --check claim-core.js
```

## BitJita 地圖串接

領地名稱（與座標）點擊後在右側面板以 iframe 嵌入 BitJita 地圖置中顯示，名稱旁 ↗ 新分頁開啟。URL 格式（BitJita 前端 hash 狀態）：`https://bitjita.com/map#4.5/<N>/<E>&sel=claim:<claimId>`，嵌入版加 `?embed=1`；N/E 為遊戲大格座標，與 totem 座標一致。勾選「追蹤 Yomu」會附加 `&pid=<entityId>`，地圖改置中到玩家即時位置。參考的 Map Link Generator 實際嵌入的是 bitcraftmap.com（`center=x,z&resourceId=&playerId=` 小格座標），本頁採 BitJita 原生格式。
