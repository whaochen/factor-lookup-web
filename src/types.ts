export interface Citation {
  citation_id: string;
  title: string;
  publisher: string;
  version_date: string;
  locator: string;
  official_url: string;
  local_file: string | null;
  sha256: string | null;
  verification_status: string;
  standard_citation_zh: string;
}

export interface NoticeSchedule {
  group: string;
  name: string;
  ipcc_source: string;
  source_sheet: string;
  source_row: number;
  citation_id: string;
}

export interface NoticeData {
  title: string;
  doc_number: string;
  legal_basis: string;
  announcement_lines: string[];
  schedules: NoticeSchedule[];
  source_sheet: string;
  source_row_range: string;
  citation_id: string;
}

export interface StationaryItem {
  id: string;
  canonical_fuel_id?: string;
  group_zh: string;
  group_en: string;
  name_zh: string;
  name_en: string;
  is_biogenic?: boolean;
  naming_warning?: string | null;
  value_type?: string;
  co2_kg_tj: number;
  ch4_kg_tj: number | null;
  n2o_kg_tj: number | null;
  co2_kg_kcal_ods: number | null;
  ch4_kg_kcal_ods: number | null;
  n2o_kg_kcal_ods: number | null;
  co2_kg_kcal_display: string;
  ch4_kg_kcal_display: string;
  n2o_kg_kcal_display: string;
  lhv_114_status: string;
  source_sheet: string;
  source_row: number;
  ipcc_source: string;
  notes: string[];
  citation_id: string;
}

export interface MobileCo2Item {
  id: string;
  name_zh: string;
  name_en: string;
  co2_kg_tj: number | null;
  co2_kg_kcal_ods: number | null;
  co2_kg_kcal_display: string;
  lhv_114_status: string;
  source_sheet: string;
  source_row: number;
  ipcc_source: string;
  notes: string[];
  citation_id: string;
}

export interface MobileNonCo2Item {
  id: string;
  name_zh: string;
  name_en: string;
  ch4_kg_tj: number | null;
  n2o_kg_tj: number | null;
  ch4_kg_tj_raw: string;
  n2o_kg_tj_raw: string;
  ch4_kg_kcal_ods: number | null;
  n2o_kg_kcal_ods: number | null;
  ch4_kg_kcal_display: string;
  n2o_kg_kcal_display: string;
  lhv_114_status: string;
  source_sheet: string;
  source_row: number;
  ipcc_source: string;
  notes: string[];
  citation_id: string;
}

export interface ExtraField {
  label: string;
  value: string;
}

export interface ProcessItem {
  id: string;
  sub_category: "non_metal" | "chemical" | "metal" | "non_energy" | "electronics";
  sub_category_label: string;
  section_title: string;
  table_title: string;
  name_zh: string;
  name_en: string;
  gas: string;
  value_display: string;
  unit: string;
  extra_fields: ExtraField[];
  notes: string[];
  ipcc_source: string;
  source_sheet: string;
  source_row: number;
  source_row_end: number | null;
  citation_id: string;
}

export interface ElectronicsMatrixRow {
  group: string;
  label: string;
  values: string[];
  source_row: number;
}

export interface ElectronicsMatrix {
  id: string;
  title: string;
  headers: string[];
  rows: ElectronicsMatrixRow[];
  notes: string[];
  ipcc_source: string;
  source_sheet: string;
  source_row_start: number;
  source_row_end: number;
  citation_id: string;
}

export interface FugitiveItem {
  id: string;
  sub_category:
    | "domestic_wastewater"
    | "industrial_wastewater"
    | "refrigeration_ac"
    | "solid_waste_landfill"
    | "solid_waste_bio";
  sub_category_label: string;
  section_title: string;
  name_zh: string;
  name_en: string;
  gas: string;
  value_display: string;
  unit: string;
  extra_fields: ExtraField[];
  notes: string[];
  ipcc_source: string;
  source_sheet: string;
  source_row: number;
  source_row_end: number | null;
  citation_id: string;
}

export interface Factors113Data {
  meta: {
    extracted_at: string;
    source_file: string;
    source_sha256: string;
    kcal_to_tj: number;
    citation_id: string;
    sheet_names: string[];
  };
  notice: NoticeData;
  stationary: {
    legend: string[];
    footnotes: string[];
    header_formula_raw: string;
    items: StationaryItem[];
  };
  mobile: {
    legend: string[];
    co2_footnotes: string[];
    ch4_n2o_footnotes: string[];
    co2_items: MobileCo2Item[];
    ch4_n2o_items: MobileNonCo2Item[];
  };
  process: {
    items: ProcessItem[];
    electronics_matrices: ElectronicsMatrix[];
    counts: Record<string, number>;
  };
  fugitive: {
    items: FugitiveItem[];
  };
  gwp_summary: {
    sheet: string;
    title: string;
    species_count: number;
    distinct_formulas?: number;
    group_headers?: number;
    ch4_rows?: number;
    qualitative_lt1_count?: number;
    footnotes_count?: number;
    row_range?: string;
    ipcc_source: string;
    note: string;
    citation_id: string;
  };
}

export interface Lhv114Item {
  id: string;
  fuel_zh: string;
  fuel_en?: string;
  label?: string;
  matched_fuels?: string[];
  lhv: number | null;
  hhv: number | null;
  unit: string;
  note?: string;
  source_sheet: string;
  source_row: number;
  citation_id: string;
}

export interface Lhv114Data {
  status: "missing_official_file" | "pending_parser" | "verified";
  source_state?: "verified_attachment" | "verified_text_no_attachment" | "pending_verification" | "missing_source";
  extracted_at: string;
  citation_id: string;
  official_url: string;
  local_file: string | null;
  sha256?: string | null;
  title?: string;
  published_date?: string | null;
  source_org?: string;
  preamble?: string;
  message: string;
  items: Lhv114Item[];
}

export interface Electricity114Item {
  id: string;
  category: string;
  value: number;
  unit: string;
  applicable_to: string;
  is_primary_for_inventory: boolean;
  source_sheet: string;
  source_row: number;
  citation_id: string;
}

export interface Electricity114Data {
  status: "missing_official_file" | "verified";
  source_state?: "verified_attachment" | "verified_text_attachment_pending" | "missing_source";
  extracted_at?: string;
  citation_id?: string;
  title?: string;
  published_date?: string;
  moea_published_date?: string;
  source_org?: string;
  official_url?: string;
  local_file?: string;
  sha256?: string;
  transition_note?: string;
  attachment_note?: string;
  items: Electricity114Item[];
}

export interface Lhv604Item {
  id: string;
  emission_form: string;
  category: string;
  fuel_zh: string;
  ipcc_name: string;
  matched_fuels_113: string[];
  value: number;
  unit: string;
  unit_raw: string;
  unit_anomaly_note?: string | null;
  source_note_ref: string;
  updated_year: string;
  is_legacy: boolean;
  source_sheet: string;
  source_row: number;
  citation_id: string;
}

export interface Lhv604Data {
  status: "not_present" | "verified_legacy";
  extracted_at?: string;
  citation_id?: string;
  version?: string;
  local_file?: string;
  sha256?: string;
  warning?: string;
  notes: string[];
  items: Lhv604Item[];
}

export type MainTab = "lookup" | "guide";
export type CategoryTab = "stationary" | "mobile" | "process" | "fugitive" | "lhv114" | "calc";
