import type {
  CategoryTab,
  Citation,
  Electricity114Data,
  Factors113Data,
  FugitiveItem,
  Lhv114Data,
  Lhv114Item,
  Lhv604Data,
  Lhv604Item,
  MainTab,
  MobileCo2Item,
  MobileNonCo2Item,
  ProcessItem,
  StationaryItem,
} from "./types.js";

const state: {
  factors: Factors113Data | null;
  citations: Citation[];
  lhv: Lhv114Data | null;
  elec: Electricity114Data | null;
  lhv604: Lhv604Data | null;
  mainTab: MainTab;
  catTab: CategoryTab;
  query: string;
  procSub: string;
  fugSub: string;
  showMatrices: boolean;
  calcSource: "stationary" | "mobile_co2" | "mobile_nonco2";
  calcItemId: string;
  calcLhvMode: string; // "auto" | "__unselected__" | "manual" | Lhv114Item.id | Lhv604Item.id
  calcCustomLhv: string;
  calcCustomSource: string;
  calcCustomYear: string;
  calcUnit: string;
  calcActivity: string;
  calcGwpMode: "ar5_moenv_28" | "ar5_moenv_30" | "none";
  calcRoundMode: "template" | "full_end";
} = {
  factors: null,
  citations: [],
  lhv: null,
  elec: null,
  lhv604: null,
  mainTab: "lookup",
  catTab: "stationary",
  query: "",
  procSub: "all",
  fugSub: "all",
  showMatrices: false,
  calcSource: "stationary",
  calcItemId: "",
  calcLhvMode: "auto",
  calcCustomLhv: "",
  calcCustomSource: "",
  calcCustomYear: "",
  calcUnit: "kcal/L",
  calcActivity: "",
  calcGwpMode: "ar5_moenv_28",
  calcRoundMode: "template",
};

const PROC_SUBS = [
  { id: "all", label: "全部製程" },
  { id: "non_metal", label: "非金屬礦物" },
  { id: "chemical", label: "化學製品" },
  { id: "metal", label: "金屬製品" },
  { id: "non_energy", label: "非能源產品" },
  { id: "electronics", label: "電子製品" },
];

const FUG_SUBS = [
  { id: "all", label: "全部逸散" },
  { id: "domestic_wastewater", label: "生活廢水及廢棄污泥" },
  { id: "industrial_wastewater", label: "工業廢水" },
  { id: "refrigeration_ac", label: "冷凍及空調" },
  { id: "solid_waste_landfill", label: "固體廢棄物掩埋" },
  { id: "solid_waste_bio", label: "固體廢棄物生物處理" },
];

const LHV_UNIT_META: Record<string, { toTJ: string; outDenom: string; label: string; kind: "kcal" | "mj" | "tj" }> = {
  "kcal/L": { toTJ: "0.0000000041868", outDenom: "L", label: "kcal/L（每公升）", kind: "kcal" },
  "kcal/m³": { toTJ: "0.0000000041868", outDenom: "m³", label: "kcal/m³（每立方公尺）", kind: "kcal" },
  "kcal/kg": { toTJ: "0.0000000041868", outDenom: "kg", label: "kcal/kg（每公斤）", kind: "kcal" },
  "MJ/L": { toTJ: "0.000001", outDenom: "L", label: "MJ/L（每公升）", kind: "mj" },
  "MJ/m³": { toTJ: "0.000001", outDenom: "m³", label: "MJ/m³（每立方公尺）", kind: "mj" },
  "MJ/kg": { toTJ: "0.000001", outDenom: "kg", label: "MJ/kg（每公斤）", kind: "mj" },
  "TJ/公噸": { toTJ: "1", outDenom: "公噸", label: "TJ/公噸", kind: "tj" },
};

/** 精確十進位表示（使用 BigInt，避免 IEEE-754 浮點誤差） */
interface Dec {
  n: bigint; // numerator = value * 10^s
  s: number; // scale >= 0
}

function toDec(input: number | string): Dec | null {
  const raw = String(input).trim().replace(/,/g, "");
  if (!raw || raw === "NaN" || raw === "Infinity" || raw === "-Infinity") return null;
  const m = raw.match(/^([+-]?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/);
  if (!m) return null;
  const neg = m[1] === "-";
  const intPart = m[2];
  const fracPart = m[3] ?? "";
  const exp = m[4] ? Number(m[4]) : 0;
  if (!Number.isFinite(exp) || Math.abs(exp) > 100) return null;
  let digits = (intPart + fracPart).replace(/^0+/, "") || "0";
  let scale = fracPart.length - exp;
  if (scale < 0) {
    digits += "0".repeat(-scale);
    scale = 0;
  }
  const n = BigInt(digits) * (neg && digits !== "0" ? -1n : 1n);
  return { n, s: scale };
}

function decMul(a: Dec, b: Dec): Dec {
  return { n: a.n * b.n, s: a.s + b.s };
}

function decAdd(a: Dec, b: Dec): Dec {
  if (a.s === b.s) return { n: a.n + b.n, s: a.s };
  if (a.s > b.s) return { n: a.n + b.n * 10n ** BigInt(a.s - b.s), s: a.s };
  return { n: a.n * 10n ** BigInt(b.s - a.s) + b.n, s: b.s };
}

function decSub(a: Dec, b: Dec): Dec {
  return decAdd(a, { n: -b.n, s: b.s });
}

function decDivPow10(a: Dec, p: number): Dec {
  return { n: a.n, s: a.s + p };
}

/** 標準四捨五入（ROUND_HALF_UP，對齊試算表 ROUND 函式） */
function decRound(a: Dec, places: number): Dec {
  if (places >= a.s) {
    return { n: a.n * 10n ** BigInt(places - a.s), s: places };
  }
  const drop = a.s - places;
  const div = 10n ** BigInt(drop);
  const neg = a.n < 0n;
  const absN = neg ? -a.n : a.n;
  const q = absN / div;
  const r = absN % div;
  const rounded = r * 2n >= div ? q + 1n : q;
  return { n: neg && rounded !== 0n ? -rounded : rounded, s: places };
}

function decFmt(a: Dec, places: number): string {
  const r = decRound(a, places);
  const neg = r.n < 0n;
  const absStr = (neg ? -r.n : r.n).toString().padStart(places + 1, "0");
  if (places === 0) return (neg ? "-" : "") + absStr;
  const intP = absStr.slice(0, absStr.length - places);
  const fracP = absStr.slice(absStr.length - places);
  return `${neg ? "-" : ""}${intP}.${fracP}`;
}

function $(id: string): HTMLElement {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing element #${id}`);
  return el;
}

function esc(s: unknown): string {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * 安全將化學式與單位轉為統一高度的 HTML <sub>/<sup>（先經 esc 避免 XSS）。
 * 不會誤傷年份、列號（R12）、代號（HFC-134a、HCFC-22、NG1/NG2、C-MOENV-113）或科學記號。
 */
const CHEM_REPLACEMENTS: Array<[RegExp, string]> = [
  [/\bCa\(Fe,Mg,Mn\)\(CO3\)2\b/g, "Ca(Fe,Mg,Mn)(CO<sub>3</sub>)<sub>2</sub>"],
  [/\bCaMg\(CO3\)2\b/g, "CaMg(CO<sub>3</sub>)<sub>2</sub>"],
  [/\bCaCO3\b/g, "CaCO<sub>3</sub>"],
  [/\bMgCO3\b/g, "MgCO<sub>3</sub>"],
  [/\bFeCO3\b/g, "FeCO<sub>3</sub>"],
  [/\bMnCO3\b/g, "MnCO<sub>3</sub>"],
  [/\bNa2CO3\b/g, "Na<sub>2</sub>CO<sub>3</sub>"],
  [/\bSO2F2\b/g, "SO<sub>2</sub>F<sub>2</sub>"],
  [/\bSF5CF3\b/g, "SF<sub>5</sub>CF<sub>3</sub>"],
  [/\bSF6\b/g, "SF<sub>6</sub>"],
  [/\bNF3\b/g, "NF<sub>3</sub>"],
  [/\bc-C4F8O\b/g, "c-C<sub>4</sub>F<sub>8</sub>O"],
  [/\bc-C4F8\b/g, "c-C<sub>4</sub>F<sub>8</sub>"],
  [/\bC4F8O\b/g, "C<sub>4</sub>F<sub>8</sub>O"],
  [/\bC5F8\b/g, "C<sub>5</sub>F<sub>8</sub>"],
  [/\bC4F8\b/g, "C<sub>4</sub>F<sub>8</sub>"],
  [/\bC4F6\b/g, "C<sub>4</sub>F<sub>6</sub>"],
  [/\bC3F8\b/g, "C<sub>3</sub>F<sub>8</sub>"],
  [/\bC2F6\b/g, "C<sub>2</sub>F<sub>6</sub>"],
  [/\bC2F4\b/g, "C<sub>2</sub>F<sub>4</sub>"],
  [/\bC2HF5\b/g, "C<sub>2</sub>HF<sub>5</sub>"],
  [/\bCHF3\b/g, "CHF<sub>3</sub>"],
  [/\bCH2F2\b/g, "CH<sub>2</sub>F<sub>2</sub>"],
  [/\bCH3F\b/g, "CH<sub>3</sub>F"],
  [/\bCF4\b/g, "CF<sub>4</sub>"],
  [/\bCOF2\b/g, "COF<sub>2</sub>"],
  [/\bBCH2F2\b/g, "B<sub>CH<sub>2</sub>F<sub>2</sub></sub>"],
  [/\bBCH3F\b/g, "B<sub>CH<sub>3</sub>F</sub>"],
  [/\bBCHF3\b/g, "B<sub>CHF<sub>3</sub></sub>"],
  [/\bBC2F6\b/g, "B<sub>C<sub>2</sub>F<sub>6</sub></sub>"],
  [/\bBC3F8\b/g, "B<sub>C<sub>3</sub>F<sub>8</sub></sub>"],
  [/\bBC4F6\b/g, "B<sub>C<sub>4</sub>F<sub>6</sub></sub>"],
  [/\bBC4F8\b/g, "B<sub>C<sub>4</sub>F<sub>8</sub></sub>"],
  [/\bBC5F8\b/g, "B<sub>C<sub>5</sub>F<sub>8</sub></sub>"],
  [/\bBCF4\b/g, "B<sub>CF<sub>4</sub></sub>"],
  [/CO2e/g, "CO<sub>2</sub>e"],
  [/CO₂e/g, "CO<sub>2</sub>e"],
  [/CO2/g, "CO<sub>2</sub>"],
  [/CO₂/g, "CO<sub>2</sub>"],
  [/CH4/g, "CH<sub>4</sub>"],
  [/CH₄/g, "CH<sub>4</sub>"],
  [/N2O/g, "N<sub>2</sub>O"],
  [/N₂O/g, "N<sub>2</sub>O"],
  [/\bF2\b/g, "F<sub>2</sub>"],
  [/\bMCFj\b/g, "MCF<sub>j</sub>"],
  [/MCFⱼ/g, "MCF<sub>j</sub>"],
  [/\bBo\b/g, "B<sub>o</sub>"],
  [/\(1-Ui\)/g, "(1−U<sub>i</sub>)"],
  [/1-Ui/g, "1−U<sub>i</sub>"],
  [/m³/g, "m<sup>3</sup>"],
  [/\/m3\b/g, "/m<sup>3</sup>"],
  [/\/M3\b/g, "/m<sup>3</sup>"],
  [/m²/g, "m<sup>2</sup>"],
  [/\/m2\b/g, "/m<sup>2</sup>"],
  [/10⁻⁹/g, "10<sup>-9</sup>"],
  [/10⁻⁶/g, "10<sup>-6</sup>"],
  [/10⁻⁴/g, "10<sup>-4</sup>"],
  [/10⁻³/g, "10<sup>-3</sup>"],
  [/10\^-9/g, "10<sup>-9</sup>"],
  [/10\^-3/g, "10<sup>-3</sup>"],
];

function chem(s: unknown): string {
  let out = esc(s);
  for (const [re, rep] of CHEM_REPLACEMENTS) {
    out = out.replace(re, rep);
  }
  return out;
}

function fmtNum(v: number | null | undefined, digits?: number): string {
  if (v === null || v === undefined || Number.isNaN(v)) return "NA";
  if (digits !== undefined) return v.toLocaleString("en-US", { maximumFractionDigits: digits });
  return v.toLocaleString("en-US", { maximumFractionDigits: 10 });
}

/** 排放係數（換算／計算值）：小數點後 10 位 */
function fmt10(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "NA";
  const d = toDec(v);
  return d ? decFmt(d, 10) : "NA";
}

let toastTimer: number | undefined;
function showToast(msg: string): void {
  const t = $("toast");
  t.textContent = msg;
  t.hidden = false;
  if (toastTimer) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    t.hidden = true;
  }, 2200);
}

