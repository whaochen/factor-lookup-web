#!/usr/bin/env python3
"""
程式化萃取環境部《113年2月5日公告溫室氣體排放係數.ods》及檢查《114年度熱值公告》官方原始檔。
嚴格溯源原則：
- 零外部相依（僅使用 Python 標準函式庫 zipfile / xml.etree.ElementTree）。
- 正確展開 table:number-columns-repeated 與 table:number-rows-repeated。
- 正確保留原始工作表名稱（source_sheet）、1-based 原始列號（source_row）與 citation_id。
- 若 refs/ 尚未放入《114年度熱值公告》官方檔，嚴禁捏造數值，輸出 status=missing_official_file 與空清單。
"""

from __future__ import annotations

import hashlib
import json
import re
import sys
import zipfile
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
import xml.etree.ElementTree as ET

ROOT = Path(__file__).resolve().parent.parent
REFS_DIR = ROOT / "refs"
DATA_DIR = ROOT / "src" / "data"
AUDIT_DIR = ROOT / "data" / "audit"

ODS_113_NAME = "113年2月5日公告溫室氣體排放係數.ods"
ODS_CODES_NAME = "溫室氣體盤查作業相關代碼檔V2.ods"
ODS_604_NAME = "溫室氣體排放係數管理表6.0.4(修).ods"
ODS_TEMPLATE_NAME = "溫室氣體排放量清冊表單(範例).ods"
LHV_114_IMG_NAME = "114年度熱值公告_環境部官網截圖_20260210.jpg"
ELEC_114_IMG_NAME = "114年度電力排碳係數公告_環境部官網截圖_20260617.jpg"
ELEC_114_PDF_NAME = "附件_114年度電力排碳係數.pdf"
ODS_113_PATH = REFS_DIR / ODS_113_NAME
ODS_CODES_PATH = REFS_DIR / ODS_CODES_NAME
ODS_604_PATH = REFS_DIR / ODS_604_NAME
ODS_TEMPLATE_PATH = REFS_DIR / ODS_TEMPLATE_NAME
LHV_114_IMG_PATH = REFS_DIR / LHV_114_IMG_NAME
ELEC_114_IMG_PATH = REFS_DIR / ELEC_114_IMG_NAME
ELEC_114_PDF_PATH = REFS_DIR / ELEC_114_PDF_NAME

# 附表一 註2：1 千卡 (kcal) = 4.1868 × 10^-9 兆焦耳 (TJ)
# （原表表頭寫作 4186.8×10-9×10-3，數值同為 4.1868×10^-9）
KCAL_TO_TJ = 4.1868e-9

NS = {
    "table": "urn:oasis:names:tc:opendocument:xmlns:table:1.0",
    "text": "urn:oasis:names:tc:opendocument:xmlns:text:1.0",
    "office": "urn:oasis:names:tc:opendocument:xmlns:office:1.0",
}

T_NAME = f"{{{NS['table']}}}name"
T_ROW_REP = f"{{{NS['table']}}}number-rows-repeated"
T_COL_REP = f"{{{NS['table']}}}number-columns-repeated"
T_ROW_SPAN = f"{{{NS['table']}}}number-rows-spanned"
T_COL_SPAN = f"{{{NS['table']}}}number-columns-spanned"
O_VAL_TYPE = f"{{{NS['office']}}}value-type"
O_VAL = f"{{{NS['office']}}}value"


@dataclass
class Cell:
    text: str
    value: float | None
    value_type: str
    row_span: int = 1
    col_span: int = 1
    covered: bool = False


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def extract_cell_text(elem: ET.Element) -> str:
    parts = ["".join(p.itertext()) for p in elem.findall("text:p", NS)]
    return "\n".join(parts).strip()


def load_ods(path: Path) -> dict[str, dict[int, list[Cell]]]:
    """回傳 {sheet_name: {1_based_row: [Cell, ...]}}（已處理重複欄列與尾端空白）。"""
    sheets: dict[str, dict[int, list[Cell]]] = {}
    with zipfile.ZipFile(path, "r") as z:
        root = ET.fromstring(z.read("content.xml"))

    for table in root.findall(".//table:table", NS):
        name = table.attrib.get(T_NAME, "")
        sheet_rows: dict[int, list[Cell]] = {}
        r_idx = 0
        for row_el in table.findall("table:table-row", NS):
            r_rep = int(row_el.attrib.get(T_ROW_REP, "1"))
            cells: list[Cell] = []
            for cell_el in row_el:
                tag = cell_el.tag.split("}")[-1]
                if tag not in ("table-cell", "covered-table-cell"):
                    continue
                c_rep = int(cell_el.attrib.get(T_COL_REP, "1"))
                if c_rep > 200:
                    c_rep = 1  # ODS 常見尾端空白欄填充（如 1024）
                if tag == "covered-table-cell":
                    c = Cell(text="", value=None, value_type="", covered=True)
                else:
                    txt = extract_cell_text(cell_el)
                    vt = cell_el.attrib.get(O_VAL_TYPE, "")
                    raw_v = cell_el.attrib.get(O_VAL, "")
                    num_v: float | None = None
                    if vt in ("float", "percentage", "currency") and raw_v != "":
                        try:
                            num_v = float(raw_v)
                        except ValueError:
                            num_v = None
                    rs = int(cell_el.attrib.get(T_ROW_SPAN, "1"))
                    cs = int(cell_el.attrib.get(T_COL_SPAN, "1"))
                    c = Cell(text=txt, value=num_v, value_type=vt, row_span=rs, col_span=cs)
                cells.extend([c] * c_rep)

            while cells and (cells[-1].covered or cells[-1].text == ""):
                cells.pop()

            if r_rep > 50 and not cells:
                r_idx += r_rep
                continue
            for _ in range(r_rep):
                r_idx += 1
                if cells:
                    sheet_rows[r_idx] = cells
        sheets[name] = sheet_rows
    return sheets


def c_text(rows: dict[int, list[Cell]], r: int, col: int) -> str:
    row = rows.get(r)
    if not row or col >= len(row):
        return ""
    return row[col].text.strip()


def c_num(rows: dict[int, list[Cell]], r: int, col: int) -> float | None:
    row = rows.get(r)
    if not row or col >= len(row):
        return None
    cell = row[col]
    if cell.value is not None:
        return cell.value
    txt = cell.text.replace(",", "").strip()
    if not txt or txt.upper() in ("NA", "NM", "-", "無"):
        return None
    try:
        return float(txt)
    except ValueError:
        return None


def norm_inline(s: str) -> str:
    return re.sub(r"\s*\n\s*", " ", s).strip()


def split_zh_en(raw: str) -> tuple[str, str]:
    """將「中文\n(English)」或「中文（English）」拆成中文名與英文名。"""
    s = raw.strip()
    if "\n" in s:
        lines = [ln.strip() for ln in s.splitlines() if ln.strip()]
        zh_parts: list[str] = []
        en_parts: list[str] = []
        for ln in lines:
            stripped = ln.strip("()（）")
            if re.search(r"[\u4e00-\u9fff]", ln):
                zh_parts.append(ln)
            elif re.search(r"[A-Za-z]", stripped):
                en_parts.append(stripped)
            else:
                zh_parts.append(ln)
        if zh_parts and en_parts:
            return " ".join(zh_parts), " ".join(en_parts)
    m = re.match(r"^(.*?)\s*[（(]([A-Za-z0-9][^）)]*[A-Za-z0-9])[）)]\s*$", s)
    if m and re.search(r"[\u4e00-\u9fff]", m.group(1)):
        return m.group(1).strip(), m.group(2).strip()
    return norm_inline(s), ""


def extract_ipcc_from_notes(notes: list[str]) -> str:
    for n in reversed(notes):
        if "資料來源" in n or "IPCC" in n:
            return re.sub(r"^註\d*[:：]\s*(資料來源為)?", "", n).rstrip("。").strip()
    return ""


def parse_notice(rows: dict[int, list[Cell]]) -> dict[str, Any]:
    sheet = "說明"
    title = c_text(rows, 1, 0)
    doc_no_match = re.search(r"(環部授氣字第\d+號)", title)
    legal_basis = c_text(rows, 2, 1)
    announcement_text = c_text(rows, 3, 1)
    announcement_lines = [ln.strip() for ln in announcement_text.splitlines() if ln.strip()]

    schedules: list[dict[str, Any]] = []
    current_group = ""
    for r in range(5, 20):
        c0 = c_text(rows, r, 0)
        c1 = c_text(rows, r, 1)
        c2 = c_text(rows, r, 2)
        if c0 and not c1 and not c2:
            current_group = c0
            continue
        if c0 and not c1 and c2:
            schedules.append({
                "group": c0,
                "name": c0,
                "ipcc_source": norm_inline(c2),
                "source_sheet": sheet,
                "source_row": r,
                "citation_id": "C-MOENV-113",
            })
        elif c1:
            schedules.append({
                "group": current_group,
                "name": c1,
                "ipcc_source": norm_inline(c2),
                "source_sheet": sheet,
                "source_row": r,
                "citation_id": "C-MOENV-113",
            })

    return {
        "title": title,
        "doc_number": doc_no_match.group(1) if doc_no_match else "",
        "legal_basis": legal_basis,
        "announcement_lines": announcement_lines,
        "schedules": schedules,
        "source_sheet": sheet,
        "source_row_range": "R1-R19",
        "citation_id": "C-MOENV-113",
    }


def parse_stationary(rows: dict[int, list[Cell]]) -> dict[str, Any]:
    sheet = "附表一_固定燃燒排放源排放係數"
    legend = [c_text(rows, r, 1) for r in range(1, 5) if c_text(rows, r, 1)]
    footnotes = [c_text(rows, r, 0) for r in range(62, 66) if c_text(rows, r, 0)]
    ipcc = extract_ipcc_from_notes(footnotes)

    items: list[dict[str, Any]] = []
    cur_group_zh = ""
    cur_group_en = ""
    for r in range(9, 62):
        row = rows.get(r)
        if not row:
            continue
        cell0 = row[0] if len(row) > 0 else Cell("", None, "")
        cell1 = row[1] if len(row) > 1 else Cell("", None, "")
        cell2 = row[2] if len(row) > 2 else Cell("", None, "")
        cell3 = row[3] if len(row) > 3 else Cell("", None, "")

        if not cell0.covered and cell0.text:
            if cell0.col_span >= 2:
                # 單一燃料跨兩欄（無父分類）
                cur_group_zh = ""
                name_zh = norm_inline(cell0.text)
            else:
                cur_group_zh = norm_inline(cell0.text)
                name_zh = norm_inline(cell1.text)
        else:
            name_zh = norm_inline(cell1.text)

        if not cell2.covered and cell2.text:
            if cell2.col_span >= 2:
                cur_group_en = ""
                name_en = norm_inline(cell2.text)
            else:
                cur_group_en = norm_inline(cell2.text)
                name_en = norm_inline(cell3.text)
        else:
            name_en = norm_inline(cell3.text)

        co2 = c_num(rows, r, 4)
        ch4 = c_num(rows, r, 5)
        n2o = c_num(rows, r, 6)
        if not name_zh or co2 is None:
            continue

        is_biogenic = 51 <= r <= 61
        naming_warning = (
            "官方中英文差異警示：原表中文標示「液化天然氣」，但英文為 Natural Gas Liquids (NGLs，天然氣凝結油，64,200 kg/TJ)，"
            "與移動源 R15 之 Liquefied Natural Gas (LNG，56,100 kg/TJ) 及管線天然氣 (NG，56,100 kg/TJ) 屬不同燃料，嚴禁互換套用。"
            if r == 11
            else None
        )
        items.append({
            "id": f"stat-r{r}",
            "canonical_fuel_id": f"ipcc2006-stat-r{r}",
            "group_zh": cur_group_zh,
            "group_en": cur_group_en,
            "name_zh": name_zh,
            "name_en": name_en,
            "is_biogenic": is_biogenic,
            "naming_warning": naming_warning,
            "value_type": "official_value",
            "co2_kg_tj": co2,
            "ch4_kg_tj": ch4,
            "n2o_kg_tj": n2o,
            "co2_kg_kcal_ods": c_num(rows, r, 7),
            "ch4_kg_kcal_ods": c_num(rows, r, 8),
            "n2o_kg_kcal_ods": c_num(rows, r, 9),
            "co2_kg_kcal_display": c_text(rows, r, 7),
            "ch4_kg_kcal_display": c_text(rows, r, 8),
            "n2o_kg_kcal_display": c_text(rows, r, 9),
            "lhv_114_status": "not_in_source",
            "source_sheet": sheet,
            "source_row": r,
            "ipcc_source": ipcc,
            "notes": footnotes,
            "citation_id": "C-MOENV-113",
        })

    return {
        "legend": legend,
        "footnotes": footnotes,
        "header_formula_raw": norm_inline(c_text(rows, 6, 7)),
        "items": items,
    }


