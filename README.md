# 環境部溫室氣體排放係數與熱值查詢工具箱（113 年係數 × 114 年熱值）

獨立靜態 Web 工具箱（無後端、零留存、可單獨部署至 Cloudflare Pages 或任意靜態主機），提供企業與顧問一站式查詢：

1. **環境部《113年2月5日公告溫室氣體排放係數》**（環部授氣字第1139101231號，`[C-MOENV-113]`）：固定燃燒、移動燃燒、製程排放（含電子製品 10 張完整原始矩陣）、逸散排放，以及附表四 GWP 獨立工具箱連結。
2. **環境部《114年度熱值公告》**（`[C-MOENV-LHV-114]`，2026/02/10 發布）：已由官網公告截圖存證於 `refs/` 並轉錄 6 筆（車用汽油、柴油、液化石油氣 L/kg、NG1/NG2 天然氣），支援固定／移動燃燒表配對與試算器自動帶入。
3. **環境部《114年度電力排碳係數公告》**（`[C-MOENV-ELEC-114]`，2026/06/17 發布）：已由官網公告截圖存證於 `refs/`，收錄產業 `0.466`（企業盤查適用）、整體平均 `0.467`、民生住宅 `0.471` 公斤 CO₂e/度。
4. **透明「係數 × 熱值」互動試算器**：保留官方 `kg/TJ` 原值與 `kg/kcal` 換算值，自動帶入對應 114 年官方低位熱值並完整展開雙 `citation_id` 算式；未收錄燃料可切換「使用者自訂輸入」模式。

## 指令說明

```bash
# 1. 從 refs/ 程式化萃取 JSON 與稽核報告（僅需 Python 3 標準函式庫）
npm run extract

# 2. 執行 12 項 Golden Test 自動驗證
npm run verify

# 3. TypeScript 型別檢查
npm run typecheck

# 4. 建置靜態產物至 dist/
npm run build

# 5. 本機預覽（預設 http://localhost:4174）
npm run preview
```

## 補入《114 年度熱值公告》官方檔步驟

1. 前往 [環境部事業溫室氣體排放量資訊平台（Record_ID=3268）](https://ghgregistry.moenv.gov.tw/epa_ghg/News/NewsCont.aspx?Type_ID=1&Record_ID=3268) 下載官方公告附件。
2. 將附件放入 `refs/` 目錄（檔名含 `114` 或 `熱值`）。
3. 依官方附件格式於 `scripts/extract_factors.py` 補上解析邏輯，重新執行 `npm run extract`、`npm run verify` 與 `npm run build`。

## 靜態部署（Cloudflare Pages · 晧脈元素庫 S 硫）

- **GitHub Repository**：`whaochen/factor-lookup-web`
- **Production branch**：`main`
- **Framework preset**：`None`
- **Root directory**：`/`（留空）
- **Build command**：`npm install && npm run build`
- **Build output directory**：`dist`
- 已內建 `public/_headers`（安全標頭、CORS `Access-Control-Allow-Origin: *` 與快取）與 `public/_redirects`（`/guide` SPA fallback）。
- 已接入晧脈元素庫回航徽章（`symbol="S"`，第 16 號，硫）並串聯獨立 GWP 工具箱（`https://gwp-toolbox.pages.dev/`，元素 `F` 氟）。