async function copyText(text: string, label = "已複製至剪貼簿"): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    showToast(label);
  } catch {
    const ta = document.createElement("textarea");
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    ta.remove();
    showToast(label);
  }
}

function getCitation(cid: string): Citation | undefined {
  return state.citations.find((c) => c.citation_id === cid);
}

function matchesQuery(q: string, ...fields: Array<string | number | null | undefined>): boolean {
  if (!q) return true;
  const tokens = q.toLowerCase().split(/\s+/).filter(Boolean);
  const hay = fields.map((f) => String(f ?? "")).join(" ").toLowerCase();
  return tokens.every((tk) => hay.includes(tk));
}

function setMainTab(tab: MainTab, pushUrl = true): void {
  state.mainTab = tab;
  document.querySelectorAll<HTMLButtonElement>(".tab-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.tab === tab);
  });
  ($("panel-lookup") as HTMLElement).hidden = tab !== "lookup";
  ($("panel-guide") as HTMLElement).hidden = tab !== "guide";
  if (pushUrl) {
    const hash = tab === "guide" ? "#guide" : "#";
    window.history.replaceState(null, "", hash);
  }
}

function setCatTab(cat: CategoryTab): void {
  state.catTab = cat;
  document.querySelectorAll<HTMLButtonElement>(".cat-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.cat === cat);
  });
  renderLookup();
}

function renderSubfilters(): void {
  const bar = $("subfilter-bar");
  if (state.catTab === "process") {
    bar.hidden = false;
    const chips = PROC_SUBS.map((s) => {
      const active = state.procSub === s.id ? "active" : "";
      const cnt = s.id === "all" ? state.factors?.process.items.length ?? 0 : state.factors?.process.counts[s.id] ?? 0;
      return `<button class="chip ${active}" data-proc-sub="${s.id}" type="button">${esc(s.label)} (${cnt})</button>`;
    }).join("");
    const matrixToggle =
      state.procSub === "electronics"
        ? `<button class="chip ${state.showMatrices ? "active" : ""}" id="btn-toggle-matrices" type="button">📊 ${state.showMatrices ? "返回摘要清單" : "展開 10 張完整原始矩陣"}</button>`
        : "";
    bar.innerHTML = chips + matrixToggle;
    bar.querySelectorAll<HTMLButtonElement>("[data-proc-sub]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.procSub = btn.dataset.procSub ?? "all";
        if (state.procSub !== "electronics") state.showMatrices = false;
        renderLookup();
      });
    });
    const mtBtn = document.getElementById("btn-toggle-matrices");
    mtBtn?.addEventListener("click", () => {
      state.showMatrices = !state.showMatrices;
      renderLookup();
    });
  } else if (state.catTab === "fugitive") {
    bar.hidden = false;
    bar.innerHTML = FUG_SUBS.map((s) => {
      const active = state.fugSub === s.id ? "active" : "";
      const cnt =
        s.id === "all"
          ? state.factors?.fugitive.items.length ?? 0
          : state.factors?.fugitive.items.filter((x) => x.sub_category === s.id).length ?? 0;
      return `<button class="chip ${active}" data-fug-sub="${s.id}" type="button">${esc(s.label)} (${cnt})</button>`;
    }).join("");
    bar.querySelectorAll<HTMLButtonElement>("[data-fug-sub]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.fugSub = btn.dataset.fugSub ?? "all";
        renderLookup();
      });
    });
  } else {
    bar.hidden = true;
    bar.innerHTML = "";
  }
}

function findMatchingLhv(fuelZh: string): Lhv114Item[] {
  const lhv = state.lhv;
  if (!lhv || lhv.status !== "verified") return [];
  return lhv.items.filter((x) => {
    const keys = x.matched_fuels && x.matched_fuels.length ? x.matched_fuels : [x.fuel_zh];
    return keys.some((k) => fuelZh === k || fuelZh.startsWith(k + "-"));
  });
}

function findMatchingLhv604(fuelZh: string, form: "固定源" | "移動源"): Lhv604Item[] {
  const d = state.lhv604;
  if (!d || d.status !== "verified_legacy") return [];
  return d.items.filter(
    (x) =>
      x.emission_form === form &&
      x.matched_fuels_113.some((k) => fuelZh === k || fuelZh.startsWith(k + "-"))
  );
}

function lhvBadgeHtml(fuelZh: string, form: "固定源" | "移動源"): string {
  const hits114 = findMatchingLhv(fuelZh);
  const hits604 = findMatchingLhv604(fuelZh, form);
  const parts: string[] = [];

  if (hits114.length) {
    for (const h of hits114) {
      const prefix = h.fuel_zh.includes("NG") ? `${h.fuel_zh.split(" ")[0]} ` : "";
      parts.push(
        `<span class="badge badge-ok" style="margin:1px 0;" title="114年最新公告｜${esc(h.note ?? "")} [${esc(h.citation_id)}]">114最新：${esc(prefix)}${fmtNum(h.lhv)} ${chem(h.unit)}</span>`
      );
    }
  }

  if (hits604.length) {
    if (hits604.length <= 2) {
      for (const h of hits604) {
        const sub = hits604.length > 1 || h.fuel_zh !== fuelZh ? `${h.fuel_zh} ` : "";
        const warnMark = h.unit_anomaly_note ? " ⚠️" : "";
        const tip = `非最新熱值！6.0.4版(108年6月) ${h.source_note_ref} [${h.citation_id} R${h.source_row}]${h.unit_anomaly_note ? "｜" + h.unit_anomaly_note : ""}`;
        parts.push(
          `<span class="badge badge-legacy" style="margin:1px 0;" title="${esc(tip)}">6.0.4舊版(非最新)：${esc(sub)}${fmtNum(h.value)} ${chem(h.unit)}${warnMark}</span>`
        );
      }
    } else {
      parts.push(
        `<span class="badge badge-legacy" style="margin:1px 0;" title="非最新熱值！點擊該列展開 6.0.4 版（108年6月）${hits604.length} 項子類熱值">6.0.4舊版(非最新)：${hits604.length} 項（點列檢視）</span>`
      );
    }
  }

  if (!parts.length) {
    return `<span class="badge badge-warn" title="114 年公告與 6.0.4 舊版皆未收錄此燃料熱值">來源未收錄 / 需手動核對</span>`;
  }
  return parts.join("<br/>");
}

function renderStationary(): void {
  const f = state.factors;
  if (!f) return;
  const rows = f.stationary.items.filter((x) =>
    matchesQuery(state.query, x.name_zh, x.name_en, x.group_zh, x.group_en, x.co2_kg_tj, x.source_row)
  );
  $("result-count").textContent = `顯示 ${rows.length} / ${f.stationary.items.length} 筆`;
  const container = $("lookup-content");
  if (!rows.length) {
    container.innerHTML = `<div class="empty-state">找不到符合「${esc(state.query)}」的固定燃燒燃料。</div>`;
    return;
  }
  container.innerHTML = `
    <div class="table-section-head">
      <span>附表一、固定燃燒排放源排放係數（R9–R61）</span>
      <span class="badge badge-cite">[C-MOENV-113]</span>
    </div>
    <div class="formula-banner">
      <span><strong>計算公式：</strong></span>
      <span>① 單位熱值換算：<code>kg/kcal = 原值(kg/TJ) × 4.1868×10<sup>-9</sup></code>（1 kcal = 4.1868×10<sup>-9</sup> TJ，其中 TJ = 10<sup>12</sup> J，<strong>非 MJ</strong>）</span>
      <span>② 單位排放係數：<code>kg/單位 = 原值(kg/TJ) × 4.1868×10<sup>-9</sup> × 低位熱值(kcal/單位)</code>（全精度計算後取 10 位）</span>
      <span>③ 排放量：<code>活動數據(4位) × 單位係數(10位) → 排放量(公噸，4位)</code></span>
    </div>
    <div class="table-wrap">
      <table class="data-table">
        <thead>
          <tr>
            <th>燃料名稱（中／英）</th>
            <th class="th-official">CO<sub>2</sub> 原值<span class="th-sub">kg/TJ（公告）</span></th>
            <th class="th-official">CH<sub>4</sub> 原值<span class="th-sub">kg/TJ（公告）</span></th>
            <th class="th-official">N<sub>2</sub>O 原值<span class="th-sub">kg/TJ（公告）</span></th>
            <th class="th-converted">CO<sub>2</sub> 換算<span class="th-sub">= kg/TJ × 4.1868×10<sup>-9</sup></span></th>
            <th>低位熱值<span class="th-sub">114最新 / 6.0.4舊版</span></th>
            <th>來源 / 操作</th>
          </tr>
        </thead>
        <tbody>
          ${rows
            .map(
              (r) => `
            <tr class="clickable" data-open-kind="stationary" data-open-id="${esc(r.id)}">
              <td>
                <div>
                  ${r.group_zh ? `<span class="group-tag">${esc(r.group_zh)}</span>` : ""}<strong>${chem(r.name_zh)}</strong>
                  ${r.is_biogenic ? `<span class="badge badge-neutral" style="margin-left:4px;" title="生質燃料：CO2 依制度單獨揭露，CH4/N2O 計入排放量">生質</span>` : ""}
                  ${r.naming_warning ? `<span class="badge badge-warn" style="margin-left:4px;" title="${esc(r.naming_warning)}">⚠️ NGL≠LNG</span>` : ""}
                </div>
                <div class="td-en">${chem(r.name_en)}</div>
              </td>
              <td class="td-official">${fmtNum(r.co2_kg_tj)}</td>
              <td class="td-official">${fmtNum(r.ch4_kg_tj)}</td>
              <td class="td-official">${fmtNum(r.n2o_kg_tj)}</td>
              <td class="td-converted" title="原表科學記號顯示：${esc(r.co2_kg_kcal_display)}｜精確值：${r.co2_kg_kcal_ods ?? ""}">
                ${fmt10(r.co2_kg_kcal_ods)}
                <span class="td-formula-hint">${fmtNum(r.co2_kg_tj)}×4.1868×10<sup>-9</sup></span>
              </td>
              <td>${lhvBadgeHtml(r.name_zh, "固定源")}</td>
              <td style="white-space:nowrap;">
                <span class="badge badge-cite">R${r.source_row}</span>
                <button class="btn btn-sm" data-copy="${esc(`${r.name_zh} (${r.name_en})｜CO2=${r.co2_kg_tj}, CH4=${r.ch4_kg_tj}, N2O=${r.n2o_kg_tj} kg/TJ｜[C-MOENV-113 附表一_固定燃燒 R${r.source_row}]`)}" type="button">複製</button>
                <button class="btn btn-sm btn-primary" data-jump-calc="stationary" data-jump-id="${esc(r.id)}" type="button">試算</button>
              </td>
            </tr>`
            )
            .join("")}
        </tbody>
      </table>
    </div>`;
  bindTableEvents(container);
}