def parse_mobile(rows: dict[int, list[Cell]]) -> dict[str, Any]:
    sheet = "附表一_移動燃燒排放源排放係數"
    legend = [c_text(rows, r, 1) for r in range(1, 5) if c_text(rows, r, 1)]
    co2_notes = [c_text(rows, r, 0) for r in range(16, 20) if c_text(rows, r, 0)]
    ch4_notes = [c_text(rows, r, 0) for r in range(32, 36) if c_text(rows, r, 0)]
    co2_ipcc = extract_ipcc_from_notes(co2_notes)
    ch4_ipcc = extract_ipcc_from_notes(ch4_notes)

    co2_items: list[dict[str, Any]] = []
    for r in range(9, 16):
        name_zh = norm_inline(c_text(rows, r, 0))
        if not name_zh:
            continue
        co2_items.append({
            "id": f"mob-co2-r{r}",
            "name_zh": name_zh,
            "name_en": norm_inline(c_text(rows, r, 1)),
            "co2_kg_tj": c_num(rows, r, 2),
            "co2_kg_kcal_ods": c_num(rows, r, 3),
            "co2_kg_kcal_display": c_text(rows, r, 3),
            "lhv_114_status": "not_in_source",
            "source_sheet": sheet,
            "source_row": r,
            "ipcc_source": co2_ipcc,
            "notes": co2_notes,
            "citation_id": "C-MOENV-113",
        })

    ch4_n2o_items: list[dict[str, Any]] = []
    for r in range(24, 32):
        name_zh = norm_inline(c_text(rows, r, 0))
        if not name_zh:
            continue
        ch4_raw = c_text(rows, r, 2)
        n2o_raw = c_text(rows, r, 3)
        ch4_n2o_items.append({
            "id": f"mob-nonco2-r{r}",
            "name_zh": name_zh,
            "name_en": norm_inline(c_text(rows, r, 1)),
            "ch4_kg_tj": c_num(rows, r, 2),
            "n2o_kg_tj": c_num(rows, r, 3),
            "ch4_kg_tj_raw": ch4_raw,
            "n2o_kg_tj_raw": n2o_raw,
            "ch4_kg_kcal_ods": c_num(rows, r, 4),
            "n2o_kg_kcal_ods": c_num(rows, r, 5),
            "ch4_kg_kcal_display": c_text(rows, r, 4),
            "n2o_kg_kcal_display": c_text(rows, r, 5),
            "lhv_114_status": "not_in_source",
            "source_sheet": sheet,
            "source_row": r,
            "ipcc_source": ch4_ipcc,
            "notes": ch4_notes,
            "citation_id": "C-MOENV-113",
        })

    return {
        "legend": legend,
        "co2_footnotes": co2_notes,
        "ch4_n2o_footnotes": ch4_notes,
        "co2_items": co2_items,
        "ch4_n2o_items": ch4_n2o_items,
    }


def make_proc_item(
    item_id: str,
    sub_cat: str,
    sub_label: str,
    section: str,
    table_title: str,
    name_zh: str,
    name_en: str,
    gas: str,
    value_display: str,
    unit: str,
    extra: list[dict[str, str]],
    notes: list[str],
    sheet: str,
    row: int,
    row_end: int | None = None,
) -> dict[str, Any]:
    return {
        "id": item_id,
        "sub_category": sub_cat,
        "sub_category_label": sub_label,
        "section_title": section,
        "table_title": table_title,
        "name_zh": norm_inline(name_zh),
        "name_en": norm_inline(name_en),
        "gas": gas,
        "value_display": norm_inline(value_display),
        "unit": norm_inline(unit),
        "extra_fields": extra,
        "notes": notes,
        "ipcc_source": extract_ipcc_from_notes(notes),
        "source_sheet": sheet,
        "source_row": row,
        "source_row_end": row_end if row_end and row_end != row else None,
        "citation_id": "C-MOENV-113",
    }


def parse_process_non_metal(rows: dict[int, list[Cell]]) -> list[dict[str, Any]]:
    sheet = "附表二_非金屬礦物製品製造"
    items: list[dict[str, Any]] = []

    # (一) 常見碳酸鹽 R5-R11
    notes = [c_text(rows, 12, 0)]
    for r in range(5, 12):
        formula = c_text(rows, r, 0)
        m_zh, m_en = split_zh_en(c_text(rows, r, 1))
        mw = c_text(rows, r, 2)
        co2 = c_text(rows, r, 3)
        items.append(make_proc_item(
            f"nm-r{r}", "non_metal", "非金屬礦物", "（一）常見碳酸鹽物種", "碳酸鹽分子式、分子量及 CO2 含量",
            f"{formula}（{m_zh}）", m_en, "CO2", co2, "公噸/公噸碳酸鹽",
            [{"label": "分子式", "value": formula}, {"label": "礦石名稱", "value": m_zh}, {"label": "分子量", "value": mw}],
            notes, sheet, r,
        ))

    # (二) 水泥產品 R16
    notes = [c_text(rows, 17, 0), c_text(rows, 18, 0)]
    zh, en = split_zh_en(c_text(rows, 16, 0))
    items.append(make_proc_item(
        "nm-r16", "non_metal", "非金屬礦物", "（二）水泥產品", "水泥熟料預設係數",
        zh, en, "CO2", c_text(rows, 16, 1), "公噸/公噸熟料",
        [], notes, sheet, 16,
    ))

    # (三) 石灰產品 R22
    notes = [c_text(rows, 23, 0), c_text(rows, 24, 0)]
    zh, en = split_zh_en(c_text(rows, 22, 0))
    items.append(make_proc_item(
        "nm-r22", "non_metal", "非金屬礦物", "（三）石灰產品", "石灰預設係數",
        zh, en, "CO2", c_text(rows, 22, 1), "公噸/公噸石灰",
        [], notes, sheet, 22,
    ))

    # (三) 石灰類型 R27-R29
    notes = [c_text(rows, r, 0) for r in (30, 31, 32)]
    for r in range(27, 30):
        zh, en = split_zh_en(c_text(rows, r, 0))
        items.append(make_proc_item(
            f"nm-r{r}", "non_metal", "非金屬礦物", "（三）石灰產品", "依石灰類型區分",
            zh, en, "CO2", c_text(rows, r, 5), "公噸/公噸石灰",
            [
                {"label": "化學計量比率", "value": c_text(rows, r, 1)},
                {"label": "CaO 含量範圍 (%)", "value": c_text(rows, r, 2)},
                {"label": "MgO 含量範圍 (%)", "value": c_text(rows, r, 3)},
                {"label": "預設含量", "value": c_text(rows, r, 4)},
            ],
            notes, sheet, r,
        ))

    # (四) 玻璃產品 R36
    notes = [c_text(rows, r, 0) for r in (37, 38, 39)]
    zh, en = split_zh_en(c_text(rows, 36, 0))
    items.append(make_proc_item(
        "nm-r36", "non_metal", "非金屬礦物", "（四）玻璃產品", "玻璃預設係數",
        zh, en, "CO2", c_text(rows, 36, 1), "公噸/公噸玻璃",
        [], notes, sheet, 36,
    ))

    # (四) 玻璃種類 R43-R52
    notes = [c_text(rows, 53, 0), c_text(rows, 54, 0)]
    for r in range(43, 53):
        zh, en = split_zh_en(c_text(rows, r, 0))
        items.append(make_proc_item(
            f"nm-r{r}", "non_metal", "非金屬礦物", "（四）玻璃產品", "依玻璃種類區分",
            zh, en, "CO2", c_text(rows, r, 1), "公噸/公噸玻璃",
            [{"label": "碎玻璃比率", "value": c_text(rows, r, 2)}],
            notes, sheet, r,
        ))

    return items


