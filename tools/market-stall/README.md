# 市集・攤位查詢

以道具為 key 查詢 BitCraft Online 9 區市集買賣單與攤位（barter stall）交易明細。

## 資料來源

瀏覽器直連社群 relay（`relay.bitcraftsync.app`，每區一條 WebSocket，
`wss://relay.bitcraftsync.app:<3000+region>/v1/database/idc-<region>/subscribe`，
子協定 `v1.json.spacetimedb`），唯讀訂閱遊戲公開資料表：

- 市集：`sell_order_state` / `buy_order_state` 以 `item_id` 索引查詢；
  貨包訂單以 Unpack 配方對照的 cargo id 查詢，單價以比例換算。
- 攤位：`barter_stall_state` 全表 → `trade_order_state` 以 `shop_entity_id`
  索引訂閱，前端以道具 id 過濾（offer_items 無索引）。
- 名稱/地點 join：`player_username_state`、`claim_state`、`building_state`、
  `building_nickname_state`、`deployable_state_v2`、`location_state`。
  建築型攤位有座標（N = z/3、E = x/3）；部署型攤位（Trader Stand）
  無公開座標。`deployable_state`（v1）現行版本已無資料，須用 v2。
- 稀有度/tier/中文名 join 本地靜態資料索引 `data/items-index.json`
  （由 query-planner 的 bitcraft-data.json 精簡產生，含 package 對照表）。

## 快取

- 攤位資料以**區域為單位**快取於 IndexedDB（`bitcraft-market-stall` /
  `stall-regions`，每區一條 `{ts, stalls, orders}`），**TTL 5 分鐘**，
  跨頁面重新整理有效。未過期的區域直接用快取、不連 relay；
  過期或缺失的區域才重抓（維持錯開連線＋重試）。
- 連線失敗不寫入快取；若該區有舊快取，降級顯示舊資料並在狀態列標示，
  無舊快取則該區列入失敗、結果可能不完整。
- 狀態列顯示攤位資料時間（快取/剛更新/部分更新），
  「重新整理攤位資料」按鈕可強制略過快取重抓 9 區。
- 市集為 item_id 索引查詢、payload 小（單區約 138B–4KB），維持即時不快取。
- IndexedDB 不可用時（隱私模式等）自動退回同頁面記憶體快取。

## 已知限制

- relay 偶有連線逾時（疑似握手限流），前端以錯開連線＋重試緩解；
  失敗區域會在狀態列標示，結果可能不完整。
- 攤位僅涵蓋 barter stall 訂單；少數建築型商店訂單
  （shop 不在 barter_stall_state 內）查不到。
- 訂單庫存 ∞（remaining_stock = 2147483647）表示未設上限，
  實際可交易量以攤位庫存為準，本頁未計算 available stock。
- 攤位資料首次載入需逐區下載訂單（每區約 60KB–630KB），
  之後 5 分鐘內走 IndexedDB 快取（見上「快取」）。

## 驗證紀錄（2026-12-17）

- 9 區 relay 全可連；市集 Luminite Ingot 賣單 35 / 買單 6 /
  最低賣 99 / 最高買 75，與 BitJita 完全一致。
- 攤位 9 區合計 1,389 攤、約 8,476 筆訂單，單區 payload ≤ 630KB。
- 座標與 BitJita 對照同尺度（location_state 原始值，BitJita 顯示值
  因建築中心點略有偏移）。