function renderMobile(): void {
  const f = state.factors;
  if (!f) return;
  const co2Rows = f.mobile.co2_items.filter((x) =>
    matchesQuery(state.query, x.name_zh, x.name_en, x.co2_kg_tj, "CO2")
  );
  const nonRows = f.mobile.ch4_n2o_items.filter((x) =>
    matchesQuery(state.query, x.name_zh, x.name_en, x.ch4_kg_tj_raw, x.n2o_kg_tj_raw, "CH4", "N2O")
  );
  $("result-count").textContent = `顯示 ${co2Rows.length + nonRows.length} / ${f.mobile.co2_items.length + f.mobile.ch4_n2o_items.length} 筆`;
  const container = $("lookup-content");
  if (!co2Rows.length && !nonRows.length) {
    container.innerHTML = `<div class="empty-state">找不到符合「${esc(state.query)}」的移動燃燒項目。</div>`;
    return;
  }
  container.innerHTML = `
    <div class="table-section-head">
      <span>移動燃燒 — CO<sub>2</sub> 排放係數（R9–R15，IPCC Table 3.2.1）</span>
      <span class="badge badge-cite">[C-MOENV-113]</span>
    </div>
    <div class="formula-banner">
      <span><strong>計算公式：</strong></span>
      <span>① <code>kg/kcal = 原值(kg/TJ) × 4.1868×10<sup>-9</sup></code>（1 kcal = 4.1868×10<sup>-9</sup> TJ）</span>
      <span>② <code>單位排放係數(kg/單位) = (kg/kcal) × 低位熱值(kcal/單位)</code></span>
    </div>
    <div class="table-wrap">
      <table class="data-table">
        <thead>
          <tr>
            <th>燃料名稱（中／英）</th>
            <th class="th-official">CO<sub>2</sub> 原值<span class="th-sub">kg/TJ（公告）</span></th>
            <th class="th-converted">CO<sub>2</sub> 換算<span class="th-sub">= kg/TJ × 4.1868×10<sup>-9</sup></span></th>
            <th>低位熱值<span class="th-sub">114最新 / 6.0.4舊版</span></th>
            <th>來源 / 操作</th>
          </tr>
        </thead>
        <tbody>
          ${
            co2Rows.length
              ? co2Rows
                  .map(
                    (r) => `
              <tr class="clickable" data-open-kind="mobile_co2" data-open-id="${esc(r.id)}">
                <td><strong>${chem(r.name_zh)}</strong><div class="td-en">${chem(r.name_en)}</div></td>
                <td class="td-official">${fmtNum(r.co2_kg_tj)}</td>
                <td class="td-converted" title="原表科學記號顯示：${esc(r.co2_kg_kcal_display)}">
                  ${fmt10(r.co2_kg_kcal_ods)}
                  ${r.co2_kg_tj !== null ? `<span class="td-formula-hint">${fmtNum(r.co2_kg_tj)}×4.1868×10<sup>-9</sup></span>` : ""}
                </td>
                <td>${lhvBadgeHtml(r.name_zh, "移動源")}</td>
                <td style="white-space:nowrap;">
                  <span class="badge badge-cite">R${r.source_row}</span>
                  <button class="btn btn-sm" data-copy="${esc(`${r.name_zh}｜移動燃燒 CO2=${r.co2_kg_tj} kg/TJ｜[C-MOENV-113 附表一_移動燃燒 R${r.source_row}]`)}" type="button">複製</button>
                  <button class="btn btn-sm btn-primary" data-jump-calc="mobile_co2" data-jump-id="${esc(r.id)}" type="button">試算</button>
                </td>
              </tr>`
                  )
                  .join("")
              : `<tr><td colspan="5" class="muted">無符合之 CO<sub>2</sub> 項目</td></tr>`
          }
        </tbody>
      </table>
    </div>

    <div class="table-section-head" style="border-top: 1px solid var(--border);">
      <span>移動燃燒 — CH<sub>4</sub> / N<sub>2</sub>O 排放係數（R24–R31，IPCC Table 3.2.2）</span>
      <span class="badge badge-cite">[C-MOENV-113]</span>
    </div>
    <div class="table-wrap">
      <table class="data-table">
        <thead>
          <tr>
            <th>燃料／控制技術（中／英）</th>
            <th class="th-official">CH<sub>4</sub> 原值<span class="th-sub">kg/TJ（公告）</span></th>
            <th class="th-official">N<sub>2</sub>O 原值<span class="th-sub">kg/TJ（公告）</span></th>
            <th class="th-converted">CH<sub>4</sub> 換算<span class="th-sub">= kg/TJ × 4.1868×10<sup>-9</sup></span></th>
            <th class="th-converted">N<sub>2</sub>O 換算<span class="th-sub">= kg/TJ × 4.1868×10<sup>-9</sup></span></th>
            <th>來源 / 操作</th>
          </tr>
        </thead>
        <tbody>
          ${
            nonRows.length
              ? nonRows
                  .map(
                    (r) => `
              <tr class="clickable" data-open-kind="mobile_nonco2" data-open-id="${esc(r.id)}">
                <td><strong>${chem(r.name_zh)}</strong><div class="td-en">${chem(r.name_en)}</div></td>
                <td class="td-official">${esc(r.ch4_kg_tj_raw)}</td>
                <td class="td-official">${esc(r.n2o_kg_tj_raw)}</td>
                <td class="td-converted" title="原表顯示：${esc(r.ch4_kg_kcal_display)}">${r.ch4_kg_kcal_ods !== null ? fmt10(r.ch4_kg_kcal_ods) : esc(r.ch4_kg_kcal_display)}</td>
                <td class="td-converted" title="原表顯示：${esc(r.n2o_kg_kcal_display)}">${r.n2o_kg_kcal_ods !== null ? fmt10(r.n2o_kg_kcal_ods) : esc(r.n2o_kg_kcal_display)}</td>
                <td style="white-space:nowrap;">
                  <span class="badge badge-cite">R${r.source_row}</span>
                  <button class="btn btn-sm" data-copy="${esc(`${r.name_zh}｜移動燃燒 CH4=${r.ch4_kg_tj_raw}, N2O=${r.n2o_kg_tj_raw} kg/TJ｜[C-MOENV-113 附表一_移動燃燒 R${r.source_row}]`)}" type="button">複製</button>
                  <button class="btn btn-sm btn-primary" data-jump-calc="mobile_nonco2" data-jump-id="${esc(r.id)}" type="button">試算</button>
                </td>
              </tr>`
                  )
                  .join("")
              : `<tr><td colspan="6" class="muted">無符合之 CH<sub>4</sub> / N<sub>2</sub>O 項目</td></tr>`
          }
        </tbody>
      </table>
    </div>`;
  bindTableEvents(container);
}

function renderProcess(): void {
  const f = state.factors;
  if (!f) return;
  const container = $("lookup-content");

  if (state.procSub === "electronics" && state.showMatrices) {
    const mats = f.process.electronics_matrices.filter((m) =>
      matchesQuery(state.query, m.title, m.headers.join(" "), m.rows.map((r) => `${r.group} ${r.label}`).join(" "))
    );
    $("result-count").textContent = `顯示 ${mats.length} / ${f.process.electronics_matrices.length} 張原始矩陣`;
    container.innerHTML = mats
      .map(
        (m, idx) => `
      <details class="matrix-card" ${idx === 0 ? "open" : ""}>
        <summary>${esc(m.title)} <span class="badge badge-cite">R${m.source_row_start}–R${m.source_row_end}</span></summary>
        <div class="table-wrap">
          <table class="data-table matrix-table">
            <thead>
              <tr>
                <th>參數 / 列</th>
                ${m.headers.map((h) => `<th>${chem(h)}</th>`).join("")}
              </tr>
            </thead>
            <tbody>
              ${m.rows
                .map(
                  (mr) => `
                <tr>
                  <td>${mr.group ? `<span class="group-tag">${esc(mr.group)}</span>` : ""}${chem(mr.label)} <span class="muted">(R${mr.source_row})</span></td>
                  ${mr.values.map((v) => `<td>${chem(v || "—")}</td>`).join("")}
                </tr>`
                )
                .join("")}
            </tbody>
          </table>
        </div>
        <div class="matrix-notes">${m.notes.map((n) => `<div>${chem(n)}</div>`).join("")}</div>
      </details>`
      )
      .join("");
    return;
  }

  const rows = f.process.items.filter((x) => {
    if (state.procSub !== "all" && x.sub_category !== state.procSub) return false;
    return matchesQuery(
      state.query,
      x.sub_category_label,
      x.section_title,
      x.table_title,
      x.name_zh,
      x.name_en,
      x.gas,
      x.value_display,
      x.extra_fields.map((e) => `${e.label} ${e.value}`).join(" ")
    );
  });
  $("result-count").textContent = `顯示 ${rows.length} / ${f.process.items.length} 筆`;
  if (!rows.length) {
    container.innerHTML = `<div class="empty-state">找不到符合「${esc(state.query)}」的製程排放項目。</div>`;
    return;
  }
  const procFormula =
    state.procSub === "non_energy"
      ? `<span><strong>非能源產品公式：</strong><code>CO<sub>2</sub> 排放係數 (公噸/TJ) = 20 (ton C/TJ) × ODU (預設 0.2) × 44/12</code></span>`
      : state.procSub === "electronics"
      ? `<span><strong>電子製品未反應排放：</strong><code>E<sub>i</sub> = C<sub>i</sub> × (1−U<sub>i</sub>) × (1−a<sub>i</sub>)</code></span><span><strong>副產品排放：</strong><code>E<sub>k,i</sub> = C<sub>i</sub> × B<sub>k,i</sub> × (1−a<sub>k</sub>)</code></span>`
      : `<span><strong>製程排放量：</strong><code>活動數據(產量或原料量) × 官方公告排放係數</code>（各表特定修正因子請點擊該列檢視原表註腳）</span>`;

  container.innerHTML = `
    <div class="table-section-head">
      <span>附表二、製程排放源排放係數</span>
      <span class="badge badge-cite">[C-MOENV-113]</span>
    </div>
    <div class="formula-banner">${procFormula}</div>
    <div class="table-wrap">
      <table class="data-table">
        <thead>
          <tr>
            <th>子分類 / 章節</th>
            <th>項目名稱（中／英）</th>
            <th>氣體</th>
            <th class="th-official">官方公告值／公式</th>
            <th>單位</th>
            <th>來源 / 操作</th>
          </tr>
        </thead>
        <tbody>
          ${rows
            .map(
              (r) => `
            <tr class="clickable" data-open-kind="process" data-open-id="${esc(r.id)}">
              <td>
                <span class="badge badge-neutral">${esc(r.sub_category_label)}</span>
                <div class="td-en">${esc(r.section_title)}</div>
              </td>
              <td>
                <strong>${chem(r.name_zh)}</strong>
                ${r.name_en ? `<div class="td-en">${chem(r.name_en.slice(0, 90))}${r.name_en.length > 90 ? "…" : ""}</div>` : ""}
              </td>
              <td class="td-num">${chem(r.gas)}</td>
              <td class="td-official" style="text-align:left !important; white-space:normal; max-width:280px;">${chem(r.value_display)}</td>
              <td class="td-en">${chem(r.unit)}</td>
              <td>
                <span class="badge badge-cite">R${r.source_row}</span>
                <button class="btn btn-sm" data-copy="${esc(`${r.name_zh}｜${r.gas}=${r.value_display} (${r.unit})｜[${r.citation_id} ${r.source_sheet} R${r.source_row}]`)}" type="button">複製</button>
              </td>
            </tr>`
            )
            .join("")}
        </tbody>
      </table>
    </div>`;
  bindTableEvents(container);
}

function renderFugitive(): void {
  const f = state.factors;
  if (!f) return;
  const rows = f.fugitive.items.filter((x) => {
    if (state.fugSub !== "all" && x.sub_category !== state.fugSub) return false;
    return matchesQuery(
      state.query,
      x.sub_category_label,
      x.section_title,
      x.name_zh,
      x.gas,
      x.value_display,
      x.extra_fields.map((e) => `${e.label} ${e.value}`).join(" ")
    );
  });
  $("result-count").textContent = `顯示 ${rows.length} / ${f.fugitive.items.length} 筆`;
  const container = $("lookup-content");
  if (!rows.length) {
    container.innerHTML = `<div class="empty-state">找不到符合「${esc(state.query)}」的逸散排放項目。</div>`;
    return;
  }
  container.innerHTML = `
    <div class="table-section-head">
      <span>附表三、逸散排放源排放係數</span>
      <span class="badge badge-cite">[C-MOENV-113]</span>
    </div>
    <div class="formula-banner">
      <span><strong>常用公式：</strong></span>
      <span>廢水：<code>EF<sub>CH<sub>4</sub></sub> = B<sub>o</sub> × MCF<sub>j</sub></code></span>
      <span>冷凍空調：<code>初始填充量 × 排放率(%/年) × GWP</code></span>
      <span>生物處理：<code>E = (M<sub>i</sub> × EF<sub>i</sub>) × 10<sup>-3</sup> − R</code></span>
    </div>
    <div class="table-wrap">
      <table class="data-table">
        <thead>
          <tr>
            <th>子分類 / 表別</th>
            <th>處理系統／設備／項目</th>
            <th>氣體</th>
            <th class="th-official">官方公告值</th>
            <th>單位</th>
            <th>來源 / 操作</th>
          </tr>
        </thead>
        <tbody>
          ${rows
            .map(
              (r) => `
            <tr class="clickable" data-open-kind="fugitive" data-open-id="${esc(r.id)}">
              <td>
                <span class="badge badge-neutral">${esc(r.sub_category_label)}</span>
                <div class="td-en">${chem(r.section_title)}</div>
              </td>
              <td><strong>${chem(r.name_zh)}</strong></td>
              <td class="td-num">${chem(r.gas)}</td>
              <td class="td-official" style="text-align:left !important; white-space:normal;">${chem(r.value_display)}</td>
              <td class="td-en">${chem(r.unit)}</td>
              <td>
                <span class="badge badge-cite">R${r.source_row}${r.source_row_end ? `–${r.source_row_end}` : ""}</span>
                <button class="btn btn-sm" data-copy="${esc(`${r.name_zh}｜${r.gas}=${r.value_display} (${r.unit})｜[${r.citation_id} ${r.source_sheet} R${r.source_row}]`)}" type="button">複製</button>
              </td>
            </tr>`
            )
            .join("")}
        </tbody>
      </table>
    </div>`;
  bindTableEvents(container);
}

