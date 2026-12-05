# 鐵律競場

使用桌機鍵盤與滑鼠遊玩的繁體中文車輛對戰遊戲，包含 2–4 人好友對戰、單人爬塔與 2–4 人合作爬塔。

## 本機執行

需要 Node.js 22 以上。安裝依賴並啟動開發頁面：

```powershell
npm ci
npm run dev
```

使用桌機瀏覽器開啟 Vite 顯示的本機網址。房主建立好友房或合作房後分享六位邀請碼／邀請連結；其他玩家開啟同一個靜態頁面並輸入邀請碼即可加入。單人模式完全在本機瀏覽器執行。

## 多人連線架構

多人即時狀態由房主瀏覽器權威模擬，使用 WebRTC DataChannel 點對點同步。PeerJS Cloud 僅負責連線信令，預設使用 Google STUN 協助穿越 NAT；不使用雲端資料庫或中央遊戲伺服器傳送戰鬥狀態。房主必須在整場遊戲期間保持頁面開啟，房主關閉或重新載入頁面時，房間即結束。

若玩家的網路無法透過 STUN 建立直連，可設定自有 TURN 服務。TURN 憑證不可寫入或提交至靜態網站；可設定 `VITE_TURN_CREDENTIALS_URL` 指向支援 CORS 的短效憑證服務，回應格式為 `{ "iceServers": [{ "urls": "...", "username": "...", "credential": "..." }] }`。也可用 `VITE_ICE_SERVERS` 設定公開的 ICE server JSON 陣列，但不可放入長效密鑰。

## 部署至 GitHub Pages

儲存庫已附 GitHub Actions 工作流程。將變更推送至 `main` 後，工作流程會建置靜態檔案並部署到 Pages。首次部署前，前往 GitHub 儲存庫 **Settings → Pages**，將 **Build and deployment → Source** 設為 **GitHub Actions**。部署完成後，標準專案網址為 `https://<GitHub 帳號>.github.io/BattleCar/`；邀請連結會保留 `/BattleCar/` 子路徑。

TURN 設定可在儲存庫 **Settings → Secrets and variables → Actions → Variables** 建立 `ICE_SERVERS_JSON` 或 `TURN_CREDENTIALS_URL`。這些值會被編入公開網頁；只設定公開 ICE 資料或憑證服務網址，絕不可設定 TURN 長效密碼。

也可使用 [Render Static Site Blueprint](./render.yaml) 或其他靜態網站代管服務；建置命令為 `npm ci && npm run build`，輸出目錄為 `dist`。自訂部署路徑時，建置前將 `VITE_BASE_PATH` 設為包含前後斜線的基底路徑。

## 操作

| 動作 | 鍵位 |
| --- | --- |
| 移動 | `W` `A` `S` `D` 或方向鍵 |
| 瞄準和射擊 | 移動滑鼠，按住左鍵射擊 |
| 爬塔中上下車 | `E`，上車須靠近自己的可用車輛 |
| 爬塔中修車 | 下車後靠近停放的受損車輛，按住 `R` |
| 合作救援 | 下車後靠近倒地隊友，按住 `F` |

對戰以 120 秒內的擊毀積分排名，平手時並列第一。爬塔由房主選擇路線，每個車手各選自己的升級。擊敗最後一名首領後直接結算。

## 修改內容

修改 `data/content.json` 後重新建置或重啟開發頁面；瀏覽器啟動時會驗證資料結構與數值範圍。

| 欄位 | 用途 |
| --- | --- |
| `vehicles`、`weapons` | 車庫選項與耐久、移速、射擊間隔等數值 |
| `items`、`upgrades` | 道具及其出現權重、爬塔升級及其效果 |
| `maps` | 地圖尺寸、障礙物、出生點與道具點。座標原點位於左上，障礙物格式為 `[x, y, 寬, 高]` |
| `enemies`、`encounters` | 敵人數值與每個小關的地圖、敵人組合及補給 |
| `acts` | 各大關的小關順序與分岔。`stages` 中每一組是同一個進度可選的小關。最末一組為首領關 |
| `rules` | 對戰時間、重生、道具刷新、救援與合作敵人增量 |

同一類的 `id` 須唯一，引用地圖、敵人或小關時使用該類的 `id`。遊戲會在啟動時驗證資料。

## 開發驗證

```powershell
npm.cmd ci
npm.cmd run check
npm.cmd run build
npm.cmd test
```

測試會使用假的 PeerJS 傳輸驗證房間建立、權威狀態、固定 Tick、輸入確認與斷線恢復，並以已安裝的 Chrome、Chromium 或 Edge 驗證建置後的靜態頁面。若瀏覽器執行檔位於自訂位置，請用 `BROWSER_PATH` 指定。