def parse_process_chemical(rows: dict[int, list[Cell]]) -> list[dict[str, Any]]:
    sheet = "附表二_化學製品製造"
    items: list[dict[str, Any]] = []

    # (一) 氨氣生產 R5-R8, R10-R11
    notes = [c_text(rows, 12, 0)]
    cur_grp = ""
    for r in range(4, 12):
        if r in (4, 9):
            cur_grp = norm_inline(c_text(rows, r, 0))
            continue
        zh, en = split_zh_en(c_text(rows, r, 0))
        items.append(make_proc_item(
            f"ch-r{r}", "chemical", "化學製品", "（一）氨氣生產", "氨氣生產 CO2 排放係數",
            zh, en, "CO2", c_text(rows, r, 4), "公噸/公噸氨氣",
            [
                {"label": "工廠分組", "value": cur_grp},
                {"label": "總燃料需求", "value": c_text(rows, r, 1)},
                {"label": "碳含量因子", "value": c_text(rows, r, 2)},
                {"label": "碳氧化因子", "value": c_text(rows, r, 3)},
            ],
            notes, sheet, r,
        ))

    # (二) 硝酸生產 操作壓力分類 R17-R21
    notes = [c_text(rows, 22, 0)]
    for r in range(17, 22):
        zh, en = split_zh_en(c_text(rows, r, 1))
        ox = c_text(rows, r, 2)
        ab = c_text(rows, r, 3)
        pressure = f"氧化 {ox} / 吸收 {ab}" if ab else ox
        items.append(make_proc_item(
            f"ch-r{r}", "chemical", "化學製品", "（二）硝酸生產", "操作狀態與壓力 (Bar)",
            f"{c_text(rows, r, 0)} {zh}", en, "參數", pressure, "Bar",
            [{"label": "類型", "value": c_text(rows, r, 0)}],
            notes, sheet, r,
        ))

    # (二) 硝酸生產 N2O 係數 R26-R34
    notes = [c_text(rows, 35, 0)]
    for r in range(26, 35):
        zh, en = split_zh_en(c_text(rows, r, 0))
        items.append(make_proc_item(
            f"ch-r{r}", "chemical", "化學製品", "（二）硝酸生產", "N2O 排放係數",
            zh, en, "N2O", c_text(rows, r, 1), "公斤/公噸硝酸",
            [], notes, sheet, r,
        ))

    # (三) 己二酸生產 R38 (基準), R40-R43 (減量技術)
    notes = [c_text(rows, 38, 0), c_text(rows, 44, 0), c_text(rows, 45, 0)]
    for r in range(40, 44):
        zh, en = split_zh_en(c_text(rows, r, 0))
        items.append(make_proc_item(
            f"ch-r{r}", "chemical", "化學製品", "（三）己二酸生產", "減量技術去除率與使用率（基準 300 公斤 N2O/公噸）",
            zh, en, "N2O", f"去除率 {c_text(rows, r, 1)} / 使用率 {c_text(rows, r, 2)}", "比例（基準 300 公斤/公噸）",
            [
                {"label": "N2O 基準係數（未控制）", "value": "300 公斤/公噸己二酸"},
                {"label": "N2O 去除率", "value": c_text(rows, r, 1)},
                {"label": "技術使用率", "value": c_text(rows, r, 2)},
            ],
            notes, sheet, r,
        ))

    # (四) 己內醯胺 R48, 乙二醛/乙醛酸 R51-R52
    items.append(make_proc_item(
        "ch-r48", "chemical", "化學製品", "（四）己內醯胺、乙二醛、乙醛酸生產", "己內醯胺 N2O 排放係數",
        "己內醯胺（未控制）", "Caprolactam", "N2O", "9", "公斤/公噸己內醯胺",
        [], [c_text(rows, 48, 0), c_text(rows, 49, 0)], sheet, 48,
    ))
    notes = [c_text(rows, 53, 0), c_text(rows, 54, 0)]
    for r in (51, 52):
        zh, en = split_zh_en(c_text(rows, r, 0))
        items.append(make_proc_item(
            f"ch-r{r}", "chemical", "化學製品", "（四）己內醯胺、乙二醛、乙醛酸生產", "乙二醛/乙醛酸 N2O 排放係數",
            zh, en, "N2O", c_text(rows, r, 1), "公噸/公噸產品",
            [{"label": "N2O 去除率", "value": c_text(rows, r, 2)}],
            notes, sheet, r,
        ))

    # (五) 電石生產 1.碳化矽 R59
    notes = [c_text(rows, 60, 0)]
    zh, en = split_zh_en(c_text(rows, 59, 0))
    items.append(make_proc_item(
        "ch-r59", "chemical", "化學製品", "（五）電石生產", "1. 碳化矽製程",
        zh, en, "CO2 / CH4", f"CO2 {c_text(rows, 59, 1)}（石油焦基準） / {c_text(rows, 59, 3)}（電石基準）", "公噸 CO2/公噸；CH4 見詳情",
        [
            {"label": "CO2（公噸/公噸石油焦）", "value": c_text(rows, 59, 1)},
            {"label": "CH4（公斤/公噸石油焦）", "value": c_text(rows, 59, 2)},
            {"label": "CO2（公噸/公噸電石）", "value": c_text(rows, 59, 3)},
            {"label": "CH4（公斤/公噸電石）", "value": c_text(rows, 59, 4)},
        ],
        notes, sheet, 59,
    ))

    # (五) 2.碳化鈣 R64-R65
    notes = [c_text(rows, 66, 0)]
    for r in (64, 65):
        zh, en = split_zh_en(c_text(rows, r, 0))
        items.append(make_proc_item(
            f"ch-r{r}", "chemical", "化學製品", "（五）電石生產", "2. 碳化鈣製程",
            zh, en, "CO2 / CH4", f"CO2: {c_text(rows, r, 1)} / CH4: {c_text(rows, r, 2)}", "公噸/公噸石油焦",
            [
                {"label": "CO2（公噸/公噸石油焦）", "value": c_text(rows, r, 1)},
                {"label": "CH4（公噸/公噸石油焦，依原表）", "value": c_text(rows, r, 2)},
            ],
            notes, sheet, r,
        ))

    # (六) 二氧化鈦 R70-R71
    notes = [c_text(rows, 72, 0)]
    for r in (70, 71):
        zh, en = split_zh_en(c_text(rows, r, 0))
        items.append(make_proc_item(
            f"ch-r{r}", "chemical", "化學製品", "（六）二氧化鈦生產", "CO2 排放係數",
            zh, en, "CO2", c_text(rows, r, 1), "公噸/公噸產品",
            [], notes, sheet, r,
        ))

    # (七) 碳酸鈉 R76
    notes = [c_text(rows, 77, 0), c_text(rows, 78, 0)]
    zh, en = split_zh_en(c_text(rows, 76, 0))
    items.append(make_proc_item(
        "ch-r76", "chemical", "化學製品", "（七）碳酸鈉（純鹼/蘇打）生產", "CO2 排放係數",
        zh, en, "CO2", f"{c_text(rows, 76, 1)}（天然鹼礦） / {c_text(rows, 76, 2)}（碳酸鈉）", "公噸/公噸",
        [
            {"label": "CO2（公噸/公噸天然鹼礦 Trona）", "value": c_text(rows, 76, 1)},
            {"label": "CO2（公噸/公噸碳酸鈉 soda ash）", "value": c_text(rows, 76, 2)},
        ],
        notes, sheet, 76,
    ))

    # (八) 1.甲醇 R84-R91
    notes = [c_text(rows, r, 0) for r in (92, 93, 94)]
    feedstocks = [c_text(rows, 83, c) for c in range(1, 6)]
    for r in range(84, 92):
        zh, en = split_zh_en(c_text(rows, r, 0))
        pairs = []
        summary = []
        for idx, fs in enumerate(feedstocks, start=1):
            v = c_text(rows, r, idx)
            if v:
                pairs.append({"label": f"原料：{fs}", "value": v})
                summary.append(f"{fs}: {v}")
        items.append(make_proc_item(
            f"ch-r{r}", "chemical", "化學製品", "（八）石化和碳黑生產", "1. 甲醇生產 CO2 排放係數",
            zh, en, "CO2", "；".join(summary), "公噸/公噸甲醇",
            pairs, notes, sheet, r,
        ))

    # (八) 2.乙烯 R99-R101
    notes = [c_text(rows, 102, 0), c_text(rows, 103, 0)]
    fs_eth = [c_text(rows, 98, c) for c in range(1, 7)]
    for r in range(99, 102):
        zh, en = split_zh_en(c_text(rows, r, 0))
        pairs = [{"label": f"原料：{fs}", "value": c_text(rows, r, i)} for i, fs in enumerate(fs_eth, start=1)]
        summary = " / ".join(f"{fs} {c_text(rows, r, i)}" for i, fs in enumerate(fs_eth, start=1))
        items.append(make_proc_item(
            f"ch-r{r}", "chemical", "化學製品", "（八）石化和碳黑生產", "2. 乙烯生產 CO2 排放係數",
            zh, en, "CO2", summary, "公噸/公噸乙烯",
            pairs, notes, sheet, r,
        ))

    # (八) 3.二氯乙烷/氯乙烯 R108-R119
    notes = [c_text(rows, 120, 0), c_text(rows, 121, 0)]
    cur_grp = ""
    for r in range(108, 120):
        if r in (108, 112, 116):
            cur_grp = norm_inline(c_text(rows, r, 0))
            continue
        zh, en = split_zh_en(c_text(rows, r, 0))
        v1 = c_text(rows, r, 1)
        v2 = c_text(rows, r, 2)
        items.append(make_proc_item(
            f"ch-r{r}", "chemical", "化學製品", "（八）石化和碳黑生產", "3. 二氯乙烷/氯乙烯單體生產",
            f"{cur_grp} {zh}", en, "CO2", f"EDC {v1} / VCM {v2}", "公噸/公噸",
            [
                {"label": "製程群組", "value": cur_grp},
                {"label": "CO2（公噸/公噸二氯乙烷）", "value": v1},
                {"label": "CO2（公噸/公噸氯乙烯）", "value": v2},
            ],
            notes, sheet, r,
        ))

    # (八) 4.環氧乙烷 R126-R131 (含合併儲存格)
    notes = [c_text(rows, 132, 0), c_text(rows, 133, 0)]
    cur_p_zh, cur_p_en = "", ""
    for r in range(126, 132):
        raw0 = c_text(rows, r, 0)
        if raw0:
            cur_p_zh, cur_p_en = split_zh_en(raw0)
        eff = c_text(rows, r, 1)
        items.append(make_proc_item(
            f"ch-r{r}", "chemical", "化學製品", "（八）石化和碳黑生產", "4. 環氧乙烷生產",
            f"{cur_p_zh}（觸媒效率 {eff}）", cur_p_en, "CO2", c_text(rows, r, 2), "公噸/公噸環氧乙烷",
            [{"label": "選擇性觸媒效率", "value": eff}],
            notes, sheet, r,
        ))

    # (八) 5.丙烯腈 R138-R140
    notes = [c_text(rows, 141, 0), c_text(rows, 142, 0)]
    for r in range(138, 141):
        zh, en = split_zh_en(c_text(rows, r, 0))
        items.append(make_proc_item(
            f"ch-r{r}", "chemical", "化學製品", "（八）石化和碳黑生產", "5. 丙烯腈生產",
            zh, en, "CO2", c_text(rows, r, 1), "公噸/公噸丙烯腈",
            [], notes, sheet, r,
        ))

    # (八) 6.碳黑 R148-R150
    notes = [c_text(rows, 151, 0), c_text(rows, 152, 0)]
    for r in range(148, 151):
        zh, en = split_zh_en(c_text(rows, r, 0))
        items.append(make_proc_item(
            f"ch-r{r}", "chemical", "化學製品", "（八）石化和碳黑生產", "6. 碳黑生產",
            zh, en, "CO2", c_text(rows, r, 3), "公噸/公噸碳黑（總 CO2）",
            [
                {"label": "主原料 CO2", "value": c_text(rows, r, 1)},
                {"label": "副原料 CO2", "value": c_text(rows, r, 2)},
                {"label": "總 CO2", "value": c_text(rows, r, 3)},
            ],
            notes, sheet, r,
        ))

    # (九) 二氟一氯甲烷 (HCFC-22) R157-R159
    notes = [c_text(rows, 160, 0)]
    for r in range(157, 160):
        zh, en = split_zh_en(c_text(rows, r, 0))
        items.append(make_proc_item(
            f"ch-r{r}", "chemical", "化學製品", "（九）二氟一氯甲烷生產", "HFC-23 排放係數",
            zh, en, "HFC-23", c_text(rows, r, 1), "公斤 HFC-23/公斤 HCFC-22",
            [], notes, sheet, r,
        ))

    return items