function renderLhv114(): void {
  const lhv = state.lhv;
  const container = $("lookup-content");
  if (!lhv || lhv.status !== "verified" || !lhv.items.length) {
    $("result-count").textContent = "0 筆（待補官方檔）";
    container.innerHTML = `
      <div class="empty-state" style="max-width:680px; margin:0 auto;">
        <div style="font-size:1.8rem; margin-bottom:8px;">📄</div>
        <h3 style="margin:0 0 8px; color:var(--text);">《114 年度熱值公告》官方原始檔尚未放入 <code>refs/</code></h3>
        <p>${esc(lhv?.message ?? "尚未取得官方檔案。")}</p>
        <p><strong>補件步驟：</strong><br/>
          1. 前往 <a href="https://ghgregistry.moenv.gov.tw/epa_ghg/News/NewsCont.aspx?Type_ID=1&Record_ID=3268" target="_blank" rel="noopener noreferrer">環境部事業溫室氣體排放量資訊平台（Record_ID=3268）↗</a> 下載官方公告附件。<br/>
          2. 將檔案放入 <code>factor-lookup-web/refs/</code>。<br/>
          3. 補上對應解析後重新執行 <code>npm run extract</code> 與 <code>npm run verify</code>。
        </p>
        <button class="btn btn-primary" id="btn-go-calc-manual" type="button">前往試算器（使用手動自訂熱值模式）</button>
      </div>`;
    document.getElementById("btn-go-calc-manual")?.addEventListener("click", () => setCatTab("calc"));
    return;
  }

  const rows = lhv.items.filter((x) => matchesQuery(state.query, x.fuel_zh, x.fuel_en, x.unit, x.note));
  const elec = state.elec;
  const elecRows = elec && elec.status === "verified" ? elec.items : [];
  $("result-count").textContent = `114 熱值 ${rows.length} / ${lhv.items.length} 筆｜114 電力 ${elecRows.length} 筆`;
  container.innerHTML = `
    <div class="table-section-head">
      <span>${esc(lhv.title ?? "114 年度公告燃料熱值")}（發布日期：${esc(lhv.published_date ?? "—")}｜${esc(lhv.source_org ?? "環境部")}）</span>
      <span class="badge badge-ok">[C-MOENV-LHV-114] 官方本文已擷取（無附件）</span>
    </div>
    <div style="padding:10px 14px; font-size:0.84rem; color:var(--text-muted); border-bottom:1px solid var(--border);">
      ${esc(lhv.preamble ?? "")}
      <div style="margin-top:4px; font-size:0.78rem;">
        來源存證：<code>${esc(lhv.local_file ?? "")}</code>（SHA-256 <code>${esc((lhv.sha256 ?? "").slice(0, 12))}…</code>）｜
        <a href="${esc(lhv.official_url)}" target="_blank" rel="noopener noreferrer">官方公告頁（Record_ID=3268）↗</a>
      </div>
    </div>
    <div class="table-wrap">
      <table class="data-table">
        <thead>
          <tr>
            <th>項次</th>
            <th>燃料名稱（中／英）</th>
            <th class="th-official">低位熱值 (LHV)</th>
            <th>高位熱值 (HHV)</th>
            <th>單位</th>
            <th>原文備註</th>
            <th>操作</th>
          </tr>
        </thead>
        <tbody>
          ${rows
            .map(
              (r) => `
            <tr>
              <td class="td-num">第 ${r.source_row} 點</td>
              <td><strong>${esc(r.fuel_zh)}</strong>${r.fuel_en ? `<div class="td-en">${esc(r.fuel_en)}</div>` : ""}</td>
              <td class="td-official">${fmtNum(r.lhv)}</td>
              <td class="td-num">${r.hhv !== null ? fmtNum(r.hhv) : "—"}</td>
              <td>${chem(r.unit)}</td>
              <td class="td-en" style="max-width:340px;">${chem(r.note ?? "")}</td>
              <td style="white-space:nowrap;">
                <button class="btn btn-sm" data-copy="${esc(`${r.fuel_zh}｜114年度低位熱值=${r.lhv} ${r.unit}${r.hhv !== null ? `（高位熱值=${r.hhv}）` : ""}｜[C-MOENV-LHV-114]`)}" type="button">複製</button>
                <button class="btn btn-sm btn-primary" data-use-lhv="${esc(r.id)}" data-use-fuel="${esc(r.matched_fuels?.[0] ?? r.fuel_zh)}" type="button">試算</button>
              </td>
            </tr>`
            )
            .join("")}
        </tbody>
      </table>
    </div>
    ${
      elec && elec.status === "verified"
        ? `
      <div class="table-section-head" style="border-top:2px solid var(--border); margin-top:4px;">
        <span>114 年度電力排碳係數（發布：${esc(elec.published_date ?? "")}｜能源署公布：${esc(elec.moea_published_date ?? "")}）</span>
        <span class="badge badge-ok">[C-MOEA-ELEC-114 / C-MOENV-ELEC-114] 本文已擷取（PDF 附件待補）</span>
      </div>
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>類別</th>
              <th class="th-official">排碳係數</th>
              <th>單位</th>
              <th>適用對象與說明</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            ${elecRows
              .map(
                (e) => `
              <tr>
                <td>
                  <strong>${esc(e.category)}</strong>
                  ${e.is_primary_for_inventory ? `<div><span class="badge badge-ok">法定應盤查登錄事業適用（公用售電業）</span></div>` : ""}
                </td>
                <td class="td-official">${e.value.toFixed(3)}</td>
                <td>${chem(e.unit)}</td>
                <td class="td-en">${esc(e.applicable_to)}</td>
                <td><button class="btn btn-sm" data-copy="${esc(`${e.category}：${e.value.toFixed(3)} ${e.unit}｜[C-MOENV-ELEC-114]`)}" type="button">複製</button></td>
              </tr>`
              )
              .join("")}
          </tbody>
        </table>
      </div>
      <div style="padding:10px 14px; font-size:0.78rem; color:var(--text-muted); border-top:1px solid var(--border);">
        <div><strong>過渡期說明：</strong>${esc(elec.transition_note ?? "")}</div>
        <div style="margin-top:4px;"><strong>適用提醒：</strong>電力係數已是 CO<sub>2</sub>e/度，直接乘以用電度數（kWh），<strong>禁止再乘 GWP 或熱值</strong>。非公用售電業電力與蒸汽應採供應商最新係數；再生能源憑證（REC）不得未經制度檢核即自動判為零排放。</div>
        <div style="margin-top:4px;">${esc(elec.attachment_note ?? "")}｜<a href="${esc(elec.official_url ?? "#")}" target="_blank" rel="noopener noreferrer">經濟部新聞連結（news_id=122891）↗</a></div>
      </div>`
        : ""
    }
    ${
      state.lhv604?.status === "verified_legacy"
        ? `
      <details class="matrix-card" style="margin-top:14px;">
        <summary>
          ⚠️ 舊版參考：6.0.4 版管理表熱值（108 年 6 月，<strong>非最新</strong>，共 ${state.lhv604.items.length} 筆）
          <span class="badge badge-legacy">[C-EPA-604] 非最新</span>
        </summary>
        <div class="alert-banner alert-warn" style="margin:10px 14px;">
          ${esc(state.lhv604.warning ?? "")}
        </div>
        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th>排放形式</th>
                <th>燃料別（6.0.4 原文）</th>
                <th>IPCC 原始名稱</th>
                <th class="th-converted">舊版熱值（非最新）</th>
                <th>單位</th>
                <th>來源註記</th>
                <th>變更時間</th>
                <th>列號</th>
              </tr>
            </thead>
            <tbody>
              ${state.lhv604.items
                .map(
                  (h) => `
                <tr>
                  <td>${esc(h.emission_form)}</td>
                  <td><strong>${esc(h.fuel_zh)}</strong></td>
                  <td class="td-en">${esc(h.ipcc_name)}</td>
                  <td class="td-converted">${fmtNum(h.value)}</td>
                  <td>${chem(h.unit)}</td>
                  <td class="td-en">${esc(h.source_note_ref)}</td>
                  <td class="td-en">${esc(h.updated_year || "—")}</td>
                  <td class="td-num">R${h.source_row}</td>
                </tr>`
                )
                .join("")}
            </tbody>
          </table>
        </div>
        <div class="matrix-notes">
          ${state.lhv604.notes.map((n) => `<div>註 ${esc(n)}</div>`).join("")}
          <div style="margin-top:4px;">檔案存證：<code>${esc(state.lhv604.local_file ?? "")}</code>（SHA-256 <code>${esc((state.lhv604.sha256 ?? "").slice(0, 12))}…</code>）</div>
        </div>
      </details>`
        : ""
    }`;

  bindTableEvents(container);
  container.querySelectorAll<HTMLButtonElement>("[data-use-lhv]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const lhvId = btn.dataset.useLhv ?? "";
      const fuelName = btn.dataset.useFuel ?? "";
      state.calcSource = "stationary";
      const match = state.factors?.stationary.items.find((x) => x.name_zh === fuelName);
      if (match) state.calcItemId = match.id;
      state.calcLhvMode = lhvId;
      setCatTab("calc");
    });
  });
}

