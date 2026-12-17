#!/usr/bin/env python3
"""
自動驗證閘門：驗證 factors_113.json、citations.json、lhv_114.json 是否通過 12 項 Golden Case。
"""

from __future__ import annotations

import json
import math
import sys
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT / "src" / "data"


def load_json(name: str) -> Any:
    return json.loads((DATA_DIR / name).read_text(encoding="utf-8"))


def main() -> int:
    factors = load_json("factors_113.json")
    citations = load_json("citations.json")
    lhv = load_json("lhv_114.json")
    elec = load_json("electricity_114.json")
    lhv604 = load_json("lhv_604_legacy.json")

    valid_cids = {c["citation_id"] for c in citations}
    stat_by_row = {x["source_row"]: x for x in factors["stationary"]["items"]}
    mob_co2_by_row = {x["source_row"]: x for x in factors["mobile"]["co2_items"]}
    mob_non_by_row = {x["source_row"]: x for x in factors["mobile"]["ch4_n2o_items"]}
    proc_items = factors["process"]["items"]
    fug_by_row = {x["source_row"]: x for x in factors["fugitive"]["items"]}

    results: list[tuple[str, bool, str]] = []

    def check(label: str, cond: bool, detail: str) -> None:
        results.append((label, cond, detail))

    # 1. 固定燃燒 R12 車用汽油
    r12 = stat_by_row.get(12, {})
    check(
        "GT-01 固定燃燒 R12 車用汽油",
        r12.get("name_zh") == "車用汽油"
        and r12.get("name_en") == "Motor Gasoline"
        and r12.get("co2_kg_tj") == 69300
        and r12.get("ch4_kg_tj") == 3
        and r12.get("n2o_kg_tj") == 0.6,
        f"name={r12.get('name_zh')}/{r12.get('name_en')}, CO2={r12.get('co2_kg_tj')}, CH4={r12.get('ch4_kg_tj')}, N2O={r12.get('n2o_kg_tj')}",
    )

    # 2. 固定燃燒 R18 柴油
    r18 = stat_by_row.get(18, {})
    check(
        "GT-02 固定燃燒 R18 柴油",
        r18.get("name_zh") == "柴油"
        and r18.get("name_en") == "Gas/Diesel Oil"
        and r18.get("co2_kg_tj") == 74100
        and r18.get("ch4_kg_tj") == 3
        and r18.get("n2o_kg_tj") == 0.6,
        f"name={r18.get('name_zh')}/{r18.get('name_en')}, CO2={r18.get('co2_kg_tj')}, CH4={r18.get('ch4_kg_tj')}, N2O={r18.get('n2o_kg_tj')}",
    )

    # 3. 固定燃燒 R20 液化石油氣
    r20 = stat_by_row.get(20, {})
    check(
        "GT-03 固定燃燒 R20 液化石油氣",
        r20.get("name_zh") == "液化石油氣"
        and r20.get("co2_kg_tj") == 63100
        and r20.get("ch4_kg_tj") == 1
        and r20.get("n2o_kg_tj") == 0.1,
        f"name={r20.get('name_zh')}/{r20.get('name_en')}, CO2={r20.get('co2_kg_tj')}, CH4={r20.get('ch4_kg_tj')}, N2O={r20.get('n2o_kg_tj')}",
    )

    # 4. 固定燃燒 R31 無煙煤
    r31 = stat_by_row.get(31, {})
    check(
        "GT-04 固定燃燒 R31 無煙煤",
        r31.get("name_zh") == "無煙煤"
        and r31.get("name_en") == "Anthracite"
        and r31.get("co2_kg_tj") == 98300
        and r31.get("ch4_kg_tj") == 1
        and r31.get("n2o_kg_tj") == 1.5,
        f"name={r31.get('name_zh')}/{r31.get('name_en')}, CO2={r31.get('co2_kg_tj')}, CH4={r31.get('ch4_kg_tj')}, N2O={r31.get('n2o_kg_tj')}",
    )

    # 5. 固定燃燒 R46 天然氣
    r46 = stat_by_row.get(46, {})
    check(
        "GT-05 固定燃燒 R46 天然氣",
        r46.get("name_zh") == "天然氣"
        and r46.get("name_en") == "Natural Gas"
        and r46.get("co2_kg_tj") == 56100
        and r46.get("ch4_kg_tj") == 1
        and r46.get("n2o_kg_tj") == 0.1,
        f"name={r46.get('name_zh')}/{r46.get('name_en')}, CO2={r46.get('co2_kg_tj')}, CH4={r46.get('ch4_kg_tj')}, N2O={r46.get('n2o_kg_tj')}",
    )

    # 6. 移動燃燒 R9 車用汽油 CO2
    m9 = mob_co2_by_row.get(9, {})
    check(
        "GT-06 移動燃燒 R9 車用汽油 CO2",
        m9.get("name_zh") == "車用汽油" and m9.get("co2_kg_tj") == 69300,
        f"name={m9.get('name_zh')}, CO2={m9.get('co2_kg_tj')}",
    )

    # 7. 移動燃燒 R10 柴油 CO2
    m10 = mob_co2_by_row.get(10, {})
    check(
        "GT-07 移動燃燒 R10 柴油 CO2",
        m10.get("name_zh") == "柴油" and m10.get("co2_kg_tj") == 74100,
        f"name={m10.get('name_zh')}, CO2={m10.get('co2_kg_tj')}",
    )

    # 8. 移動燃燒 R24-R26 車用汽油 CH4/N2O
    m24, m25, m26 = mob_non_by_row.get(24, {}), mob_non_by_row.get(25, {}), mob_non_by_row.get(26, {})
    check(
        "GT-08 移動燃燒 R24–R26 車用汽油 CH4/N2O",
        (m24.get("ch4_kg_tj"), m24.get("n2o_kg_tj")) == (33, 3.2)
        and (m25.get("ch4_kg_tj"), m25.get("n2o_kg_tj")) == (25, 8)
        and (m26.get("ch4_kg_tj"), m26.get("n2o_kg_tj")) == (3.8, 5.7),
        f"R24=({m24.get('ch4_kg_tj')}/{m24.get('n2o_kg_tj')}), R25=({m25.get('ch4_kg_tj')}/{m25.get('n2o_kg_tj')}), R26=({m26.get('ch4_kg_tj')}/{m26.get('n2o_kg_tj')})",
    )

    # 9. 附表二_非金屬礦物製品製造 R5 CaCO3
    nm5 = next((x for x in proc_items if x["source_sheet"] == "附表二_非金屬礦物製品製造" and x["source_row"] == 5), {})
    mw_val = next((f["value"] for f in nm5.get("extra_fields", []) if f["label"] == "分子量"), "")
    check(
        "GT-09 附表二_非金屬 R5 CaCO3",
        "CaCO3" in nm5.get("name_zh", "") and mw_val == "100.0869" and nm5.get("value_display") == "0.43971",
        f"name={nm5.get('name_zh')}, MW={mw_val}, CO2={nm5.get('value_display')}",
    )

    # 10. 附表三 R8-R9 Bo
    fg8, fg9 = fug_by_row.get(8, {}), fug_by_row.get(9, {})
    check(
        "GT-10 附表三 R8–R9 最大甲烷產生量 Bo",
        fg8.get("value_display") == "0.6"
        and "BOD" in fg8.get("unit", "")
        and fg9.get("value_display") == "0.25"
        and "COD" in fg9.get("unit", ""),
        f"R8={fg8.get('value_display')} {fg8.get('unit')}, R9={fg9.get('value_display')} {fg9.get('unit')}",
    )

    # 11. 換算驗算：69,300 × 4.1868 × 10^-9 ≈ 2.9015 × 10^-4（對齊 2.90E-04 kg/kcal）
    # 註：原表 R6 表頭寫作 4186.8×10-9×10-3，數值同為 4.1868×10^-9（1 kcal = 4.1868×10^-9 TJ）
    kcal_to_tj = factors["meta"]["kcal_to_tj"]
    calc = 69300 * kcal_to_tj
    ods_val = r12.get("co2_kg_kcal_ods") or 0.0
    check(
        "GT-11 單位換算驗算 (69,300 kg/TJ → kg/kcal)",
        math.isclose(calc, 2.9014524e-4, rel_tol=1e-9)
        and math.isclose(calc, ods_val, rel_tol=1e-12)
        and r12.get("co2_kg_kcal_display") == "2.90E-04",
        f"calc={calc:.10e}, ods={ods_val:.10e}, display={r12.get('co2_kg_kcal_display')}, factor={kcal_to_tj}",
    )

    # 12. 全部資料列均具備非空 citation_id、source_sheet 與有效 source_row
    all_records = (
        factors["stationary"]["items"]
        + factors["mobile"]["co2_items"]
        + factors["mobile"]["ch4_n2o_items"]
        + factors["process"]["items"]
        + factors["fugitive"]["items"]
        + lhv.get("items", [])
        + elec.get("items", [])
        + lhv604.get("items", [])
    )
    bad = []
    for rec in all_records:
        cid = rec.get("citation_id")
        sh = rec.get("source_sheet")
        sr = rec.get("source_row")
        if not cid or cid not in valid_cids or not sh or not isinstance(sr, int) or sr <= 0:
            bad.append(rec.get("id", "?"))
    lhv_guard = not (lhv.get("status") == "missing_official_file" and len(lhv.get("items", [])) > 0)
    check(
        "GT-12 全資料列溯源欄位完整性與 114 熱值零捏造守衛",
        len(bad) == 0 and lhv_guard and len(all_records) > 0,
        f"total={len(all_records)}, invalid={len(bad)}, lhv_status={lhv.get('status')}, lhv_items={len(lhv.get('items', []))}",
    )

    # 13. 114 年度熱值公告數值驗證（對齊 2026/02/10 官方截圖）
    lhv_by_id = {x["id"]: x for x in lhv.get("items", [])}
    check(
        "GT-13 114 年度熱值公告（6 筆，2026/02/10 截圖存證）",
        lhv.get("status") == "verified"
        and lhv_by_id.get("lhv114-gasoline", {}).get("lhv") == 7586
        and lhv_by_id.get("lhv114-diesel", {}).get("lhv") == 8636
        and lhv_by_id.get("lhv114-lpg-l", {}).get("lhv") == 5993
        and lhv_by_id.get("lhv114-lpg-kg", {}).get("lhv") == 10972
        and (lhv_by_id.get("lhv114-ng1", {}).get("hhv"), lhv_by_id.get("lhv114-ng1", {}).get("lhv")) == (8963, 8067)
        and (lhv_by_id.get("lhv114-ng2", {}).get("hhv"), lhv_by_id.get("lhv114-ng2", {}).get("lhv")) == (9698, 8728),
        f"status={lhv.get('status')}, count={len(lhv.get('items', []))}",
    )

    # 14. 114 年度電力排碳係數驗證（對齊 2026/06/17 官方截圖）
    elec_by_id = {x["id"]: x for x in elec.get("items", [])}
    check(
        "GT-14 114 年度電力排碳係數（3 筆，2026/06/17 截圖存證）",
        elec.get("status") == "verified"
        and elec_by_id.get("elec114-industry", {}).get("value") == 0.466
        and elec_by_id.get("elec114-overall", {}).get("value") == 0.467
        and elec_by_id.get("elec114-residential", {}).get("value") == 0.471,
        f"status={elec.get('status')}, industry={elec_by_id.get('elec114-industry', {}).get('value')}, overall={elec_by_id.get('elec114-overall', {}).get('value')}, residential={elec_by_id.get('elec114-residential', {}).get('value')}",
    )

    # 15. 係數 × 熱值試算交叉驗算（車用汽油：69,300 × 4.1868e-9 × 7,586 ≈ 2.20104 kg CO2/L）
    gas_co2_per_l = 69300 * kcal_to_tj * 7586
    check(
        "GT-15 車用汽油 CO2 單位排放係數試算 (kg CO2/L)",
        math.isclose(gas_co2_per_l, 2.20104179064, rel_tol=1e-9),
        f"69300 × 4.1868e-9 × 7586 = {gas_co2_per_l:.6f} kg CO2/L (ROUND4={gas_co2_per_l:.4f})",
    )

    # 16. 6.0.4 舊版熱值萃取驗證（非最新，必須標記 is_legacy=True 與 C-EPA-604）
    b604 = {(x["emission_form"], x["fuel_zh"]): x for x in lhv604.get("items", [])}
    check(
        "GT-16 6.0.4 舊版熱值萃取與註記（非最新，108年6月）",
        lhv604.get("status") == "verified_legacy"
        and len(lhv604.get("items", [])) == 43
        and b604.get(("固定源", "無煙煤"), {}).get("value") == 7100
        and b604.get(("固定源", "蒸餘油(燃料油)"), {}).get("value") == 9600
        and b604.get(("固定源", "車用汽油"), {}).get("value") == 7800
        and b604.get(("固定源", "一般廢棄物"), {}).get("value") == 2029.61
        and b604.get(("移動源", "液化天然氣"), {}).get("value") == 9000
        and all(x.get("is_legacy") is True and x.get("citation_id") == "C-EPA-604" for x in lhv604.get("items", [])),
        f"count={len(lhv604.get('items', []))}, fuel_oil={b604.get(('固定源', '蒸餘油(燃料油)'), {}).get('value')}, lng_mob={b604.get(('移動源', '液化天然氣'), {}).get('value')}",
    )

    passed = sum(1 for _, ok, _ in results if ok)
    print(f"=== Golden Test 結果：{passed}/{len(results)} ===")
    for label, ok, detail in results:
        status = "PASS" if ok else "FAIL"
        print(f"[{status}] {label} -> {detail}")

    return 0 if passed == len(results) else 1


if __name__ == "__main__":
    raise SystemExit(main())