def parse_process_metal(rows: dict[int, list[Cell]]) -> list[dict[str, Any]]:
    sheet = "附表二_金屬製品製造"
    items: list[dict[str, Any]] = []

    # (一) 1. 二氧化碳 R5-R17
    notes = [c_text(rows, r, 0) for r in (18, 19, 20)]
    cur_grp = ""
    for r in range(5, 18):
        if r in (5, 8, 11, 14):
            cur_grp = norm_inline(c_text(rows, r, 0))
            continue
        zh, en = split_zh_en(c_text(rows, r, 0))
        items.append(make_proc_item(
            f"mt-r{r}", "metal", "金屬製品", "（一）鐵、鋼及冶金焦生產", "1. 二氧化碳排放",
            zh, en, "CO2", c_text(rows, r, 1), "詳見項目名稱（公噸 CO2/公噸）",
            [{"label": "製程分類", "value": cur_grp}],
            notes, sheet, r,
        ))

    # (一) 2. 甲烷 R24-R26
    notes = [c_text(rows, 27, 0)]
    for r in range(24, 27):
        zh, en = split_zh_en(c_text(rows, r, 0))
        items.append(make_proc_item(
            f"mt-r{r}", "metal", "金屬製品", "（一）鐵、鋼及冶金焦生產", "2. 甲烷排放",
            zh, en, "CH4", c_text(rows, r, 1), "詳見項目名稱",
            [], notes, sheet, r,
        ))

    # (一) 3. 氧化亞氮 R31-R34
    notes = [c_text(rows, 35, 0)]
    for r in range(31, 35):
        zh, en = split_zh_en(c_text(rows, r, 0))
        items.append(make_proc_item(
            f"mt-r{r}", "metal", "金屬製品", "（一）鐵、鋼及冶金焦生產", "3. 氧化亞氮排放",
            zh, en, "N2O", c_text(rows, r, 1), "詳見項目名稱",
            [], notes, sheet, r,
        ))

    # (二) 鐵合金 CO2 R39-R47
    notes = [c_text(rows, 48, 0)]
    for r in range(39, 48):
        zh, en = split_zh_en(c_text(rows, r, 0))
        items.append(make_proc_item(
            f"mt-r{r}", "metal", "金屬製品", "（二）鐵合金生產", "鐵合金類型 CO2",
            zh, en, "CO2", c_text(rows, r, 1), "公噸/公噸產品",
            [], notes, sheet, r,
        ))

    # (二) 還原劑 CO2 R51-R56
    notes = [c_text(rows, 57, 0)]
    for r in range(51, 57):
        zh, en = split_zh_en(c_text(rows, r, 0))
        items.append(make_proc_item(
            f"mt-r{r}", "metal", "金屬製品", "（二）鐵合金生產", "還原劑類型 CO2",
            zh, en, "CO2", c_text(rows, r, 1), "公噸/公噸還原劑",
            [], notes, sheet, r,
        ))

    # (二) 鐵合金 CH4 R60-R63
    notes = [c_text(rows, 64, 0)]
    for r in range(60, 64):
        zh, en = split_zh_en(c_text(rows, r, 0))
        items.append(make_proc_item(
            f"mt-r{r}", "metal", "金屬製品", "（二）鐵合金生產", "合金 CH4",
            zh, en, "CH4", c_text(rows, r, 1), "公斤/公噸產品",
            [], notes, sheet, r,
        ))

    # (三) 鎂生產 R68-R69, R73
    notes = [c_text(rows, 70, 0)]
    for r in (68, 69):
        zh, en = split_zh_en(c_text(rows, r, 0))
        items.append(make_proc_item(
            f"mt-r{r}", "metal", "金屬製品", "（三）鎂生產", "原料 CO2",
            zh, en, "CO2", c_text(rows, r, 1), "公噸/公噸初級鎂",
            [], notes, sheet, r,
        ))
    zh, en = split_zh_en(c_text(rows, 73, 0))
    items.append(make_proc_item(
        "mt-r73", "metal", "金屬製品", "（三）鎂生產", "鑄造 SF6",
        zh, en, "SF6", c_text(rows, 73, 1), "公噸/公噸鎂（依原表）",
        [], [c_text(rows, 74, 0)], sheet, 73,
    ))

    # (四) 鉛生產 R78-R80 (橫向表轉直向 4 筆)
    notes = [c_text(rows, 81, 0)]
    for c in range(4):
        zh = c_text(rows, 78, c)
        en = c_text(rows, 79, c).strip("（）()")
        val = c_text(rows, 80, c)
        items.append(make_proc_item(
            f"mt-r80-c{c}", "metal", "金屬製品", "（四）鉛生產", "鉛生產 CO2 排放係數",
            f"鉛生產：{zh}", en, "CO2", val, "公噸/公噸產品",
            [], notes, sheet, 80,
        ))

    # (五) 鋅生產 R85-R87
    notes = [c_text(rows, 88, 0), c_text(rows, 89, 0)]
    for r in range(85, 88):
        zh, en = split_zh_en(c_text(rows, r, 0))
        items.append(make_proc_item(
            f"mt-r{r}", "metal", "金屬製品", "（五）鋅生產", "鋅生產 CO2 排放係數",
            zh, en, "CO2", c_text(rows, r, 1), "公噸/公噸鋅",
            [], notes, sheet, r,
        ))

    # (六) 稀土生產 R93, R97-R98
    zh, en = split_zh_en(c_text(rows, 93, 0))
    items.append(make_proc_item(
        "mt-r93", "metal", "金屬製品", "（六）稀土生產", "稀土金屬 CO2",
        zh, en, "CO2", c_text(rows, 93, 1), "公噸/公噸稀土金屬",
        [], [c_text(rows, 94, 0)], sheet, 93,
    ))
    notes = [c_text(rows, 99, 0)]
    for r in (97, 98):
        zh, en = split_zh_en(c_text(rows, r, 0))
        items.append(make_proc_item(
            f"mt-r{r}", "metal", "金屬製品", "（六）稀土生產", "稀土金屬 PFCs",
            zh, en, "CF4 / C2F6 / C3F8",
            f"CF4 {c_text(rows, r, 1)} / C2F6 {c_text(rows, r, 2)} / C3F8 {c_text(rows, r, 3)}",
            "克/公噸稀土金屬",
            [
                {"label": "CF4（克/公噸）", "value": c_text(rows, r, 1)},
                {"label": "C2F6（克/公噸）", "value": c_text(rows, r, 2)},
                {"label": "C3F8（克/公噸）", "value": c_text(rows, r, 3)},
            ],
            notes, sheet, r,
        ))

    return items


def parse_process_non_energy(rows: dict[int, list[Cell]]) -> list[dict[str, Any]]:
    sheet = "附表二_非能源產品使用或生產"
    return [
        make_proc_item(
            "ne-r3", "non_energy", "非能源產品", "（一）潤滑劑使用", "預設計算公式",
            "潤滑劑使用（Lubricants）", "Lubricants Use", "CO2",
            c_text(rows, 3, 0), "公噸/兆焦耳",
            [{"label": "碳含量因子", "value": "20 ton C/TJ"}, {"label": "ODU 預設值", "value": "0.2"}],
            [c_text(rows, 4, 0)], sheet, 3,
        ),
        make_proc_item(
            "ne-r7", "non_energy", "非能源產品", "（二）石蠟使用", "預設計算公式",
            "石蠟使用（Paraffin Wax）", "Paraffin Wax Use", "CO2",
            c_text(rows, 7, 0), "公噸/兆焦耳",
            [{"label": "碳含量因子", "value": "20 ton C/TJ"}, {"label": "ODU 預設值", "value": "0.2"}],
            [c_text(rows, 8, 0)], sheet, 7,
        ),
    ]


def extract_matrix(
    rows: dict[int, list[Cell]],
    sheet: str,
    matrix_id: str,
    title: str,
    header_row: int,
    col_start: int,
    col_end: int,
    data_rows: list[int],
    group_rows: set[int],
    note_rows: list[int],
    label_col: int = 2,
    extra_col_header_row: int | None = None,
) -> dict[str, Any]:
    headers = []
    for c in range(col_start, col_end + 1):
        h = norm_inline(c_text(rows, header_row, c))
        if extra_col_header_row is not None:
            sub = norm_inline(c_text(rows, extra_col_header_row, c))
            if sub:
                h = f"{h} ({sub})" if h else sub
        headers.append(h)

    m_rows = []
    cur_group = ""
    for r in data_rows:
        if r in group_rows:
            cur_group = norm_inline(c_text(rows, r, label_col))
            continue
        label = norm_inline(c_text(rows, r, label_col))
        vals = [norm_inline(c_text(rows, r, c)) for c in range(col_start, col_end + 1)]
        if not label and not any(vals):
            continue
        m_rows.append({
            "group": cur_group,
            "label": label,
            "values": vals,
            "source_row": r,
        })

    notes = [norm_inline(c_text(rows, r, label_col)) for r in note_rows if c_text(rows, r, label_col)]
    return {
        "id": matrix_id,
        "title": title,
        "headers": headers,
        "rows": m_rows,
        "notes": notes,
        "ipcc_source": extract_ipcc_from_notes(notes),
        "source_sheet": sheet,
        "source_row_start": min(data_rows) if data_rows else header_row,
        "source_row_end": max(data_rows) if data_rows else header_row,
        "citation_id": "C-MOENV-113",
    }


def parse_process_electronics(rows: dict[int, list[Cell]]) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    sheet = "附表二_電子製品製造"
    matrices = [
        extract_matrix(rows, sheet, "elec-t1", "表1、Tier 2a 氣體之利用率及其轉化生成副產品之排放因子", 35, 3, 21, list(range(36, 46)), set(), [46, 47, 48]),
        extract_matrix(rows, sheet, "elec-t2", "表2、控制設備技術於溫室氣體具削減作用對照表", 52, 3, 17, list(range(53, 59)), set(), [59, 60, 61]),
        extract_matrix(rows, sheet, "elec-t3", "表3、製程氣體控制設備技術之預設 DRE 值", 65, 3, 17, [66], set(), [67, 68]),
        extract_matrix(rows, sheet, "elec-t4", "表4、氣體權重因子 (γ)", 73, 3, 7, list(range(75, 85)), {75, 79}, [85, 86, 87], extra_col_header_row=74),
        extract_matrix(rows, sheet, "elec-t5", "表5、Tier 2b 氣體之利用率及其轉化生成副產品之排放因子", 92, 3, 21, list(range(93, 110)), {93, 100}, [110, 111]),
        extract_matrix(rows, sheet, "elec-t6", "表6、Tier 2c 氣體預設參數（半導體及 MEMS，晶圓尺寸 ≤200 mm）", 147, 3, 19, list(range(148, 165)), {148, 154, 157, 161, 163}, [165, 166]),
        extract_matrix(rows, sheet, "elec-t7", "表7、Tier 2c 氣體預設參數（半導體及 MEMS，晶圓尺寸 300 mm）", 170, 3, 17, list(range(171, 194)), {171, 181, 184, 187, 190, 192}, [194, 195]),
        extract_matrix(rows, sheet, "elec-t8", "表8、Tier 2c 氣體預設參數（顯示器）", 199, 3, 8, list(range(200, 211)), {200, 205, 207, 209}, [211, 212]),
        extract_matrix(rows, sheet, "elec-t9", "表9、Tier 2c 氣體預設參數（太陽光電）", 216, 3, 16, list(range(217, 222)), set(), [222, 223]),
        extract_matrix(rows, sheet, "elec-prod", "（二）以產品為基礎計算（僅適用於試營運中且無相關操作紀錄者）", 226, 3, 14, list(range(227, 231)), set(), [231, 232]),
    ]

    # 同時產生可全文檢索之摘要列（每張矩陣的每一參數列）
    summary_items: list[dict[str, Any]] = []
    for m in matrices:
        for mr in m["rows"]:
            non_na = [
                f"{h}={v}"
                for h, v in zip(m["headers"], mr["values"])
                if v and v.upper() not in ("NA",)
            ]
            preview = "；".join(non_na[:6]) + (f" …（共 {len(non_na)} 項）" if len(non_na) > 6 else "")
            grp_prefix = f"[{mr['group']}] " if mr["group"] else ""
            summary_items.append(make_proc_item(
                f"{m['id']}-r{mr['source_row']}",
                "electronics",
                "電子製品",
                "電子製品製造（參數矩陣）",
                m["title"],
                f"{grp_prefix}{mr['label']}",
                " ".join(h for h, v in zip(m["headers"], mr["values"]) if v and v.upper() != "NA"),
                "含氟氣體 / N2O",
                preview or "皆為 NA / 空白",
                "見各表單位／無因次",
                [{"label": h, "value": v} for h, v in zip(m["headers"], mr["values"]) if v],
                m["notes"],
                sheet,
                mr["source_row"],
            ))
    return summary_items, matrices