function renderCalculator(): void {
  const f = state.factors;
  if (!f) return;
  const container = $("lookup-content");

  const list =
    state.calcSource === "stationary"
      ? f.stationary.items
      : state.calcSource === "mobile_co2"
      ? f.mobile.co2_items
      : f.mobile.ch4_n2o_items;

  if (!list.some((x) => x.id === state.calcItemId)) {
    // 預設選車用汽油或第一筆
    const def = list.find((x) => x.name_zh.includes("車用汽油")) ?? list[0];
    state.calcItemId = def?.id ?? "";
  }

  const calcForm: "固定源" | "移動源" = state.calcSource === "stationary" ? "固定源" : "移動源";
  const currentItem = list.find((x) => x.id === state.calcItemId);
  const matchedLhvs = currentItem ? findMatchingLhv(currentItem.name_zh) : [];
  const matched604 = currentItem ? findMatchingLhv604(currentItem.name_zh, calcForm) : [];
  const allPresetIds = new Set([...matchedLhvs.map((x) => x.id), ...matched604.map((x) => x.id)]);

  if (state.calcLhvMode === "auto" || (state.calcLhvMode !== "manual" && state.calcLhvMode !== "__unselected__" && !allPresetIds.has(state.calcLhvMode))) {
    // 僅當 114 年度有「唯一」對應熱值時才自動帶入；多分支（如 NG1/NG2、LPG L/kg）或僅有 6.0.4 舊版時，一律要求使用者明確選擇
    if (matchedLhvs.length === 1) {
      state.calcLhvMode = matchedLhvs[0].id;
    } else if (matchedLhvs.length > 1 || matched604.length > 0) {
      state.calcLhvMode = "__unselected__";
    } else {
      state.calcLhvMode = "manual";
    }
  }
  const activeOfficialLhv = matchedLhvs.find((x) => x.id === state.calcLhvMode) ?? null;
  const activeLegacy604 = matched604.find((x) => x.id === state.calcLhvMode) ?? null;
  if (activeOfficialLhv && activeOfficialLhv.lhv !== null) {
    state.calcCustomLhv = String(activeOfficialLhv.lhv);
    state.calcUnit = activeOfficialLhv.unit;
  } else if (activeLegacy604) {
    state.calcCustomLhv = String(activeLegacy604.value);
    state.calcUnit = activeLegacy604.unit;
  } else if (state.calcLhvMode === "__unselected__") {
    state.calcCustomLhv = "";
  }

  const isPreset = Boolean(activeOfficialLhv || activeLegacy604);
  const needsSelect = state.calcLhvMode === "__unselected__";
  const lhvSourceOptions = [
    ...(needsSelect || matchedLhvs.length > 1 || matched604.length > 0
      ? [`<option value="__unselected__" ${needsSelect ? "selected" : ""}>— 請明確選擇熱值來源／分支（不可自動混套）—</option>`]
      : []),
    ...matchedLhvs.map(
      (h) => `<option value="${esc(h.id)}" ${h.id === state.calcLhvMode ? "selected" : ""}>[官方 114 年・最新] ${esc(h.label ?? h.fuel_zh)}：${fmtNum(h.lhv)} ${esc(h.unit)}</option>`
    ),
    ...matched604.map(
      (h) => `<option value="${esc(h.id)}" ${h.id === state.calcLhvMode ? "selected" : ""}>[舊版 6.0.4・非最新] ${esc(h.fuel_zh)}：${fmtNum(h.value)} ${esc(h.unit)}（${esc(h.source_note_ref)}）</option>`
    ),
    `<option value="manual" ${state.calcLhvMode === "manual" ? "selected" : ""}>手動自訂輸入（使用者自訂）</option>`,
  ].join("");

  const optionsHtml = list
    .map((x) => {
      const grp = "group_zh" in x && x.group_zh ? `[${x.group_zh}] ` : "";
      const tag =
        findMatchingLhv(x.name_zh).length > 0
          ? " ★114最新"
          : findMatchingLhv604(x.name_zh, calcForm).length > 0
          ? " · 6.0.4舊版"
          : "";
      return `<option value="${esc(x.id)}" ${x.id === state.calcItemId ? "selected" : ""}>${esc(grp + x.name_zh)} (${esc(x.name_en)}) — R${x.source_row}${tag}</option>`;
    })
    .join("");

  const unitOptions = Object.entries(LHV_UNIT_META)
    .map(([k, m]) => `<option value="${esc(k)}" ${k === state.calcUnit ? "selected" : ""}>${esc(m.label)}</option>`)
    .join("");

  container.innerHTML = `
    <div class="table-section-head">
      <span>係數 × 熱值 透明互動試算器（僅做單位換算展示，保留官方原值與算式）</span>
      <span class="badge badge-cite">[C-MOENV-113] × [C-MOENV-LHV-114]</span>
    </div>
    <div class="calc-layout">
      <div>
        <div class="form-group">
          <label for="calc-source">1. 選擇係數附表</label>
          <select id="calc-source" class="form-control">
            <option value="stationary" ${state.calcSource === "stationary" ? "selected" : ""}>附表一：固定燃燒（CO₂ / CH₄ / N₂O）</option>
            <option value="mobile_co2" ${state.calcSource === "mobile_co2" ? "selected" : ""}>附表一：移動燃燒（CO₂）</option>
            <option value="mobile_nonco2" ${state.calcSource === "mobile_nonco2" ? "selected" : ""}>附表一：移動燃燒（CH₄ / N₂O）</option>
          </select>
        </div>

        <div class="form-group">
          <label for="calc-fuel">2. 選擇燃料（標註 ★114熱值 者可自動帶入官方低位熱值）</label>
          <select id="calc-fuel" class="form-control">${optionsHtml}</select>
        </div>

        <div class="form-group">
          <label for="calc-lhv-mode">3. 低位熱值來源</label>
          <select id="calc-lhv-mode" class="form-control" style="margin-bottom:8px;">${lhvSourceOptions}</select>
          ${
            needsSelect
              ? `<div class="alert-banner alert-info" style="margin-bottom:8px; font-size:0.78rem;">此燃料有多個熱值分支（如 NG1/NG2 或 L/kg）或僅有 6.0.4 舊版參考值。依稽核規範，系統<strong>不自動預設</strong>，請於上方明確點選。</div>`
              : activeLegacy604
              ? `<div class="alert-banner alert-warn" style="margin-bottom:8px; font-size:0.78rem;">⚠️ <strong>非最新熱值警告：</strong>目前採用 <strong>6.0.4 版（108 年 6 月）</strong>舊版熱值（<code>[C-EPA-604] R${activeLegacy604.source_row}</code>）。${matchedLhvs.length ? "此燃料已有 114 年最新公告熱值，建議改選上方 114 年最新選項！" : "此燃料尚無 114 年公告，請確認是否改用實際量測／商品標示熱值。"}${activeLegacy604.unit_anomaly_note ? `<br/>${esc(activeLegacy604.unit_anomaly_note)}` : ""}</div>`
              : !matchedLhvs.length && !matched604.length
              ? `<div class="alert-banner alert-warn" style="margin-bottom:8px; font-size:0.78rem;">此燃料於 114 年公告與 6.0.4 舊版皆無熱值，請手動輸入（將標記為<strong>使用者自訂輸入</strong>）。</div>`
              : ""
          }
          <div class="form-row-2">
            <div>
              <label for="calc-lhv" style="font-size:0.78rem; color:var(--text-muted);">低位熱值數值</label>
              <input id="calc-lhv" type="number" step="any" min="0" class="form-control" placeholder="請輸入低位熱值（需 > 0）" value="${esc(state.calcCustomLhv)}" ${isPreset || needsSelect ? "readonly" : ""} />
            </div>
            <div>
              <label for="calc-unit" style="font-size:0.78rem; color:var(--text-muted);">熱值單位</label>
              <select id="calc-unit" class="form-control" ${isPreset || needsSelect ? "disabled" : ""}>${unitOptions}</select>
            </div>
          </div>
          ${
            state.calcLhvMode === "manual"
              ? `<div class="form-row-2" style="margin-top:8px;">
                  <div>
                    <label for="calc-custom-src" style="font-size:0.74rem; color:var(--text-muted);">自訂熱值來源說明（選填，將寫入溯源）</label>
                    <input id="calc-custom-src" type="text" class="form-control" placeholder="如：供應商檢測報告／商品標示" value="${esc(state.calcCustomSource)}" />
                  </div>
                  <div>
                    <label for="calc-custom-yr" style="font-size:0.74rem; color:var(--text-muted);">適用年度（選填）</label>
                    <input id="calc-custom-yr" type="text" class="form-control" placeholder="如：114年度" value="${esc(state.calcCustomYear)}" />
                  </div>
                </div>`
              : ""
          }
        </div>

        <div class="form-group">
          <label for="calc-activity">4. 活動數據（選填，自動計算排放量與 CO<sub>2</sub>e；單位：${chem((LHV_UNIT_META[state.calcUnit] ?? LHV_UNIT_META["kcal/L"]).outDenom)}）</label>
          <input id="calc-activity" type="number" step="0.0001" min="0" class="form-control" placeholder="例如：1000.0000（將四捨五入至小數 4 位）" value="${esc(state.calcActivity)}" />
        </div>

        <div class="form-row-2">
          <div class="form-group">
            <label for="calc-gwp">5. GWP 換算（113 公告 / AR5）</label>
            <select id="calc-gwp" class="form-control">
              <option value="ar5_moenv_28" ${state.calcGwpMode === "ar5_moenv_28" ? "selected" : ""}>AR5（燃燒 CH₄=28, N₂O=265）— 114年起燃燒適用</option>
              <option value="ar5_moenv_30" ${state.calcGwpMode === "ar5_moenv_30" ? "selected" : ""}>AR5（石化 CH₄=30, N₂O=265）— 僅限化石製程/逸散</option>
              <option value="none" ${state.calcGwpMode === "none" ? "selected" : ""}>不套用 GWP（僅輸出單氣體質量）</option>
            </select>
          </div>
          <div class="form-group">
            <label for="calc-round-mode">6. 舍入流程</label>
            <select id="calc-round-mode" class="form-control">
              <option value="template" ${state.calcRoundMode === "template" ? "selected" : ""}>清冊合規（分段 ROUND：4 / 10 / 4 位）</option>
              <option value="full_end" ${state.calcRoundMode === "full_end" ? "selected" : ""}>全精度末端舍入（差異比對用）</option>
            </select>
          </div>
        </div>
      </div>

      <div class="calc-result-box" id="calc-output"></div>
    </div>`;

  ($("calc-source") as HTMLSelectElement).addEventListener("change", (e) => {
    state.calcSource = (e.target as HTMLSelectElement).value as typeof state.calcSource;
    state.calcLhvMode = "auto";
    renderCalculator();
  });
  ($("calc-fuel") as HTMLSelectElement).addEventListener("change", (e) => {
    state.calcItemId = (e.target as HTMLSelectElement).value;
    state.calcLhvMode = "auto";
    renderCalculator();
  });
  ($("calc-lhv-mode") as HTMLSelectElement).addEventListener("change", (e) => {
    state.calcLhvMode = (e.target as HTMLSelectElement).value;
    renderCalculator();
  });
  ($("calc-lhv") as HTMLInputElement).addEventListener("input", (e) => {
    state.calcCustomLhv = (e.target as HTMLInputElement).value;
    updateCalcOutput();
  });
  ($("calc-unit") as HTMLSelectElement).addEventListener("change", (e) => {
    state.calcUnit = (e.target as HTMLSelectElement).value;
    renderCalculator();
  });
  ($("calc-activity") as HTMLInputElement).addEventListener("input", (e) => {
    state.calcActivity = (e.target as HTMLInputElement).value;
    updateCalcOutput();
  });
  ($("calc-gwp") as HTMLSelectElement).addEventListener("change", (e) => {
    state.calcGwpMode = (e.target as HTMLSelectElement).value as typeof state.calcGwpMode;
    updateCalcOutput();
  });
  ($("calc-round-mode") as HTMLSelectElement).addEventListener("change", (e) => {
    state.calcRoundMode = (e.target as HTMLSelectElement).value as typeof state.calcRoundMode;
    updateCalcOutput();
  });
  document.getElementById("calc-custom-src")?.addEventListener("input", (e) => {
    state.calcCustomSource = (e.target as HTMLInputElement).value;
    updateCalcOutput();
  });
  document.getElementById("calc-custom-yr")?.addEventListener("input", (e) => {
    state.calcCustomYear = (e.target as HTMLInputElement).value;
    updateCalcOutput();
  });

  updateCalcOutput();
}

