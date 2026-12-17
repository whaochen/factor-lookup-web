# 晧脈元素庫 · S 硫｜排放係數與熱值查詢工具箱
## 自我稽核與發布允收報告（FACTOR_LOOKUP_AUDIT_REPORT）

- 稽核日期：2026-12-17（臺灣時間）
- 基準 Commit：`7193afa`（基準快照：`audit/baseline/*.json`）
- 目標專案：`D:\Projects\ghg-inventory-system\factor-lookup-web`
- **正式發布允收判定**：**`BLOCKED`（條件式通過：程式／資料／獨立驗證全數 PASS，待補 2 項外部證據／實測後即可轉為 PASS）**
  - **阻塞理由**（詳見 [UNRESOLVED_ISSUES.md](./UNRESOLVED_ISSUES.md)）：
    1. `U01`：環境部 2026/06/17 電力排碳係數公告之 PDF 附件（`附件_114年度電力排碳係數.pdf`）尚未下載存證於 `refs/`（目前為 `verified_text_attachment_pending`）。
    2. `U05`：尚未完成 6 分頁 × 深淺色 × 手機寬度之真實瀏覽器互動回歸截圖。
  - **重要**：未經使用者另行授權，本次**未執行** `git push` 或任何公開部署。

---

## 1. 任務書高優先疑義（F01–F10）修正總表

| ID | 優先 | 原問題 | 實證查核與修正結果 | 狀態 |
| --- | --- | --- | --- | --- |
| F01 | P0 | `兆焦耳(TJ)` 可能與大陸術語 `MJ` 混淆 | 全站公式條與指南明示 `TJ（terajoule，10¹² J，非 MJ = 10⁶ J）`；保留原表公式 `4186.8×10⁻⁹×10⁻³`。 | **FIXED** |
| F02 | P0 | 固定燃燒 R11 `液化天然氣 (NGLs)` 與 `LNG` 易混淆 | 保留官方原名，新增 `naming_warning` 欄位與 `⚠️ NGL≠LNG` 徽章／抽屜／試算警示；6.0.4 配對依排放形式隔離，並加註 R25 `kcal/M3` 疑義。 | **FIXED** |
| F03 | P0 | 靜態 HTML 殘留「114 年熱值官方檔尚未匯入」矛盾文字 | 清空 `index.html` 靜態警語，改由 4 態模型（`verified_text_no_attachment` / `verified_text_attachment_pending` 等）由 JS 動態渲染。 | **FIXED** |
| F04 | P1 | 附表四硬編碼 `70`，指南顯示 `66` | 經獨立 SAX 核對，R3–R70 共 **66 筆有效資料列**（65 種不重複化學式、含 CH₄/石化 CH₄ 2 列、16 列 `<1` 定性，排除 2 列分組標題）。已改為動態綁定並顯示完整口徑。 | **FIXED** |
| F05 | P0 | 試算器缺 CH₄/N₂O + GWP CO₂e 合計 | 試算器新增 AR5/113 公告 GWP 換算（`CH₄=28` 燃燒 / `30` 石化製程逸散 / 不套用）、合計 `t CO₂e` 與 `kg CO₂e`、**生質 CO₂ 單獨揭露**（R51–R61，泥煤 R50 為非生質）、及移動源單邊警告。 | **FIXED** |
| F06 | P0 | 精度規範與浮點誤差風險 | 實查官方 `溫室氣體排放量清冊表單(範例).ods` 確認：活動數據 4 位、單位係數 10 位、排放量（公噸）4 位。改用 **`BigInt` 精確十進位運算**，新增「清冊合規分段舍入」與「全精度末端舍入」雙模式並即時顯示差值，嚴禁以舍入後 10 位 `kg/kcal` 反算。 | **FIXED** |
| F07 | P0 | 潤滑劑與石蠟共用 ODU=0.2 | 核對 113 ODS `附表二_非能源產品` R3、R7，兩者原文皆載明 `20 ton C/TJ × ODU (0.2) × 44/12`。指南已限縮文字「僅限潤滑劑、石蠟」，不概套至其他非能源產品。 | **FIXED** |
| F08 | P0 | 6.0.4 航空汽油自動配對 Jet Gasoline | 移除 `航空燃油-汽油型` 自動配對；試算器全面改為**不自動預設 6.0.4 舊版熱值**，且遇到多分支（NG1/NG2、LPG L/kg）預設未選取並阻斷計算直到使用者明確點選。 | **FIXED** |
| F09 | P0 | 114 產業電力 `0.466` 標「企業盤查適用」過寬 | 限縮為「限法定應盤查登錄事業之公用售電業外購電力適用」，拆分 `C-MOEA-ELEC-114`（6/2）與 `C-MOENV-ELEC-114`（6/17），並加註禁止再乘 GWP／熱值與 REC 警示。 | **FIXED** |
| F10 | P1 | 雙 citation 敘述過於絕對 | 限縮為「僅在實際採 113 係數 × 114 熱值衍生情境下才須同時記錄」。 | **FIXED** |

## 2. 額外主動修復項目
- **CSV 公式注入防護**：`csvCell()` 對 `=`, `+`, `-`, `@`, `\t`, `\r` 開頭欄位補前導單引號 `'`，並於固定燃燒 CSV 補入 `是否生質` 與 `資料性質 (official_value)`。
- **自訂熱值驗證**：嚴格阻斷 `NaN`、`Infinity`、`<= 0`；新增「自訂來源說明」與「適用年度」欄位並寫入算式與複製文字。
- **隱私聲明精確化**：Footer 明示 `localStorage` 僅存 `ef-theme` 深淺色偏好，外部僅載入 `hao-element-matrix` 回航徽章。
- **IPCC 2019 Refinement 說明**：明示 2019 Refinement 為 2006 指南增修版而非全面取代，並註記 `說明` R9 跨章引用原狀。
- **官方清冊表單範例登錄**：將 `溫室氣體排放量清冊表單(範例).ods` 複製至 `refs/` 並以 `C-MOENV-TEMPLATE` 登錄 SHA-256。

## 3. 14 項強制交付物清冊

1. [SOURCE_REGISTER.csv](./SOURCE_REGISTER.csv)
2. [FACTOR_RECONCILIATION.csv](./FACTOR_RECONCILIATION.csv)
3. [MATRIX_RECONCILIATION.csv](./MATRIX_RECONCILIATION.csv)
4. [LHV_RECONCILIATION.csv](./LHV_RECONCILIATION.csv)
5. [FUEL_MAPPING_AUDIT.csv](./FUEL_MAPPING_AUDIT.csv)
6. [ELECTRICITY_STEAM_AUDIT.csv](./ELECTRICITY_STEAM_AUDIT.csv)
7. [GWP_APPLICATION_AUDIT.csv](./GWP_APPLICATION_AUDIT.csv)
8. [CALCULATION_RECONCILIATION.csv](./CALCULATION_RECONCILIATION.csv)
9. [ROUNDING_AUDIT.csv](./ROUNDING_AUDIT.csv)
10. [CLAIM_VERIFICATION.csv](./CLAIM_VERIFICATION.csv)
11. [TEST_REPORT.md](./TEST_REPORT.md)
12. [UNRESOLVED_ISSUES.md](./UNRESOLVED_ISSUES.md)
13. [FACTOR_LOOKUP_AUDIT_REPORT.md](./FACTOR_LOOKUP_AUDIT_REPORT.md)（本文件）
14. [CHANGELOG.md](../CHANGELOG.md)