def parse_fugitive(rows: dict[int, list[Cell]]) -> list[dict[str, Any]]:
    sheet = "附表三"
    items: list[dict[str, Any]] = []

    def add(
        fid: str, sub: str, label: str, section: str, name: str,
        gas: str, val: str, unit: str, extra: list[dict[str, str]],
        notes: list[str], r: int, r_end: int | None = None,
    ) -> None:
        items.append({
            "id": fid,
            "sub_category": sub,
            "sub_category_label": label,
            "section_title": section,
            "name_zh": norm_inline(name),
            "name_en": "",
            "gas": gas,
            "value_display": norm_inline(val),
            "unit": norm_inline(unit),
            "extra_fields": extra,
            "notes": notes,
            "ipcc_source": extract_ipcc_from_notes(notes),
            "source_sheet": sheet,
            "source_row": r,
            "source_row_end": r_end if r_end and r_end != r else None,
            "citation_id": "C-MOENV-113",
        })

    # 一、生活廢水及廢棄污泥：公式 R2-R4，Bo R8-R9，MCFj R14-R29
    bo_notes = [c_text(rows, 2, 1), c_text(rows, 3, 1), c_text(rows, 10, 1)]
    add("fg-r8", "domestic_wastewater", "生活廢水及廢棄污泥", "表1、最大甲烷產生量 (Bo)",
        "最大甲烷產生量 Bo（BOD 基準）", "CH4", "0.6", "kg CH4/kg BOD",
        [{"label": "原文", "value": c_text(rows, 8, 1)}], bo_notes, 8)
    add("fg-r9", "domestic_wastewater", "生活廢水及廢棄污泥", "表1、最大甲烷產生量 (Bo)",
        "最大甲烷產生量 Bo（COD 基準）", "CH4", "0.25", "kg CH4/kg COD",
        [{"label": "原文", "value": c_text(rows, 9, 1)}], bo_notes, 9)

    mcf_notes = [c_text(rows, 2, 1), c_text(rows, 30, 1)]
    cur_grp = ""
    for r in range(14, 30):
        if r in (14, 18):
            cur_grp = c_text(rows, r, 1)
            continue
        add(f"fg-r{r}", "domestic_wastewater", "生活廢水及廢棄污泥", "表2、甲烷修正係數 (MCFj)",
            c_text(rows, r, 1), "CH4", c_text(rows, r, 2), "無因次（MCFj）",
            [{"label": "系統分類", "value": cur_grp}, {"label": "範圍", "value": c_text(rows, r, 3)}],
            mcf_notes, r)

    # 二、工業廢水：Bo R34，MCFj R37-R45
    ind_notes = [c_text(rows, 33, 1), c_text(rows, 34, 1), c_text(rows, 46, 1)]
    cur_grp = ""
    for r in range(37, 46):
        if r in (37, 39):
            cur_grp = c_text(rows, r, 1)
            continue
        add(f"fg-r{r}", "industrial_wastewater", "工業廢水", "甲烷修正係數 (MCFj)（預設 Bo=0.25 kg CH4/kg COD）",
            c_text(rows, r, 1), "CH4", c_text(rows, r, 2), "無因次（MCFj）",
            [{"label": "系統分類", "value": cur_grp}, {"label": "範圍", "value": c_text(rows, r, 3)}],
            ind_notes, r)

    # 三、冷凍及空調 R52-R59
    ac_notes = [c_text(rows, 60, 1)]
    for r in range(52, 60):
        init_r = c_text(rows, r, 2)
        op_r = c_text(rows, r, 3)
        add(f"fg-r{r}", "refrigeration_ac", "冷凍及空調", "初始與運行排放率",
            c_text(rows, r, 1), "冷媒（HFCs 等）", f"初始 {init_r}% / 運行 {op_r}%", "初始填充量之 % / 年",
            [{"label": "初始排放 (%/年)", "value": init_r}, {"label": "運行排放 (%/年)", "value": op_r}],
            ac_notes, r)

    # 四、（一）固體廢棄物掩埋 表1 OX R72-R73，表2 MCF R80-R84，表3 DOC R90-R100
    ox_notes = [c_text(rows, r, 1) for r in (74, 75, 76)]
    for r in (72, 73):
        add(f"fg-r{r}", "solid_waste_landfill", "固體廢棄物掩埋", "表1、氧化係數 (OX)",
            c_text(rows, r, 1), "CH4", c_text(rows, r, 2), "無因次（OX）",
            [], ox_notes, r)

    swds_notes = [c_text(rows, 85, 1), c_text(rows, 86, 1)]
    for r in range(80, 85):
        add(f"fg-r{r}", "solid_waste_landfill", "固體廢棄物掩埋", "表2、SWDS 甲烷修正係數 (MCF)",
            c_text(rows, r, 1), "CH4", c_text(rows, r, 2), "無因次（MCF）",
            [], swds_notes, r)

    doc_notes = [c_text(rows, 101, 1), c_text(rows, 102, 1)]
    for r in range(90, 101):
        add(f"fg-r{r}", "solid_waste_landfill", "固體廢棄物掩埋", "表3、可分解有機碳含量 (DOC)",
            c_text(rows, r, 1), "CH4",
            f"濕重 DOC {c_text(rows, r, 3)}% / 乾重 DOC {c_text(rows, r, 4)}%", "%",
            [
                {"label": "乾物質佔濕重 (%)", "value": c_text(rows, r, 2)},
                {"label": "DOC 佔濕廢棄物 (%)", "value": c_text(rows, r, 3)},
                {"label": "DOC 佔乾廢棄物 (%)", "value": c_text(rows, r, 4)},
                {"label": "總碳佔乾重 (%)", "value": c_text(rows, r, 5)},
                {"label": "化石碳佔總碳 (%)", "value": c_text(rows, r, 6)},
            ],
            doc_notes, r)

    # 四、（二）固體廢棄物生物處理 CH4 (R110-R113) & N2O (R121-R123)
    bio_ch4_notes = [c_text(rows, 105, 1), c_text(rows, 106, 1), c_text(rows, 114, 1)]
    add("fg-r110", "solid_waste_bio", "固體廢棄物生物處理", "甲烷 (CH4) 排放係數",
        c_text(rows, 110, 1), "CH4", f"乾重 {c_text(rows, 110, 2)} / 濕重 {c_text(rows, 110, 3)}", "克/公斤廢棄物",
        [
            {"label": "乾重範圍", "value": c_text(rows, 111, 2)},
            {"label": "濕重範圍", "value": c_text(rows, 111, 3)},
        ],
        bio_ch4_notes, 110, 111)
    add("fg-r112", "solid_waste_bio", "固體廢棄物生物處理", "甲烷 (CH4) 排放係數",
        c_text(rows, 112, 1), "CH4", f"乾重 {c_text(rows, 112, 2)} / 濕重 {c_text(rows, 112, 3)}", "克/公斤廢棄物",
        [
            {"label": "乾重範圍", "value": c_text(rows, 113, 2)},
            {"label": "濕重範圍", "value": c_text(rows, 113, 3)},
        ],
        bio_ch4_notes, 112, 113)

    bio_n2o_notes = [c_text(rows, 116, 1), c_text(rows, 117, 1), c_text(rows, 124, 1)]
    add("fg-r121", "solid_waste_bio", "固體廢棄物生物處理", "氧化亞氮 (N2O) 排放係數",
        c_text(rows, 121, 1), "N2O", f"乾重 {c_text(rows, 121, 2)} / 濕重 {c_text(rows, 121, 3)}", "克/公斤廢棄物",
        [
            {"label": "乾重範圍", "value": c_text(rows, 122, 2)},
            {"label": "濕重範圍", "value": c_text(rows, 122, 3)},
        ],
        bio_n2o_notes, 121, 122)
    add("fg-r123", "solid_waste_bio", "固體廢棄物生物處理", "氧化亞氮 (N2O) 排放係數",
        c_text(rows, 123, 1), "N2O", f"乾重 {c_text(rows, 123, 2)} / 濕重 {c_text(rows, 123, 3)}", "克/公斤廢棄物",
        [], bio_n2o_notes, 123)

    return items


def parse_gwp_summary(rows: dict[int, list[Cell]]) -> dict[str, Any]:
    species_count = 0
    group_headers = 0
    lt1_count = 0
    ch4_rows = 0
    formulas: set[str] = set()
    for r in range(3, 71):
        c0 = c_text(rows, r, 0)
        c1 = c_text(rows, r, 1)
        c2 = c_text(rows, r, 2)
        if c1 and c2:
            species_count += 1
            formulas.add(c1)
            if c1 == "CH4":
                ch4_rows += 1
            if "<1" in c2:
                lt1_count += 1
        elif c0:
            group_headers += 1
    return {
        "sheet": "附表四",
        "title": c_text(rows, 1, 0),
        "species_count": species_count,
        "distinct_formulas": len(formulas),
        "group_headers": group_headers,
        "ch4_rows": ch4_rows,
        "qualitative_lt1_count": lt1_count,
        "footnotes_count": 4,
        "row_range": "R3–R70（含 2 列分組標題，實際有效資料 66 列）",
        "ipcc_source": c_text(rows, 74, 0),
        "note": "本工具箱不重複維護多版本 GWP 表；請前往獨立 GWP 工具箱查詢 AR4/AR5/AR6 完整對照。",
        "citation_id": "C-MOENV-113",
    }