function updateCalcOutput(): void {
  const f = state.factors;
  const out = document.getElementById("calc-output");
  if (!f || !out) return;

  const list =
    state.calcSource === "stationary"
      ? f.stationary.items
      : state.calcSource === "mobile_co2"
      ? f.mobile.co2_items
      : f.mobile.ch4_n2o_items;
  const item = list.find((x) => x.id === state.calcItemId);
  if (!item) {
    out.innerHTML = `<div class="muted">請選擇燃料。</div>`;
    return;
  }

  const gases: Array<{ gas: "CO2" | "CH4" | "N2O"; kgTj: number | null; raw?: string }> = [];
  let isBiogenic = false;
  let namingWarn: string | null = null;
  if (state.calcSource === "stationary") {
    const s = item as StationaryItem;
    isBiogenic = Boolean(s.is_biogenic);
    namingWarn = s.naming_warning ?? null;
    gases.push({ gas: "CO2", kgTj: s.co2_kg_tj });
    gases.push({ gas: "CH4", kgTj: s.ch4_kg_tj });
    gases.push({ gas: "N2O", kgTj: s.n2o_kg_tj });
  } else if (state.calcSource === "mobile_co2") {
    const m = item as MobileCo2Item;
    gases.push({ gas: "CO2", kgTj: m.co2_kg_tj });
  } else {
    const m = item as MobileNonCo2Item;
    gases.push({ gas: "CH4", kgTj: m.ch4_kg_tj, raw: m.ch4_kg_tj_raw });
    gases.push({ gas: "N2O", kgTj: m.n2o_kg_tj, raw: m.n2o_kg_tj_raw });
  }

  const unitMeta = LHV_UNIT_META[state.calcUnit] ?? LHV_UNIT_META["kcal/L"];
  const kcalToTjDec = toDec("0.0000000041868")!;
  const toTjDec = toDec(unitMeta.toTJ)!;

  const officialSummary = gases
    .map((g) => `<span class="badge badge-official">${chem(g.gas)}: ${g.kgTj !== null ? fmtNum(g.kgTj) : esc(g.raw ?? "NA")} kg/TJ</span>`)
    .join(" ");

  const lhvDec = toDec(state.calcCustomLhv);
  if (state.calcLhvMode === "__unselected__" || !lhvDec || lhvDec.n <= 0n) {
    const errMsg =
      state.calcLhvMode === "__unselected__"
        ? "請先於左側明確選擇熱值來源／分支（如 NG1/NG2、L/kg 或 6.0.4 舊版／手動輸入）。"
        : state.calcCustomLhv.trim() !== ""
        ? "⚠️ 低位熱值必須為大於 0 的有限實數（已阻斷非有限數、0 或負值）。"
        : "請於左側輸入低位熱值數值，即可即時展開完整算式與單位排放係數。";
    out.innerHTML = `
      <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px;">
        <strong>已選燃料：${chem(item.name_zh)}</strong>
        <span class="badge badge-cite">[C-MOENV-113] ${esc(item.source_sheet)} R${item.source_row}</span>
      </div>
      ${namingWarn ? `<div class="alert-banner alert-warn" style="margin-top:8px; font-size:0.78rem;">${esc(namingWarn)}</div>` : ""}
      <div style="margin:8px 0;">官方原值：${officialSummary}</div>
      <div style="margin:8px 0; font-size:0.82rem; color:var(--text-muted);">
        單位換算（× 4.1868×10<sup>-9</sup> TJ/kcal，取小數 10 位）：
        ${gases.map((g) => `${chem(g.gas)} = ${g.kgTj !== null ? decFmt(decMul(toDec(g.kgTj)!, kcalToTjDec), 10) : "NA"} kg/kcal`).join(" ｜ ")}
      </div>
      <div class="empty-state" style="padding:20px 10px;">${errMsg}</div>`;
    return;
  }

  const calcForm: "固定源" | "移動源" = state.calcSource === "stationary" ? "固定源" : "移動源";
  const officialLhv =
    state.calcLhvMode !== "manual" ? findMatchingLhv(item.name_zh).find((x) => x.id === state.calcLhvMode) ?? null : null;
  const legacy604 =
    !officialLhv && state.calcLhvMode !== "manual"
      ? findMatchingLhv604(item.name_zh, calcForm).find((x) => x.id === state.calcLhvMode) ?? null
      : null;

  const actStr = state.calcActivity.trim();
  const actDecRaw = actStr !== "" ? toDec(actStr) : null;
  const actInvalid = actStr !== "" && (!actDecRaw || actDecRaw.n < 0n);
  const hasAct = Boolean(actDecRaw && actDecRaw.n >= 0n);
  const actUsed = hasAct ? (state.calcRoundMode === "template" ? decRound(actDecRaw!, 4) : actDecRaw!) : null;

  const gwpMap: Record<"CO2" | "CH4" | "N2O", number> | null =
    state.calcGwpMode === "none"
      ? null
      : { CO2: 1, CH4: state.calcGwpMode === "ar5_moenv_30" ? 30 : 28, N2O: 265 };

  const customMeta = [state.calcCustomSource.trim(), state.calcCustomYear.trim()].filter(Boolean).join(" / ");
  const stepLines: string[] = [
    `燃料：${item.name_zh} (${item.name_en})${isBiogenic ? " [生質燃料]" : ""}`,
    `係數來源：[${item.citation_id}] ${item.source_sheet} R${item.source_row}`,
    officialLhv
      ? `熱值來源：[${officialLhv.citation_id}] 第 ${officialLhv.source_row} 點（${officialLhv.label ?? officialLhv.fuel_zh} = ${officialLhv.lhv} ${officialLhv.unit}，2026/02/10 發布）`
      : legacy604
      ? `熱值來源：[${legacy604.citation_id}] ${legacy604.source_sheet} R${legacy604.source_row}（${legacy604.fuel_zh} = ${legacy604.value} ${legacy604.unit}，${legacy604.source_note_ref}）\n⚠️ 注意：此為 108 年 6 月 6.0.4 版舊版熱值，非最新年度公告值！`
      : `熱值來源：使用者自訂輸入（${state.calcCustomLhv} ${state.calcUnit}${customMeta ? `；${customMeta}` : ""}）`,
    unitMeta.kind === "kcal"
      ? `單位換算：1 kcal = 4.1868×10^-9 TJ（TJ = 10^12 J，非 MJ；[C-MOENV-113 附表一 註2]）`
      : unitMeta.kind === "mj"
      ? `單位換算：1 MJ = 10^-6 TJ`
      : `單位換算：已為 TJ 基準`,
    `舍入模式：${state.calcRoundMode === "template" ? "清冊合規分段舍入（活動4位 / 單位係數10位 / 排放量公噸4位）" : "全精度末端舍入（十進位精確運算，僅最終顯示舍入）"}`,
    `GWP 模式：${gwpMap ? `113公告/AR5（CO2=1, CH4=${gwpMap.CH4}, N2O=265）` : "不套用 GWP（僅單氣體質量）"}`,
    ...(hasAct && actUsed ? [`活動數據：${decFmt(actUsed, 4)} ${unitMeta.outDenom}`] : []),
    "----------------------------------------",
  ];

  let totalCo2eTonTemplate: Dec = { n: 0n, s: 0 };
  let totalCo2eKgFull: Dec = { n: 0n, s: 0 };
  let biogenicCo2Kg: Dec | null = null;
  let biogenicCo2Ton: Dec | null = null;
  let hasMissingGas = false;

  const kpisHtml = gases
    .map((g) => {
      if (g.kgTj === null) {
        hasMissingGas = true;
        stepLines.push(`${g.gas}: 原表標記 ${g.raw ?? "NA"}，無法計算`);
        return `<div class="calc-kpi"><div class="calc-kpi-lbl">${chem(g.gas)} 排放係數</div><div class="calc-kpi-val">NA</div><div class="calc-kpi-unit">kg ${chem(g.gas)}/${chem(unitMeta.outDenom)}</div></div>`;
      }
      const kgTjDec = toDec(g.kgTj)!;
      const efFull = decMul(decMul(kgTjDec, toTjDec), lhvDec);
      const ef10 = decRound(efFull, 10);
      stepLines.push(
        `${g.gas} 係數：${g.kgTj} × ${unitMeta.toTJ} × ${state.calcCustomLhv} = ${decFmt(ef10, 10)} kg/${unitMeta.outDenom}`
      );
      let emHtml = "";
      if (hasAct && actUsed && actDecRaw) {
        const emKgFull = decMul(actDecRaw, efFull);
        const emTonFull = decDivPow10(emKgFull, 3);
        const emKgTpl = decMul(decRound(actDecRaw, 4), ef10);
        const emTonTpl = decRound(decDivPow10(emKgTpl, 3), 4);

        const shownKg = state.calcRoundMode === "template" ? emKgTpl : emKgFull;
        const shownTon = state.calcRoundMode === "template" ? emTonTpl : emTonFull;

        if (isBiogenic && g.gas === "CO2") {
          biogenicCo2Kg = shownKg;
          biogenicCo2Ton = shownTon;
          stepLines.push(
            `CO2 (生質單獨揭露)：${decFmt(shownKg, 4)} kg（${decFmt(shownTon, 4)} 公噸，不計入化石 CO2e 總量）`
          );
        } else {
          if (gwpMap) {
            const gwpD = toDec(gwpMap[g.gas])!;
            const co2eTonT = decRound(decMul(emTonTpl, gwpD), 4);
            const co2eKgF = decMul(emKgFull, gwpD);
            totalCo2eTonTemplate = decAdd(totalCo2eTonTemplate, co2eTonT);
            totalCo2eKgFull = decAdd(totalCo2eKgFull, co2eKgF);
            stepLines.push(
              `${g.gas} 排放量：${decFmt(shownKg, 4)} kg（${decFmt(shownTon, 4)} 公噸）｜× GWP ${gwpMap[g.gas]} = ${decFmt(state.calcRoundMode === "template" ? co2eTonT : decDivPow10(co2eKgF, 3), 4)} t CO2e`
            );
          } else {
            stepLines.push(`${g.gas} 排放量：${decFmt(shownKg, 4)} kg（${decFmt(shownTon, 4)} 公噸）`);
          }
        }
        emHtml = `<div style="margin-top:6px; padding-top:6px; border-top:1px dashed var(--border); font-size:0.8rem;">
          <div style="color:var(--text-muted);">排放量（${isBiogenic && g.gas === "CO2" ? "生質單獨揭露" : "小數 4 位"}）</div>
          <strong style="font-family:var(--font-mono); color:var(--accent);">${decFmt(shownKg, 4)} kg ${chem(g.gas)}</strong>
          <div style="font-size:0.72rem; color:var(--text-subtle); font-family:var(--font-mono);">${decFmt(shownTon, 4)} t ${chem(g.gas)}</div>
        </div>`;
      }
      return `<div class="calc-kpi"><div class="calc-kpi-lbl">${chem(g.gas)} 單位係數（10 位）</div><div class="calc-kpi-val" style="font-size:0.96rem;">${decFmt(ef10, 10)}</div><div class="calc-kpi-unit">kg ${chem(g.gas)} / ${chem(unitMeta.outDenom)}</div>${emHtml}</div>`;
    })
    .join("");

  let totalBanner = "";
  if (actInvalid) {
    totalBanner = `<div class="alert-banner alert-warn" style="margin-bottom:10px;">⚠️ 活動數據格式無效或為負值，已阻斷排放量計算（僅接受 ≥ 0 之有限實數）。</div>`;
  } else if (hasAct && gwpMap) {
    const fullTon = decDivPow10(totalCo2eKgFull, 3);
    const diffTon = decSub(totalCo2eTonTemplate, decRound(fullTon, 4));
    const displayTon = state.calcRoundMode === "template" ? decFmt(totalCo2eTonTemplate, 4) : decFmt(fullTon, 4);
    const scopeNote =
      state.calcSource === "mobile_co2"
        ? "（⚠️ 僅含 CO₂，未含 CH₄/N₂O，不可視為完整總排放量）"
        : state.calcSource === "mobile_nonco2"
        ? "（⚠️ 僅含 CH₄/N₂O，未含 CO₂）"
        : hasMissingGas
        ? "（⚠️ 含 NA 氣體，僅為已列氣體小計）"
        : "";
    totalBanner = `<div class="alert-banner alert-info" style="margin-bottom:10px;">
      <strong>合計 CO<sub>2</sub>e 排放量：</strong>
      <code style="font-size:1.05em;">${displayTon} t CO<sub>2</sub>e</code>
      （全精度：${decFmt(totalCo2eKgFull, 4)} kg CO<sub>2</sub>e；與${state.calcRoundMode === "template" ? "全精度末端舍入" : "清冊分段舍入"}差值：${decFmt(diffTon, 4)} t）${scopeNote}
      ${biogenicCo2Ton && biogenicCo2Kg ? `<div style="margin-top:4px;"><strong>生質 CO<sub>2</sub>（單獨揭露，未計入上方總量）：</strong><code>${decFmt(biogenicCo2Ton, 4)} t CO<sub>2</sub></code>（${decFmt(biogenicCo2Kg, 4)} kg）</div>` : ""}
    </div>`;
    stepLines.push("----------------------------------------");
    stepLines.push(`合計 CO2e（${state.calcRoundMode === "template" ? "清冊分段" : "全精度"}）：${displayTon} t CO2e`);
  }

  const ch4Warn =
    state.calcGwpMode === "ar5_moenv_30"
      ? `<div class="alert-banner alert-warn" style="margin-top:8px; font-size:0.76rem;">⚠️ 注意：您目前選擇了石化甲烷 GWP=30。依 114 年度環境部規則，<strong>燃料燃燒（固定／移動）應採 28</strong>，30 僅適用於化石燃料相關之製程或逸散排放源。</div>`
      : "";

  const fullText = stepLines.join("\n");
  out.innerHTML = `
    <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px;">
      <strong>${chem(item.name_zh)} — 試算結果</strong>
      <div style="display:flex; gap:6px; flex-wrap:wrap;">
        <span class="badge badge-cite">[C-MOENV-113] R${item.source_row}</span>
        ${
          officialLhv
            ? `<span class="badge badge-ok">[${esc(officialLhv.citation_id)}] 第 ${officialLhv.source_row} 點</span>`
            : legacy604
            ? `<span class="badge badge-legacy">⚠️ 6.0.4 舊版熱值（非最新）[C-EPA-604] R${legacy604.source_row}</span>`
            : `<span class="badge badge-warn">使用者自訂輸入熱值</span>`
        }
      </div>
    </div>
    ${namingWarn ? `<div class="alert-banner alert-warn" style="margin-top:8px; font-size:0.78rem;">${esc(namingWarn)}</div>` : ""}
    ${ch4Warn}
    <div style="margin-top:8px;">${officialSummary}</div>
    <div class="calc-kpis">${kpisHtml}</div>
    ${totalBanner}
    <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:6px;">
      <strong style="font-size:0.82rem;">完整展開算式與溯源</strong>
      <button class="btn btn-sm" id="btn-copy-calc" type="button">複製算式</button>
    </div>
    <div class="calc-steps">${chem(fullText)}</div>`;

  document.getElementById("btn-copy-calc")?.addEventListener("click", () => copyText(fullText, "已複製完整算式與引用"));
}

