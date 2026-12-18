# 地城貢獻追蹤

即時顯示 BitCraft Online 地城／野外王戰鬥的貢獻度、loot 門檻進度、敵人血量與全體排名，
戰鬥結束後保留最終排名與本場次紀錄。

## 怎麼用

開網頁 → 輸入角色名稱搜尋 → 選好角色 → 按「開始追蹤」→ 去打地城。
手機開著放旁邊也可以（會嘗試保持螢幕亮著）。角色查詢欄位與網址 `?name=角色名` 即時同步，
複製連結分享或收藏，打開就會自動帶入並搜尋該角色。

## 原理

純前端、無後端。瀏覽器直接連社群維護的唯讀 relay（`relay.bitcraftsync.app`）：

- `GET /player?name=` 查角色 entity_id 與 region
- WebSocket（`v1.json.spacetimedb` 子協定）訂閱公開資料表：
  `contribution_state`、`enemy_state`、`health_state`、`player_username_state`，
  以及靜態表 `contribution_loot_desc`（loot 門檻）與 `enemy_desc`（怪物名稱／血量）
- 只讀公開資料，不碰遊戲客戶端、不需要登入。relay 限流 30 次握手/分鐘/IP，
  本工具維持單一長連線、斷線自動重連。

注意：entity_id 超過 JS 安全整數範圍，解析 relay 回傳的 JSON 前需先把
16 位以上整數轉成字串（見 `app.js` 的 `parseRow`），否則 ID 會被四捨五入而查不到資料。

## 已知限制

- 戰鬥結束判定：貢獻列被刪除時，若同交易也刪除了敵人的 `enemy_state`／`health_state`
  （死亡/despawn，伺服端此時結算 loot）或敵人血量已歸零，才顯示「最終排名」並記入紀錄；
  怪物還活著的脫戰重置（伺服端 `idle_reset` 清除全部貢獻、不結算）只會顯示
  「上一場已重置」與重置前分數，分數清除、下一場從零計算。若血量未知且敵人未消失，
  保守視為重置不結算。

- 玩家血量百分比以「本場看過的最高血量」估計最大值，半路加入的玩家可能看起來比實際健康。
- 敵人 buff 警示（ATTACK NOW / RUN）與戰利品結算尚未實作。
- 依賴第三方 relay 在線與遊戲資料表結構，遊戲改版可能暫時失效。

## 產權宣告

本站為非官方粉絲工具站。BitCraft Online、遊戲名稱、圖示、美術、文字與其他相關智慧財產權均屬 **Clockwork Labs, Inc.** 所有。本站與 Clockwork Labs 無隸屬、合作或背書關係。
