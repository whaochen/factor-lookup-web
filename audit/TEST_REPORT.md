# 測試與獨立驗證報告（TEST_REPORT）

- 執行日期：2026-12-17（臺灣時間）
- 基準 Commit：`7193afa`（基準 JSON 快照存於 `audit/baseline/`）
- 環境：Windows / Python 3.12.10 / TypeScript 5.9.3（`npx --no-install tsc`）

## 1. 執行指令

```powershell
cd D:\Projects\ghg-inventory-system\factor-lookup-web
npm run extract
python scripts/audit_independent.py
python scripts/verify_factors.py
python scripts/test_audit_suite.py
npm run typecheck
npm run build
```

## 2. 驗證結果摘要

| 套件 | 結果 | 說明 |
| --- | --- | --- |
| `audit_independent.py`（獨立 SAX + Decimal） | **PASS** | 附表一 182 格全量逐格比對 `mismatch=0`；114 熱值 6 筆 + 6.0.4 熱值 43 筆全數 `MATCH`；產出 10 份 CSV |
| `verify_factors.py`（Golden Tests） | **16/16 PASS** | 共 399 筆含完整溯源欄位（`invalid=0`） |
| `test_audit_suite.py`（T01–T26） | **26/26 PASS** | 涵蓋來源、解析、映射、GWP、生質、舍入、CSV 公式注入防護、跨工具契約 |
| Mutation Tests（M01–M09） | **9/9 KILLED** | 全部 9 項刻意變異（常數×1000、kg/t、CH₄/N₂O 互換、LPG 分母、NG1/NG2、缺矩陣列、GWP 28/30、NA→0、提前舍入）皆成功偵測 |
| `npm run typecheck` | **PASS** | `tsc --noEmit` 0 錯誤（已修正 `mobile_co2` 抽屜多餘欄位型別錯誤） |
| `npm run build` | **PASS** | 成功輸出靜態產物至 `dist/` |
| 瀏覽器互動回歸測試（本機） | **PENDING** | 將於本報告後透過無頭／內建瀏覽器或使用者手動開啟 `npm run preview` 確認 |

## 3. 獨立 Decimal 算術驗算（任務書 7.2）

詳見 [CALCULATION_RECONCILIATION.csv](./CALCULATION_RECONCILIATION.csv)，6 組固定燃燒 CO₂ 係數 × 114 熱值結果與任務書十進位 fixture 差值全為 `0.000000000000000`。

## 4. 舍入差異稽核（任務書 7.3）

詳見 [ROUNDING_AUDIT.csv](./ROUNDING_AUDIT.csv)：已全面採用 `BigInt` 精確十進位運算，內部自 `kg/TJ × 4.1868×10⁻⁹ × LHV` 計算單位係數，**絕不以提前舍入之 10 位 `kg/kcal` 反向計算**（避免對 N₂O = 0.1 kg/TJ 造成約 4.46% 誤差）。試算器同時提供「清冊合規分段舍入」與「全精度末端舍入」雙模式並即時顯示差值。