function renderLookup(): void {
  const isCalc = state.catTab === "calc";
  ($("lookup-toolbar") as HTMLElement).hidden = isCalc;
  ($("legend-strip") as HTMLElement).hidden = isCalc || state.catTab === "lhv114";
  renderSubfilters();

  switch (state.catTab) {
    case "stationary":
      renderStationary();
      break;
    case "mobile":
      renderMobile();
      break;
    case "process":
      renderProcess();
      break;
    case "fugitive":
      renderFugitive();
      break;
    case "lhv114":
      renderLhv114();
      break;
    case "calc":
      renderCalculator();
      break;
  }
}

function bindTableEvents(root: HTMLElement): void {
  root.querySelectorAll<HTMLButtonElement>("[data-copy]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      copyText(btn.dataset.copy ?? "");
    });
  });
  root.querySelectorAll<HTMLButtonElement>("[data-jump-calc]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const src = btn.dataset.jumpCalc as typeof state.calcSource;
      const id = btn.dataset.jumpId ?? "";
      if (src) state.calcSource = src;
      if (id) state.calcItemId = id;
      state.calcLhvMode = "auto";
      setCatTab("calc");
    });
  });
  root.querySelectorAll<HTMLTableRowElement>("tr[data-open-kind]").forEach((tr) => {
    tr.addEventListener("click", () => {
      const kind = tr.dataset.openKind ?? "";
      const id = tr.dataset.openId ?? "";
      openDrawer(kind, id);
    });
  });
}

function openDrawer(kind: string, id: string): void {
  const f = state.factors;
  if (!f) return;

  let title = "";
  let sub = "";
  let sheet = "";
  let rowStr = "";
  let cid = "C-MOENV-113";
  let ipcc = "";
  let notes: string[] = [];
  let extra: Array<{ label: string; value: string; cls?: string }> = [];

  if (kind === "stationary") {
    const x = f.stationary.items.find((i) => i.id === id);
    if (!x) return;
    title = x.name_zh;
    sub = (x.group_zh ? `${x.group_zh} · ` : "") + x.name_en;
    sheet = x.source_sheet;
    rowStr = `R${x.source_row}`;
    cid = x.citation_id;
    ipcc = x.ipcc_source;
    notes = x.notes;
    extra = [
      ...(x.naming_warning ? [{ label: "⚠️ 名稱辨識警示", value: x.naming_warning, cls: "badge-warn" }] : []),
      ...(x.is_biogenic ? [{ label: "生質燃料註記", value: "CO2 依適用制度單獨揭露（不計入化石範疇一總量），CH4/N2O 計入排放量", cls: "badge-neutral" }] : []),
      { label: "CO₂ 官方原值 (kg/TJ)", value: fmtNum(x.co2_kg_tj), cls: "badge-official" },
      { label: "CH₄ 官方原值 (kg/TJ)", value: fmtNum(x.ch4_kg_tj), cls: "badge-official" },
      { label: "N₂O 官方原值 (kg/TJ)", value: fmtNum(x.n2o_kg_tj), cls: "badge-official" },
      { label: "CO₂ 換算值 (kg/kcal，小數10位)", value: `${fmt10(x.co2_kg_kcal_ods)}（原表顯示 ${x.co2_kg_kcal_display}）`, cls: "badge-converted" },
      { label: "CH₄ 換算值 (kg/kcal，小數10位)", value: `${fmt10(x.ch4_kg_kcal_ods)}（原表顯示 ${x.ch4_kg_kcal_display}）`, cls: "badge-converted" },
      { label: "N₂O 換算值 (kg/kcal，小數10位)", value: `${fmt10(x.n2o_kg_kcal_ods)}（原表顯示 ${x.n2o_kg_kcal_display}）`, cls: "badge-converted" },
      ...findMatchingLhv604(x.name_zh, "固定源").map((h) => ({
        label: `6.0.4 舊版熱值`,
        value: `${h.fuel_zh}：${fmtNum(h.value)} ${h.unit}（非最新，${h.source_note_ref}，R${h.source_row}）`,
        cls: "badge-legacy",
      })),
    ];
  } else if (kind === "mobile_co2") {
    const x = f.mobile.co2_items.find((i) => i.id === id);
    if (!x) return;
    title = x.name_zh;
    sub = `移動燃燒 CO₂ · ${x.name_en}`;
    sheet = x.source_sheet;
    rowStr = `R${x.source_row}`;
    cid = x.citation_id;
    ipcc = x.ipcc_source;
    notes = x.notes;
    extra = [
      { label: "CO₂ 官方原值 (kg/TJ)", value: fmtNum(x.co2_kg_tj), cls: "badge-official" },
      { label: "CO₂ 換算值 (kg/kcal，小數10位)", value: `${fmt10(x.co2_kg_kcal_ods)}（原表顯示 ${x.co2_kg_kcal_display}）`, cls: "badge-converted" },
    ];
  } else if (kind === "mobile_nonco2") {
    const x = f.mobile.ch4_n2o_items.find((i) => i.id === id);
    if (!x) return;
    title = x.name_zh;
    sub = `移動燃燒 CH₄ / N₂O · ${x.name_en}`;
    sheet = x.source_sheet;
    rowStr = `R${x.source_row}`;
    cid = x.citation_id;
    ipcc = x.ipcc_source;
    notes = x.notes;
    extra = [
      { label: "CH₄ 官方原值 (kg/TJ)", value: x.ch4_kg_tj_raw, cls: "badge-official" },
      { label: "N₂O 官方原值 (kg/TJ)", value: x.n2o_kg_tj_raw, cls: "badge-official" },
      { label: "CH₄ 換算值 (kg/kcal，小數10位)", value: x.ch4_kg_kcal_ods !== null ? `${fmt10(x.ch4_kg_kcal_ods)}（原表顯示 ${x.ch4_kg_kcal_display}）` : x.ch4_kg_kcal_display, cls: "badge-converted" },
      { label: "N₂O 換算值 (kg/kcal，小數10位)", value: x.n2o_kg_kcal_ods !== null ? `${fmt10(x.n2o_kg_kcal_ods)}（原表顯示 ${x.n2o_kg_kcal_display}）` : x.n2o_kg_kcal_display, cls: "badge-converted" },
    ];
  } else if (kind === "process") {
    const x: ProcessItem | undefined = f.process.items.find((i) => i.id === id);
    if (!x) return;
    title = x.name_zh;
    sub = `${x.sub_category_label} · ${x.section_title} · ${x.table_title}`;
    sheet = x.source_sheet;
    rowStr = `R${x.source_row}${x.source_row_end ? `–R${x.source_row_end}` : ""}`;
    cid = x.citation_id;
    ipcc = x.ipcc_source;
    notes = x.notes;
    extra = [
      { label: "氣體", value: x.gas },
      { label: "官方公告值／公式", value: x.value_display, cls: "badge-official" },
      { label: "單位", value: x.unit },
      ...x.extra_fields,
    ];
  } else if (kind === "fugitive") {
    const x: FugitiveItem | undefined = f.fugitive.items.find((i) => i.id === id);
    if (!x) return;
    title = x.name_zh;
    sub = `${x.sub_category_label} · ${x.section_title}`;
    sheet = x.source_sheet;
    rowStr = `R${x.source_row}${x.source_row_end ? `–R${x.source_row_end}` : ""}`;
    cid = x.citation_id;
    ipcc = x.ipcc_source;
    notes = x.notes;
    extra = [
      { label: "氣體", value: x.gas },
      { label: "官方公告值", value: x.value_display, cls: "badge-official" },
      { label: "單位", value: x.unit },
      ...x.extra_fields,
    ];
  } else {
    return;
  }

  const cite = getCitation(cid);
  $("drawer-kicker").textContent = `[${cid}] ${sheet} · ${rowStr}`;
  $("drawer-title").innerHTML = chem(title);
  $("drawer-sub").innerHTML = chem(sub);

  const drawerFormulaHtml =
    kind === "stationary" || kind === "mobile_co2" || kind === "mobile_nonco2"
      ? `<div class="formula-banner" style="border:1px solid var(--info-border); border-radius:8px; margin-bottom:12px;">
          <span><strong>換算公式：</strong><code>kg/kcal = 原值(kg/TJ) × 4.1868×10<sup>-9</sup></code> ｜ <code>單位排放係數 = (kg/kcal) × 低位熱值</code></span>
        </div>`
      : "";

  $("drawer-body").innerHTML = `
    ${drawerFormulaHtml}
    <h3>數值與欄位明細</h3>
    <div class="kv-grid">
      ${extra
        .map(
          (e) =>
            `<div class="kv-k">${chem(e.label)}</div><div class="kv-v">${
              e.cls ? `<span class="badge ${e.cls}" style="white-space:normal;">${chem(e.value)}</span>` : chem(e.value)
            }</div>`
        )
        .join("")}
    </div>

    <h3>嚴格溯源資訊</h3>
    <div class="info-box">
      <div><strong>Citation ID：</strong><code>${esc(cid)}</code></div>
      <div><strong>原始工作表：</strong><code>${esc(sheet)}</code></div>
      <div><strong>原始列號：</strong><code>${esc(rowStr)}</code></div>
      <div><strong>IPCC 原始文獻：</strong>${esc(ipcc || "詳見下方註腳")}</div>
      ${
        cite
          ? `<div><strong>官方下載連結：</strong><a href="${esc(cite.official_url)}" target="_blank" rel="noopener noreferrer">${esc(cite.official_url)} ↗</a></div>`
          : ""
      }
    </div>

    ${
      notes.length
        ? `<h3>原表註腳</h3><ul class="bullet-list">${notes.map((n) => `<li>${chem(n)}</li>`).join("")}</ul>`
        : ""
    }
  `;

  ($("drawer-backdrop") as HTMLElement).hidden = false;
  const drawer = $("detail-drawer");
  drawer.classList.add("open");
  drawer.setAttribute("aria-hidden", "false");
}

function closeDrawer(): void {
  ($("drawer-backdrop") as HTMLElement).hidden = true;
  const drawer = $("detail-drawer");
  drawer.classList.remove("open");
  drawer.setAttribute("aria-hidden", "true");
}

