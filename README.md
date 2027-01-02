# BitCraft 工具箱（非官方粉絲工具）

針對 **BitCraft Online** 的工具集合，資料來自 Clockwork Labs 開源的 [BitCraftPublic](https://github.com/clockworklabs/BitCraftPublic) 靜態資料。

線上版：GitHub Pages（repo 公開後於 Settings → Pages 啟用，來源選 main branch / root）。

## 工具列表

| 工具 | 路徑 | 說明 |
|---|---|---|
| 查詢與製作規劃器 | `tools/query-planner/` | 道具／裝備／配方快速查詢（Tier、Tag、稀有度、技能篩選）、遊戲風 hover tooltip、從資源蒐集角度展開到基礎道具的製作規劃器 |
| 地城貢獻追蹤 | `tools/dungeon-contribution/` | 瀏覽器直連社群 relay，即時顯示地城貢獻度、loot 門檻進度、敵人血量與排名，附本場次結算紀錄 |
| 市集・攤位查詢 | `tools/market-stall/` | 以道具為 key 查 9 區市集買賣單與攤位交易明細，攤位資料 IndexedDB 快取 5 分鐘 |
| 可接管領地 | `tools/claim-takeover/` | 9 區外人可接管／72 小時內補給歸零／成員門檻內領地清單，附歸零倒數、座標與成員在線狀態 |

## 本地運行

```bash
python3 -m http.server 8931
# 瀏覽器開 http://localhost:8931/
```

## 資料更新

`tools/query-planner/tools/parse_static_data.py` 可從 BitCraftPublic 的 StaticData 重新解析出 `data/bitcraft-data.json`，作法見該工具資料夾內的 README。

## 產權宣告

本站為非官方粉絲工具站。BitCraft Online、遊戲名稱、圖示、美術、文字與其他相關智慧財產權均屬 **Clockwork Labs, Inc.** 所有。本站與 Clockwork Labs 無隸屬、合作或背書關係。