def build_lhv_114(now_iso: str) -> tuple[dict[str, Any], str | None]:
    """依據已存證之環境部官網公告截圖（2026/02/10）產出 114 年度燃料熱值。"""
    if not LHV_114_IMG_PATH.exists():
        return (
            {
                "status": "missing_official_file",
                "extracted_at": now_iso,
                "citation_id": "C-MOENV-LHV-114",
                "official_url": "https://ghgregistry.moenv.gov.tw/epa_ghg/News/NewsCont.aspx?Type_ID=1&Record_ID=3268",
                "local_file": None,
                "sha256": None,
                "title": "114年度熱值公告（待補件）",
                "published_date": None,
                "source_org": "環境部氣候變遷署",
                "message": "尚未於 refs/ 偵測到環境部《114年度熱值公告》官方原始檔。",
                "items": [],
            },
            None,
        )

    sha = sha256_file(LHV_114_IMG_PATH)
    sheet = f"官網公告截圖（{LHV_114_IMG_NAME}）"
    items = [
        {
            "id": "lhv114-gasoline",
            "fuel_zh": "車用汽油",
            "fuel_en": "Motor Gasoline",
            "label": "車用汽油（kcal/L）",
            "matched_fuels": ["車用汽油"],
            "lhv": 7586,
            "hhv": None,
            "unit": "kcal/L",
            "note": "一、114年度車用汽油低位熱值為7,586kcal/L。",
            "source_sheet": sheet,
            "source_row": 1,
            "citation_id": "C-MOENV-LHV-114",
        },
        {
            "id": "lhv114-diesel",
            "fuel_zh": "柴油",
            "fuel_en": "Gas/Diesel Oil",
            "label": "柴油（kcal/L）",
            "matched_fuels": ["柴油"],
            "lhv": 8636,
            "hhv": None,
            "unit": "kcal/L",
            "note": "二、114年度柴油低位熱值為8,636kcal/L。",
            "source_sheet": sheet,
            "source_row": 2,
            "citation_id": "C-MOENV-LHV-114",
        },
        {
            "id": "lhv114-lpg-l",
            "fuel_zh": "液化石油氣",
            "fuel_en": "Liquefied Petroleum Gases (LPG)",
            "label": "液化石油氣（體積基準 kcal/L）",
            "matched_fuels": ["液化石油氣"],
            "lhv": 5993,
            "hhv": None,
            "unit": "kcal/L",
            "note": "三、114年度液化石油氣低位熱值為5,993 kcal/L或10,972 kcal/kg。",
            "source_sheet": sheet,
            "source_row": 3,
            "citation_id": "C-MOENV-LHV-114",
        },
        {
            "id": "lhv114-lpg-kg",
            "fuel_zh": "液化石油氣",
            "fuel_en": "Liquefied Petroleum Gases (LPG)",
            "label": "液化石油氣（質量基準 kcal/kg）",
            "matched_fuels": ["液化石油氣"],
            "lhv": 10972,
            "hhv": None,
            "unit": "kcal/kg",
            "note": "三、114年度液化石油氣低位熱值為5,993 kcal/L或10,972 kcal/kg。",
            "source_sheet": sheet,
            "source_row": 3,
            "citation_id": "C-MOENV-LHV-114",
        },
        {
            "id": "lhv114-ng1",
            "fuel_zh": "NG1 天然氣",
            "fuel_en": "Natural Gas (NG1)",
            "label": "NG1 天然氣（kcal/m³）",
            "matched_fuels": ["天然氣"],
            "lhv": 8067,
            "hhv": 8963,
            "unit": "kcal/m³",
            "note": "四、114年度NG1天然氣高位熱值為8,963 kcal/m³，依 2006 IPCC Guidenes for National Greenhouse Gas Inventories 建議之低位熱值為高位熱值乘以比例值（氣態燃料90%）計算後的低位熱值為8,067 kcal/m³。（註：原公告拼寫 Guidenes 照錄；8,963×0.9=8,066.7→8,067）",
            "source_sheet": sheet,
            "source_row": 4,
            "citation_id": "C-MOENV-LHV-114",
        },
        {
            "id": "lhv114-ng2",
            "fuel_zh": "NG2 天然氣",
            "fuel_en": "Natural Gas (NG2)",
            "label": "NG2 天然氣（kcal/m³）",
            "matched_fuels": ["天然氣"],
            "lhv": 8728,
            "hhv": 9698,
            "unit": "kcal/m³",
            "note": "五、114年度NG2天然氣高位熱值為9,698 kcal/m³，依 2006 IPCC Guidenes for National Greenhouse Gas Inventories 建議之低位熱值為高位熱值乘以比例值（氣態燃料90%）計算後的低位熱值為8,728 kcal/m³。（註：8,698 誤植無；9,698×0.9=8,728.2→8,728）",
            "source_sheet": sheet,
            "source_row": 5,
            "citation_id": "C-MOENV-LHV-114",
        },
    ]
    # 修正第 5 條註記文字為簡潔準確
    items[5]["note"] = "五、114年度NG2天然氣高位熱值為9,698 kcal/m³，依 2006 IPCC Guidenes for National Greenhouse Gas Inventories 建議之低位熱值為高位熱值乘以比例值（氣態燃料90%）計算後的低位熱值為8,728 kcal/m³。（註：原公告拼寫 Guidenes 照錄；9,698×0.9=8,728.2→8,728）"
    return (
        {
            "status": "verified",
            "source_state": "verified_text_no_attachment",
            "extracted_at": now_iso,
            "citation_id": "C-MOENV-LHV-114",
            "official_url": "https://ghgregistry.moenv.gov.tw/epa_ghg/News/NewsCont.aspx?Type_ID=1&Record_ID=3268",
            "local_file": f"refs/{LHV_114_IMG_NAME}",
            "sha256": sha,
            "title": "114年度車用汽油、柴油、液化石油氣及天然氣之熱值",
            "published_date": "2026/02/10",
            "source_org": "環境部氣候變遷署",
            "preamble": "為利事業辦理溫室氣體排放量盤查登錄作業，本部依國內車用汽油、柴油、液化石油氣及天然氣之銷售業者所提供熱值及銷售量加權平均後熱值如下：",
            "message": "已由環境部官網公告截圖（2026/02/10）逐字轉錄並存證於 refs/。",
            "items": items,
        },
        sha,
    )


def build_electricity_114(now_iso: str) -> tuple[dict[str, Any], str | None]:
    """依據已存證之環境部官網公告截圖（2026/06/17）產出 114 年度電力排碳係數。"""
    if not ELEC_114_IMG_PATH.exists():
        return ({"status": "missing_official_file", "items": []}, None)
    sha = sha256_file(ELEC_114_IMG_PATH)
    sheet = f"官網公告截圖（{ELEC_114_IMG_NAME}）"
    items = [
        {
            "id": "elec114-industry",
            "category": "產業電力排碳係數",
            "value": 0.466,
            "unit": "公斤 CO2e/度",
            "applicable_to": "表燈營業、低壓電力、高壓電力、特高壓電力用戶；限環境部公告「事業應盤查登錄及查驗溫室氣體排放量排放源」或「事業應盤查登錄溫室氣體排放量排放源」之公用售電業外購電力適用（非所有企業或非公用售電業電源一律適用）。",
            "is_primary_for_inventory": True,
            "source_sheet": sheet,
            "source_row": 1,
            "citation_id": "C-MOENV-ELEC-114",
        },
        {
            "id": "elec114-overall",
            "category": "整體平均電力排碳係數",
            "value": 0.467,
            "unit": "公斤 CO2e/度",
            "applicable_to": "用於檢視公用售電業整體銷售電量之平均電力排碳情形，作為電業管制機關進行管理之依據。",
            "is_primary_for_inventory": False,
            "source_sheet": sheet,
            "source_row": 1,
            "citation_id": "C-MOENV-ELEC-114",
        },
        {
            "id": "elec114-residential",
            "category": "民生住宅電力排碳係數",
            "value": 0.471,
            "unit": "公斤 CO2e/度",
            "applicable_to": "住宅（電價種類為表燈非營業、包燈用戶）。",
            "is_primary_for_inventory": False,
            "source_sheet": sheet,
            "source_row": 1,
            "citation_id": "C-MOENV-ELEC-114",
        },
    ]
    return (
        {
            "status": "verified",
            "source_state": "verified_attachment" if ELEC_114_PDF_PATH.exists() else "verified_text_attachment_pending",
            "extracted_at": now_iso,
            "citation_id": "C-MOENV-ELEC-114",
            "title": "盤查登錄系統114年度電力排碳係數自即日（115年6月17日）起依經濟部能源署公布調整",
            "published_date": "2026/06/17",
            "moea_published_date": "2026/06/02（民國115年6月2日）",
            "source_org": "環境部（依經濟部能源署公布）",
            "official_url": "https://www.moea.gov.tw/MNS/populace/news/News.aspx?kind=1&menu_id=40&news_id=122891",
            "local_file": f"refs/{ELEC_114_PDF_NAME}" if ELEC_114_PDF_PATH.exists() else f"refs/{ELEC_114_IMG_NAME}",
            "sha256": sha256_file(ELEC_114_PDF_PATH) if ELEC_114_PDF_PATH.exists() else sha,
            "formula_note": "（發電業及自用發電設備設置者躉售公用售電業電量之電力排碳量 − 線損承擔之電力排碳量）÷ 公用售電業總銷售電量 = 0.467 公斤 CO2e/度（見附件 PDF 第 1 頁）。",
            "transition_note": "盤查登錄系統自115年6月17日起配合調整；若事業已於115年6月2日前完成排放量清冊及盤查報告書上傳，並已完成查驗作業者，其既有查驗結果仍屬有效，毋須因本次系統調整重新辦理查驗作業。",
            "attachment_note": f"已存證官方 PDF 附件：{ELEC_114_PDF_NAME}（第 1 頁，SHA-256: {sha256_file(ELEC_114_PDF_PATH)[:12]}…）。" if ELEC_114_PDF_PATH.exists() else "原公告另附 PDF 附件待補。",
            "items": items,
        },
        sha,
    )


def norm_604_unit(raw: str) -> str:
    m = raw.strip().lower()
    if m == "kcal/kg":
        return "kcal/kg"
    if m == "kcal/l":
        return "kcal/L"
    if m == "kcal/m3":
        return "kcal/m³"
    return raw.strip()