function csvCell(v: unknown): string {
  let s = String(v ?? "");
  // 防止 Excel/ODS 公式注入（CSV Injection）
  if (/^[=+\-@\t\r]/.test(s)) {
    s = "'" + s;
  }
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

function exportCurrentCsv(): void {
  const f = state.factors;
  if (!f) return;
  let headers: string[] = [];
  let rows: string[][] = [];
  let fname = `moenv_113_${state.catTab}.csv`;

  if (state.catTab === "stationary") {
    headers = ["父群組", "燃料中文名", "英文名", "是否生質", "CO2(kg/TJ)", "CH4(kg/TJ)", "N2O(kg/TJ)", "CO2(kg/kcal,10位)", "資料性質", "source_sheet", "source_row", "citation_id"];
    rows = f.stationary.items
      .filter((x) => matchesQuery(state.query, x.name_zh, x.name_en, x.group_zh, x.group_en))
      .map((x) => [x.group_zh, x.name_zh, x.name_en, x.is_biogenic ? "是(生質)" : "否", String(x.co2_kg_tj), String(x.ch4_kg_tj ?? ""), String(x.n2o_kg_tj ?? ""), fmt10(x.co2_kg_kcal_ods), "official_value", x.source_sheet, String(x.source_row), x.citation_id]);
  } else if (state.catTab === "mobile") {
    headers = ["表別", "燃料/技術中文名", "英文名", "CO2(kg/TJ)", "CH4(kg/TJ)", "N2O(kg/TJ)", "source_sheet", "source_row", "citation_id"];
    const cRows = f.mobile.co2_items
      .filter((x) => matchesQuery(state.query, x.name_zh, x.name_en))
      .map((x) => ["CO2", x.name_zh, x.name_en, String(x.co2_kg_tj ?? ""), "", "", x.source_sheet, String(x.source_row), x.citation_id]);
    const nRows = f.mobile.ch4_n2o_items
      .filter((x) => matchesQuery(state.query, x.name_zh, x.name_en))
      .map((x) => ["CH4/N2O", x.name_zh, x.name_en, "", x.ch4_kg_tj_raw, x.n2o_kg_tj_raw, x.source_sheet, String(x.source_row), x.citation_id]);
    rows = [...cRows, ...nRows];
  } else if (state.catTab === "process") {
    headers = ["子分類", "章節", "表名", "項目中文名", "英文名", "氣體", "官方值/公式", "單位", "source_sheet", "source_row", "citation_id"];
    rows = f.process.items
      .filter((x) => (state.procSub === "all" || x.sub_category === state.procSub) && matchesQuery(state.query, x.name_zh, x.name_en, x.section_title, x.value_display))
      .map((x) => [x.sub_category_label, x.section_title, x.table_title, x.name_zh, x.name_en, x.gas, x.value_display, x.unit, x.source_sheet, String(x.source_row), x.citation_id]);
  } else if (state.catTab === "fugitive") {
    headers = ["子分類", "表別", "項目名稱", "氣體", "官方值", "單位", "source_sheet", "source_row", "citation_id"];
    rows = f.fugitive.items
      .filter((x) => (state.fugSub === "all" || x.sub_category === state.fugSub) && matchesQuery(state.query, x.name_zh, x.section_title, x.value_display))
      .map((x) => [x.sub_category_label, x.section_title, x.name_zh, x.gas, x.value_display, x.unit, x.source_sheet, String(x.source_row), x.citation_id]);
  } else if (state.catTab === "lhv114" && state.lhv?.status === "verified") {
    headers = ["項次", "燃料中文名", "英文名", "低位熱值(LHV)", "高位熱值(HHV)", "單位", "source_sheet", "source_row", "citation_id"];
    rows = state.lhv.items.map((x) => [
      `第 ${x.source_row} 點`,
      x.fuel_zh,
      x.fuel_en ?? "",
      String(x.lhv ?? ""),
      String(x.hhv ?? ""),
      x.unit,
      x.source_sheet,
      String(x.source_row),
      x.citation_id,
    ]);
  } else {
    showToast("目前分頁無可匯出之資料列");
    return;
  }

  const csv = "\uFEFF" + [headers, ...rows].map((r) => r.map(csvCell).join(",")).join("\r\n");
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fname;
  a.click();
  URL.revokeObjectURL(url);
  showToast(`已匯出 ${rows.length} 筆至 ${fname}`);
}

function renderGuide(): void {
  const f = state.factors;
  if (!f) return;
  $("guide-notice-title").textContent = f.notice.title;
  $("guide-legal-basis").textContent = f.notice.legal_basis;
  $("guide-doc-no").textContent = f.notice.doc_number;
  $("guide-announcement-list").innerHTML = f.notice.announcement_lines.map((ln) => `<li>${esc(ln)}</li>`).join("");

  const elecSum = document.getElementById("guide-elec-summary");
  if (elecSum && state.elec?.status === "verified") {
    elecSum.innerHTML =
      `<strong>114 年度電力排碳係數</strong> <span class="badge badge-warn">[C-MOEA-ELEC-114 / C-MOENV-ELEC-114]</span>：` +
      `產業 <code>0.466</code> 公斤 CO<sub>2</sub>e/度（<strong>限法定應盤查登錄事業之公用售電業外購電力適用</strong>；表燈營業／低壓／高壓／特高壓）、整體平均 <code>0.467</code>（電業管制機關管理依據）、民生住宅 <code>0.471</code>（能源署 115/6/2 公布，盤查系統 115/6/17 調整）。`;
  }

  $("guide-schedules-tbody").innerHTML = f.notice.schedules
    .map(
      (s) => `
    <tr>
      <td>${esc(s.group)}</td>
      <td><strong>${esc(s.name)}</strong></td>
      <td class="td-en">${esc(s.ipcc_source)}</td>
      <td class="td-num">R${s.source_row}</td>
    </tr>`
    )
    .join("");

  $("guide-citations-list").innerHTML = state.citations
    .map((c) => {
      const statusBadge =
        c.verification_status === "verified_local_file"
          ? `<span class="badge badge-ok">已驗證本地官方檔</span>`
          : c.verification_status === "verified_text_no_attachment"
          ? `<span class="badge badge-ok">官方本文已擷取（無附件）</span>`
          : c.verification_status === "verified_text_attachment_pending"
          ? `<span class="badge badge-warn">官方本文已擷取（附件待補）</span>`
          : c.verification_status === "verified_official_screenshot"
          ? `<span class="badge badge-ok">已存證官網公告截圖</span>`
          : c.verification_status === "verified_legacy_reference"
          ? `<span class="badge badge-legacy">舊版參考（非最新）</span>`
          : c.verification_status === "verified_local_file_optional"
          ? `<span class="badge badge-neutral">選配檔已就位</span>`
          : `<span class="badge badge-warn">待補官方原始檔</span>`;
      return `
      <div class="cite-card">
        <div class="cite-card-head">
          <strong><code>[${esc(c.citation_id)}]</code> ${esc(c.title)}</strong>
          ${statusBadge}
        </div>
        <div class="muted">發布機關：${esc(c.publisher)} ｜ 版本日期：${esc(c.version_date)}</div>
        <div class="muted">定位：${esc(c.locator)}</div>
        <div class="cite-quote">${esc(c.standard_citation_zh)}</div>
        <div style="display:flex; gap:10px; align-items:center; flex-wrap:wrap;">
          <button class="btn btn-sm" data-copy-cite="${esc(c.standard_citation_zh)}" type="button">一鍵複製引用句</button>
          <a href="${esc(c.official_url)}" target="_blank" rel="noopener noreferrer">官方連結 ↗</a>
        </div>
      </div>`;
    })
    .join("");

  $("guide-citations-list")
    .querySelectorAll<HTMLButtonElement>("[data-copy-cite]")
    .forEach((b) => b.addEventListener("click", () => copyText(b.dataset.copyCite ?? "", "已複製標準中文引用句")));
}

function initTheme(): void {
  const saved = window.localStorage.getItem("ef-theme");
  if (saved === "dark") document.documentElement.setAttribute("data-theme", "dark");
  const btn = $("theme-toggle");
  const sync = (): void => {
    const dark = document.documentElement.getAttribute("data-theme") === "dark";
    btn.textContent = dark ? "☀️ 淺色" : "🌙 深色";
  };
  sync();
  btn.addEventListener("click", () => {
    const dark = document.documentElement.getAttribute("data-theme") === "dark";
    document.documentElement.setAttribute("data-theme", dark ? "light" : "dark");
    window.localStorage.setItem("ef-theme", dark ? "light" : "dark");
    sync();
  });
}

function syncHeaderHeight(): void {
  const hdr = document.getElementById("site-header");
  if (!hdr) return;
  const update = (): void => {
    document.documentElement.style.setProperty("--header-h", `${Math.ceil(hdr.getBoundingClientRect().height)}px`);
  };
  update();
  if (typeof ResizeObserver !== "undefined") {
    new ResizeObserver(update).observe(hdr);
  }
  window.addEventListener("resize", update);
}

async function boot(): Promise<void> {
  initTheme();
  syncHeaderHeight();

  // 主分頁切換
  document.querySelectorAll<HTMLButtonElement>(".tab-btn").forEach((b) => {
    b.addEventListener("click", () => setMainTab((b.dataset.tab as MainTab) ?? "lookup"));
  });
  $("atlas-card-link").addEventListener("click", (e) => {
    e.preventDefault();
    setMainTab("guide");
  });

  // 分類頁籤切換
  document.querySelectorAll<HTMLButtonElement>(".cat-btn").forEach((b) => {
    b.addEventListener("click", () => setCatTab((b.dataset.cat as CategoryTab) ?? "stationary"));
  });

  // 搜尋 debounce 150ms
  let searchTimer: number | undefined;
  ($("search-input") as HTMLInputElement).addEventListener("input", (e) => {
    const val = (e.target as HTMLInputElement).value.trim();
    if (searchTimer) window.clearTimeout(searchTimer);
    searchTimer = window.setTimeout(() => {
      state.query = val;
      renderLookup();
    }, 150);
  });

  $("btn-export-csv").addEventListener("click", exportCurrentCsv);
  $("drawer-close").addEventListener("click", closeDrawer);
  $("drawer-backdrop").addEventListener("click", closeDrawer);
  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeDrawer();
  });

  // 獨立 GWP 工具箱連結插槽
  const gwpUrl = document.body.dataset.gwpToolboxUrl?.trim();
  if (gwpUrl) {
    $("gwp-link-action").innerHTML = `<a href="${esc(gwpUrl)}" target="_blank" rel="noopener noreferrer">開啟獨立 GWP 工具箱 ↗</a>`;
  }

  // 初始路由
  if (window.location.pathname.endsWith("/guide") || window.location.hash === "#guide") {
    setMainTab("guide", false);
  }

  try {
    const [fRes, cRes, lRes, eRes, l604Res] = await Promise.all([
      fetch("./data/factors_113.json"),
      fetch("./data/citations.json"),
      fetch("./data/lhv_114.json"),
      fetch("./data/electricity_114.json"),
      fetch("./data/lhv_604_legacy.json"),
    ]);
    if (!fRes.ok || !cRes.ok || !lRes.ok || !eRes.ok || !l604Res.ok) {
      throw new Error(`資料載入失敗 (${fRes.status}/${cRes.status}/${lRes.status}/${eRes.status}/${l604Res.status})`);
    }
    state.factors = (await fRes.json()) as Factors113Data;
    state.citations = (await cRes.json()) as Citation[];
    state.lhv = (await lRes.json()) as Lhv114Data;
    state.elec = (await eRes.json()) as Electricity114Data;
    state.lhv604 = (await l604Res.json()) as Lhv604Data;

    const f = state.factors;
    const total =
      f.stationary.items.length +
      f.mobile.co2_items.length +
      f.mobile.ch4_n2o_items.length +
      f.process.items.length +
      f.fugitive.items.length;
    $("hdr-total").textContent = String(total);
    $("hdr-stat").textContent = String(f.stationary.items.length);
    $("hdr-mob").textContent = String(f.mobile.co2_items.length + f.mobile.ch4_n2o_items.length);
    $("hdr-proc").textContent = String(f.process.items.length);
    $("hdr-fug").textContent = String(f.fugitive.items.length);
    $("gwp-count").textContent = String(f.gwp_summary.species_count);
    const atlasGwp = document.getElementById("atlas-gwp-num");
    if (atlasGwp) atlasGwp.textContent = String(f.gwp_summary.species_count);
    const gwpBd = document.getElementById("gwp-breakdown");
    if (gwpBd) {
      gwpBd.textContent = `（含甲烷／石化甲烷 ${f.gwp_summary.ch4_rows ?? 2} 列、${f.gwp_summary.qualitative_lt1_count ?? 16} 列 <1 定性，排除 ${f.gwp_summary.group_headers ?? 2} 列分組標題）`;
    }
    $("footer-meta").textContent = `資料來源：[C-MOENV-113] 環部授氣字第1139101231號 · SHA-256 ${f.meta.source_sha256}`;

    const banner = $("lhv-missing-banner");
    if (state.lhv.status !== "verified") {
      banner.hidden = false;
      banner.innerHTML = `<strong>114 年熱值官方來源尚未匯入：</strong> ${esc(state.lhv.message)} <a href="https://ghgregistry.moenv.gov.tw/epa_ghg/News/NewsCont.aspx?Type_ID=1&Record_ID=3268" target="_blank" rel="noopener noreferrer">前往環境部公告頁（Record_ID=3268）↗</a>`;
    } else {
      banner.hidden = true;
      banner.innerHTML = "";
      const pill = $("hdr-lhv-pill");
      pill.classList.remove("pill-warn");
      pill.style.background = "var(--ok-bg)";
      pill.style.borderColor = "var(--ok-border)";
      pill.style.color = "var(--ok-text)";
      pill.innerHTML = `114 熱值 <strong>${state.lhv.items.length}</strong> 筆`;
      ($("lhv-tab-dot") as HTMLElement).hidden = true;
    }

    if (state.elec?.status === "verified") {
      const ep = $("hdr-elec-pill");
      ep.classList.remove("pill-warn");
      ep.style.background = "var(--ok-bg)";
      ep.style.borderColor = "var(--ok-border)";
      ep.style.color = "var(--ok-text)";
      const ind = state.elec.items.find((x) => x.is_primary_for_inventory);
      ep.innerHTML = `114 電力(產業) <strong>${ind ? ind.value.toFixed(3) : "—"}</strong>`;
    }

    renderGuide();
    renderLookup();
  } catch (err) {
    $("lookup-content").innerHTML = `<div class="empty-state">無法載入資料檔：${esc(err)}。請透過 HTTP 靜態伺服器（如 <code>npm run preview</code>）開啟，勿直接以 <code>file://</code> 開啟。</div>`;
  }
}

void boot();