# 6.0.4 燃料別 -> 113 年係數燃料名稱明確對照（區分固定源 / 移動源，避免 NGLs 與 LNG 混淆）
MAP_604_TO_113: dict[tuple[str, str], list[str]] = {
    ("固定源", "自產煤"): ["其他煙煤"],
    ("固定源", "原料煤"): ["其他煙煤"],
    ("固定源", "燃料煤"): ["其他煙煤"],
    ("固定源", "煙煤"): ["其他煙煤"],
    ("固定源", "無煙煤"): ["無煙煤"],
    ("固定源", "焦煤"): ["煉焦煤"],
    ("固定源", "亞煙煤(發電)"): ["亞煙煤"],
    ("固定源", "亞煙煤(其他)"): ["亞煙煤"],
    ("固定源", "褐煤"): ["褐煤"],
    ("固定源", "油頁岩"): ["油頁岩/焦油砂"],
    ("固定源", "泥煤"): ["泥煤"],
    ("固定源", "煤球"): ["煤球"],
    ("固定源", "焦炭"): ["焦炭"],
    ("固定源", "石油焦"): ["石油焦"],
    ("固定源", "航空汽油"): ["航空汽油"],  # F08: Jet Gasoline 屬 6.0.4 合併列，改於 note 提示，不自動混配
    ("固定源", "航空燃油"): ["航空燃油-煤油型"],
    ("固定源", "原油"): ["原油"],
    ("固定源", "奧里油"): ["奧里油"],
    ("固定源", "天然氣凝結油"): ["液化天然氣"],  # 113 固定源 R11 為 NGLs
    ("固定源", "煤油"): ["其他煤油"],
    ("固定源", "頁岩油"): ["頁岩油"],
    ("固定源", "柴油"): ["柴油"],
    ("固定源", "車用汽油"): ["車用汽油"],
    ("固定源", "蒸餘油(燃料油)"): ["燃料油"],
    ("固定源", "液化石油氣"): ["液化石油氣"],
    ("固定源", "石油腦"): ["石油腦"],
    ("固定源", "柏油"): ["瀝青"],
    ("固定源", "潤滑油"): ["潤滑油"],
    ("固定源", "其他油品"): ["其他石油產品"],
    ("固定源", "乙烷"): ["乙烷"],
    ("固定源", "天然氣"): ["天然氣"],
    ("固定源", "煉油氣"): ["煉油氣"],
    ("固定源", "焦爐氣"): ["焦爐氣"],
    ("固定源", "高爐氣"): ["高爐氣"],
    ("固定源", "一般廢棄物"): ["都市廢棄物 - 非生質部分"],
    ("移動源", "航空汽油"): ["航空汽油"],
    ("移動源", "航空燃油"): ["航空燃油"],
    ("移動源", "車用汽油"): ["車用汽油"],
    ("移動源", "柴油"): ["柴油"],
    ("移動源", "煤油"): ["煤油"],
    ("移動源", "潤滑油"): ["潤滑油"],
    ("移動源", "液化石油氣"): ["液化石油氣"],
    ("移動源", "液化天然氣"): ["液化天然氣"],  # 113 移動源 R15 為 LNG
}


def build_lhv_604(now_iso: str) -> tuple[dict[str, Any], str | None]:
    """萃取 6.0.4 版（108 年 6 月）管理表之舊版我國熱值（非最新，須明確註記）。"""
    if not ODS_604_PATH.exists():
        return ({"status": "not_present", "items": [], "notes": []}, None)

    sha = sha256_file(ODS_604_PATH)
    sheets = load_ods(ODS_604_PATH)
    sheet = "1_固定源與移動源(燃料)CO2排放係數"
    rows = sheets[sheet]
    footnotes = [c_text(rows, r, 0) for r in (63, 64, 65) if c_text(rows, r, 0)]

    items: list[dict[str, Any]] = []
    cur_form = ""
    cur_cat = ""
    for r in range(7, 62):
        f_txt = c_text(rows, r, 1)
        if f_txt:
            cur_form = f_txt
        cat_txt = c_text(rows, r, 2)
        if cat_txt:
            cur_cat = cat_txt
        fuel_zh = norm_inline(c_text(rows, r, 3))
        ipcc_en = norm_inline(c_text(rows, r, 4))
        hv = c_num(rows, r, 14)
        unit_raw = c_text(rows, r, 15)
        src_note = c_text(rows, r, 16)
        updated_yr = c_text(rows, r, 21)
        if not fuel_zh or hv is None:
            continue
        unit_anomaly_note = (
            "原表單位警示：6.0.4 R25 標示 kcal/M3（NGLs 通常為液態），請謹慎核對體積/質量基準。"
            if (cur_form, fuel_zh) == ("固定源", "天然氣凝結油")
            else "原表單位警示：6.0.4 R36 標示 kcal/L（乙烷常溫為氣態），請謹慎核對狀態與基準。"
            if (cur_form, fuel_zh) == ("固定源", "乙烷")
            else "原表註記：6.0.4 R21 同時並列 Aviation Gasoline / (Jet Gasoline)，本工具不自動配對至 Jet Gasoline。"
            if (cur_form, fuel_zh) == ("固定源", "航空汽油")
            else None
        )
        items.append({
            "id": f"lhv604-r{r}",
            "emission_form": cur_form,
            "category": cur_cat,
            "fuel_zh": fuel_zh,
            "ipcc_name": ipcc_en,
            "matched_fuels_113": MAP_604_TO_113.get((cur_form, fuel_zh), []),
            "value": hv,
            "unit": norm_604_unit(unit_raw),
            "unit_raw": unit_raw,
            "unit_anomaly_note": unit_anomaly_note,
            "source_note_ref": src_note,
            "updated_year": updated_yr,
            "is_legacy": True,
            "value_type": "historical_value",
            "source_sheet": sheet,
            "source_row": r,
            "citation_id": "C-EPA-604",
        })

    return (
        {
            "status": "verified_legacy",
            "extracted_at": now_iso,
            "citation_id": "C-EPA-604",
            "version": "6.0.4 版（108 年 6 月）",
            "local_file": f"refs/{ODS_604_NAME}",
            "sha256": sha,
            "warning": "非最新熱值！以下數值係自《溫室氣體排放係數管理表 6.0.4 版（108 年 6 月）》萃取，僅供歷史對照或尚未公告最新熱值之燃料參考。若 114 年度已有公告（如車用汽油、柴油、液化石油氣、天然氣），請優先採用 114 年度公告熱值或實際量測／商品標示熱值。",
            "notes": footnotes,
            "items": items,
        },
        sha,
    )


def main() -> int:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    AUDIT_DIR.mkdir(parents=True, exist_ok=True)

    if not ODS_113_PATH.exists():
        print(f"ERROR: 找不到主要係數檔 {ODS_113_PATH}", file=sys.stderr)
        return 1

    now_iso = datetime.now(timezone.utc).astimezone().isoformat(timespec="seconds")
    sha_113 = sha256_file(ODS_113_PATH)
    has_codes = ODS_CODES_PATH.exists()
    lhv_payload, sha_lhv = build_lhv_114(now_iso)
    elec_payload, sha_elec = build_electricity_114(now_iso)
    lhv_604_payload, sha_604 = build_lhv_604(now_iso)

    print(f"載入 {ODS_113_NAME} (SHA-256: {sha_113[:16]}...)")
    sheets = load_ods(ODS_113_PATH)

    notice = parse_notice(sheets["說明"])
    stationary = parse_stationary(sheets["附表一_固定燃燒排放源排放係數"])
    mobile = parse_mobile(sheets["附表一_移動燃燒排放源排放係數"])

    proc_nm = parse_process_non_metal(sheets["附表二_非金屬礦物製品製造"])
    proc_ch = parse_process_chemical(sheets["附表二_化學製品製造"])
    proc_mt = parse_process_metal(sheets["附表二_金屬製品製造"])
    proc_ne = parse_process_non_energy(sheets["附表二_非能源產品使用或生產"])
    proc_el, elec_matrices = parse_process_electronics(sheets["附表二_電子製品製造"])
    process_items = proc_nm + proc_ch + proc_mt + proc_ne + proc_el

    fugitive_items = parse_fugitive(sheets["附表三"])
    gwp_summary = parse_gwp_summary(sheets["附表四"])

    # 依 114 熱值公告更新固定/移動燃燒的配對狀態標記
    if lhv_payload["status"] == "verified":
        matched_set = {f for it in lhv_payload["items"] for f in it.get("matched_fuels", [])}
        for row in stationary["items"]:
            if row["name_zh"] in matched_set:
                row["lhv_114_status"] = "matched"
        for row in mobile["co2_items"]:
            if row["name_zh"] in matched_set:
                row["lhv_114_status"] = "matched"
        for row in mobile["ch4_n2o_items"]:
            if any(row["name_zh"] == mf or row["name_zh"].startswith(mf + "-") for mf in matched_set):
                row["lhv_114_status"] = "matched"

    factors_payload = {
        "meta": {
            "extracted_at": now_iso,
            "source_file": ODS_113_NAME,
            "source_sha256": sha_113,
            "kcal_to_tj": KCAL_TO_TJ,
            "citation_id": "C-MOENV-113",
            "sheet_names": list(sheets.keys()),
        },
        "notice": notice,
        "stationary": stationary,
        "mobile": mobile,
        "process": {
            "items": process_items,
            "electronics_matrices": elec_matrices,
            "counts": {
                "non_metal": len(proc_nm),
                "chemical": len(proc_ch),
                "metal": len(proc_mt),
                "non_energy": len(proc_ne),
                "electronics": len(proc_el),
                "electronics_matrices": len(elec_matrices),
            },
        },
        "fugitive": {
            "items": fugitive_items,
        },
        "gwp_summary": gwp_summary,
    }

    citations = [
        {
            "citation_id": "C-MOENV-113",
            "title": "環境部《113年2月5日公告溫室氣體排放係數》（環部授氣字第1139101231號）",
            "publisher": "中華民國環境部",
            "version_date": "2024-02-05（民國113年2月5日）",
            "locator": "環部授氣字第1139101231號；共 10 個工作表（說明、附表一至附表四）",
            "official_url": "https://ghgregistry.moenv.gov.tw/epa_ghg/Downloads/FileDownloads.aspx?Type_ID=6",
            "local_file": f"refs/{ODS_113_NAME}",
            "sha256": sha_113,
            "verification_status": "verified_local_file",
            "standard_citation_zh": "環境部（2024）。溫室氣體排放係數（環部授氣字第1139101231號，中華民國113年2月5日公告）。事業溫室氣體排放量資訊平台。",
        },
        {
            "citation_id": "C-MOENV-LHV-114",
            "title": "環境部《114年度車用汽油、柴油、液化石油氣及天然氣之熱值》",
            "publisher": "中華民國環境部氣候變遷署",
            "version_date": "2026-02-10（民國115年2月10日）",
            "locator": "事業溫室氣體排放量資訊平台 Record_ID=3268（公告本文一～五，無附件）",
            "official_url": "https://ghgregistry.moenv.gov.tw/epa_ghg/News/NewsCont.aspx?Type_ID=1&Record_ID=3268",
            "local_file": f"refs/{LHV_114_IMG_NAME}" if sha_lhv else None,
            "sha256": sha_lhv,
            "verification_status": "verified_text_no_attachment" if sha_lhv else "pending_official_file",
            "standard_citation_zh": "環境部氣候變遷署（2026）。114年度車用汽油、柴油、液化石油氣及天然氣之熱值（2026年2月10日發布）。事業溫室氣體排放量資訊平台（Record_ID=3268）。",
        },
        {
            "citation_id": "C-MOEA-ELEC-114",
            "title": "經濟部能源署《114年度電力排碳係數》官方附件 PDF（0.467 整體 / 0.466 產業 / 0.471 住宅）",
            "publisher": "中華民國經濟部能源署",
            "version_date": "2026-06-02（民國115年6月2日）",
            "locator": "經濟部即時新聞 news_id=122891；附件_114年度電力排碳係數.pdf（第 1 頁）",
            "official_url": "https://www.moea.gov.tw/MNS/populace/news/News.aspx?kind=1&menu_id=40&news_id=122891",
            "local_file": f"refs/{ELEC_114_PDF_NAME}" if ELEC_114_PDF_PATH.exists() else (f"refs/{ELEC_114_IMG_NAME}" if sha_elec else None),
            "sha256": sha256_file(ELEC_114_PDF_PATH) if ELEC_114_PDF_PATH.exists() else sha_elec,
            "verification_status": "verified_local_file" if ELEC_114_PDF_PATH.exists() else "pending_official_file",
            "standard_citation_zh": "經濟部能源署（2026）。114年度電力排碳係數（民國115年6月2日公布，附件 PDF）。經濟部即時新聞（news_id=122891）。",
        },
        {
            "citation_id": "C-MOENV-ELEC-114",
            "title": "環境部《盤查登錄系統114年度電力排碳係數自即日（115年6月17日）起依經濟部能源署公布調整》",
            "publisher": "中華民國環境部",
            "version_date": "2026-06-17（民國115年6月17日）",
            "locator": "環境部公告本文截圖（盤查系統調整與115/6/2前已完成查驗過渡條款）",
            "official_url": "https://ghgregistry.moenv.gov.tw/epa_ghg/News/NewsList.aspx?Type_ID=1",
            "local_file": f"refs/{ELEC_114_IMG_NAME}" if sha_elec else None,
            "sha256": sha_elec,
            "verification_status": "verified_official_screenshot" if sha_elec else "pending_official_file",
            "standard_citation_zh": "環境部（2026）。盤查登錄系統114年度電力排碳係數自即日（115年6月17日）起依經濟部能源署公布調整。事業溫室氣體排放量資訊平台。",
        },
        {
            "citation_id": "C-MOENV-TEMPLATE",
            "title": "環境部《溫室氣體排放量清冊表單(範例)》",
            "publisher": "中華民國環境部",
            "version_date": "範例版（詳見本地檔）",
            "locator": "表單填寫說明與公式（活動數據小數4位、單位排放係數小數10位、排放量公噸小數4位）",
            "official_url": "https://ghgregistry.moenv.gov.tw/epa_ghg/Downloads/FileDownloads.aspx?Type_ID=2",
            "local_file": f"refs/{ODS_TEMPLATE_NAME}" if ODS_TEMPLATE_PATH.exists() else None,
            "sha256": sha256_file(ODS_TEMPLATE_PATH) if ODS_TEMPLATE_PATH.exists() else None,
            "verification_status": "verified_local_file" if ODS_TEMPLATE_PATH.exists() else "not_present_optional",
            "standard_citation_zh": "環境部。溫室氣體排放量清冊表單(範例)。事業溫室氣體排放量資訊平台。",
        },
        {
            "citation_id": "C-EPA-604",
            "title": "行政院環保署《溫室氣體排放係數管理表 6.0.4 版（108 年 6 月）》（舊版參考，非最新）",
            "publisher": "行政院環境保護署（現環境部）",
            "version_date": "2019-06（民國108年6月）",
            "locator": "1_固定源與移動源(燃料)CO2排放係數（R7–R61；註1–註3）",
            "official_url": "https://ghgregistry.moenv.gov.tw/epa_ghg/Downloads/FileDownloads.aspx?Type_ID=6",
            "local_file": f"refs/{ODS_604_NAME}" if sha_604 else None,
            "sha256": sha_604,
            "verification_status": "verified_legacy_reference" if sha_604 else "not_present_optional",
            "standard_citation_zh": "行政院環境保護署（2019）。溫室氣體排放係數管理表（6.0.4版，民國108年6月）。註：此為舊版管理表，僅供歷史對照或無最新公告熱值之參考。",
        },
        {
            "citation_id": "C-MOENV-CODES-V2",
            "title": "環境部《溫室氣體盤查作業相關代碼檔V2》（選配交叉對照）",
            "publisher": "中華民國環境部",
            "version_date": "V2（詳見本地檔）",
            "locator": "附表四～附表十",
            "official_url": "https://ghgregistry.moenv.gov.tw/epa_ghg/Downloads/FileDownloads.aspx?Type_ID=6",
            "local_file": f"refs/{ODS_CODES_NAME}" if has_codes else None,
            "sha256": sha256_file(ODS_CODES_PATH) if has_codes else None,
            "verification_status": "verified_local_file_optional" if has_codes else "not_present_optional",
            "standard_citation_zh": "環境部。溫室氣體盤查作業相關代碼檔V2。事業溫室氣體排放量資訊平台。",
        },
    ]

    (DATA_DIR / "factors_113.json").write_text(json.dumps(factors_payload, ensure_ascii=False, indent=2), encoding="utf-8")
    (DATA_DIR / "citations.json").write_text(json.dumps(citations, ensure_ascii=False, indent=2), encoding="utf-8")
    (DATA_DIR / "lhv_114.json").write_text(json.dumps(lhv_payload, ensure_ascii=False, indent=2), encoding="utf-8")
    (DATA_DIR / "electricity_114.json").write_text(json.dumps(elec_payload, ensure_ascii=False, indent=2), encoding="utf-8")
    (DATA_DIR / "lhv_604_legacy.json").write_text(json.dumps(lhv_604_payload, ensure_ascii=False, indent=2), encoding="utf-8")

    # 撰寫萃取稽核報告
    report_lines = [
        "# 113 年溫室氣體排放係數與 114 年熱值 — 萃取稽核報告",
        "",
        f"- 執行時間：`{now_iso}`",
        f"- 主要係數檔：`refs/{ODS_113_NAME}`（SHA-256: `{sha_113}`）",
        f"- 選配代碼檔：`refs/{ODS_CODES_NAME}`（{'已就位' if has_codes else '未放入'}）",
        f"- 6.0.4 舊版管理表：{'`refs/' + ODS_604_NAME + '`（SHA-256: `' + sha_604 + '`，共 ' + str(len(lhv_604_payload['items'])) + ' 筆舊版熱值，非最新）' if sha_604 else '未放入'}",
        f"- 114 年熱值官方檔：{'`refs/' + LHV_114_IMG_NAME + '`（SHA-256: `' + sha_lhv + '`，官網截圖存證）' if sha_lhv else '**缺檔**'}",
        f"- 114 年電力排碳係數官方檔：{'`refs/' + ELEC_114_IMG_NAME + '`（SHA-256: `' + sha_elec + '`，官網截圖存證；原公告 PDF 附件可選配補入）' if sha_elec else '未放入'}",
        "",
        "## 各工作表萃取筆數",
        "",
        "| 工作表名稱 | 萃取筆數／結構 | 備註 |",
        "| --- | --- | --- |",
        f"| `說明` | 法源 + 公告事項 + {len(notice['schedules'])} 筆附表對照 | R1–R19 |",
        f"| `附表一_固定燃燒排放源排放係數` | {len(stationary['items'])} 筆燃料 | R9–R61，已展開父群組合併儲存格（汽油、其他油品、焦炭、衍生氣體、固體/液體/氣體生質燃料） |",
        f"| `附表一_移動燃燒排放源排放係數` | CO2 {len(mobile['co2_items'])} 筆 + CH4/N2O {len(mobile['ch4_n2o_items'])} 筆 | R9–R15（Table 3.2.1）、R24–R31（Table 3.2.2） |",
        f"| `附表二_非金屬礦物製品製造` | {len(proc_nm)} 筆 | 碳酸鹽、水泥熟料、石灰、玻璃 |",
        f"| `附表二_化學製品製造` | {len(proc_ch)} 筆 | 氨氣、硝酸、己二酸、己內醯胺/乙二醛、電石、二氧化鈦、碳酸鈉、石化與碳黑、HCFC-22；已展開環氧乙烷合併儲存格 |",
        f"| `附表二_金屬製品製造` | {len(proc_mt)} 筆 | 鐵鋼焦炭、鐵合金、鎂、鉛（橫向轉 4 筆）、鋅、稀土 |",
        f"| `附表二_非能源產品使用或生產` | {len(proc_ne)} 筆 | 潤滑劑與石蠟預設公式 |",
        f"| `附表二_電子製品製造` | {len(elec_matrices)} 張完整矩陣 / {len(proc_el)} 筆可檢索摘要列 | 表 1–表 9（Tier 2a/2b/2c、控制技術、DRE、γ）及產品基準表 |",
        f"| `附表三` | {len(fugitive_items)} 筆 | 生活廢水 Bo/MCFj、工業廢水、冷凍空調、固體廢棄物掩埋與生物處理（乾/濕重範圍列已併入並標註 `source_row_end`） |",
        f"| `附表四` | 僅統計摘要（{gwp_summary['species_count']} 種氣體） | 依規格不重複維護 GWP 表，由介面導向獨立 GWP 工具箱 |",
        "",
        "## 合併儲存格與原表細節備註",
        "",
        "1. **單位換算係數確認**：`附表一` R6 表頭原文寫作 `排放係數×4186.8×10-9×10-3`（數值為 `4.1868×10^-9`），與 `註2：1 千卡（kcal）= 4.1868×10-9 兆焦耳（TJ）` 一致。本系統以 `4.1868e-9` 計算，並完整保留原表儲存格之 `office:value` 與顯示字串供比對。",
        "2. **原表字樣原樣保留**：`附表二_化學製品製造` R63（碳化鈣 CH4 單位標為公噸/公噸石油焦）、R151（碳黑表註 1 誤植「丙烯腈」）、`附表二_金屬製品製造` R33–R34（轉爐氣單位標為高爐氣）、R73（鎂鑄造 SF6 單位標為公噸/公噸鎂）均依「零捏造／忠於原文」原則保留原表文字。",
        "3. **電子製品矩陣**：原表含多層跨欄表頭與分段標記（EWC/RPC/IPC/ITC/TFD），已同時儲存為 `electronics_matrices`（供詳情完整閱讀）與 `process.items` 摘要列（供全文檢索）。",
        "",
        "## 114 年熱值與電力排碳係數匯入狀態",
        "",
        f"- **114 年度熱值**（`[C-MOENV-LHV-114]`）：已由環境部官網公告截圖（2026/02/10）逐字轉錄 **6 筆**（車用汽油 `7,586 kcal/L`、柴油 `8,636 kcal/L`、液化石油氣 `5,993 kcal/L` / `10,972 kcal/kg`、NG1 天然氣 `HHV 8,963 / LHV 8,067 kcal/m³`、NG2 天然氣 `HHV 9,698 / LHV 8,728 kcal/m³`）。",
        f"- **114 年度電力排碳係數**（`[C-MOENV-ELEC-114]`）：已由環境部官網公告截圖（2026/06/17）逐字轉錄 **3 筆**（產業 `0.466`、整體平均 `0.467`、民生住宅 `0.471` 公斤 CO₂e/度）。",
        "",
    ]
    (AUDIT_DIR / "extraction_report.md").write_text("\n".join(report_lines), encoding="utf-8")

    print("萃取完成：")
    print(f"  - stationary: {len(stationary['items'])}")
    print(f"  - mobile CO2: {len(mobile['co2_items'])}, CH4/N2O: {len(mobile['ch4_n2o_items'])}")
    print(f"  - process items: {len(process_items)} (matrices: {len(elec_matrices)})")
    print(f"  - fugitive items: {len(fugitive_items)}")
    print(f"  - lhv_114 status: {lhv_payload['status']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
