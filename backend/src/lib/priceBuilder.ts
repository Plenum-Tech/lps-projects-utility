import type ExcelJS from "exceljs";

// ---------------------------------------------------------------------------
// Price builder workbook (.xlsx) → the hours agreed with the client.
//
// The agreement sheet(s) of a price builder ("RC 123" in "Fitness First Price Builder.xlsx")
// look like this:
//   row 1   Item | Details | Number of Hours … | Agency Markup | Final Price
//   row 2                    one role per column (Program Director, Designer …)
//   row 3                    the role's rate per hour (AED)
//   row 4+  one line per item, with the hours of each role; a totals row without an item ends it
// A sheet is an agreement sheet when its A1 is "Item" and row 1 has "Number of Hours" (the
// "Building Blocks" catalogue starts with "Code" and is not read).
//
// Hours are read from the cells themselves (formula results are not trusted: totals rows in
// these workbooks often carry #REF!). Planned hours = every hour of every item line.
// ---------------------------------------------------------------------------

export interface PriceBuilderRole {
  role: string;
  /** AED per hour, from row 3 (0 = not given). */
  rate: number;
  hours: number;
}

export interface PriceBuilderItem {
  sheet: string;
  item: string;
  details: string;
  hours: number;
}

export interface PriceBuilderResult {
  sheets: string[];
  totalHours: number;
  /** Σ hours × the role's rate, before the agency markup. */
  value: number;
  /** value ÷ hours: the average agreed rate per hour (null when no rates). */
  blendedRate: number | null;
  roles: PriceBuilderRole[];
  items: PriceBuilderItem[];
}

const tidy = (s: string) => s.replace(/\s+/g, " ").trim();

function text(value: ExcelJS.CellValue): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "object" && !(value instanceof Date)) {
    const v = value as { result?: unknown; text?: unknown; richText?: Array<{ text: string }> };
    if (v.richText) return tidy(v.richText.map((t) => t.text).join(""));
    if (v.text != null) return tidy(String(v.text));
    if (v.result != null && typeof v.result !== "object") return tidy(String(v.result));
    return "";
  }
  return tidy(String(value));
}

/** A number typed in the cell (a formula's result only when it is a number). */
function number(value: ExcelJS.CellValue): number {
  if (typeof value === "number") return Number.isFinite(value) ? value : 0;
  if (value && typeof value === "object" && !(value instanceof Date)) {
    const r = (value as { result?: unknown }).result;
    return typeof r === "number" && Number.isFinite(r) ? r : 0;
  }
  if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) return Number(value);
  return 0;
}

const round1 = (n: number) => Math.round(n * 10) / 10;

/** The agreed hours in a price builder workbook; null when no agreement sheet was found. */
export function readPriceBuilder(wb: ExcelJS.Workbook): PriceBuilderResult | null {
  const roles = new Map<string, PriceBuilderRole>();
  const items: PriceBuilderItem[] = [];
  const sheets: string[] = [];

  for (const ws of wb.worksheets) {
    if (ws.state === "veryHidden") continue;
    const head = ws.getRow(1);
    if (!/^item$/i.test(text(head.getCell(1).value))) continue;
    let first = 0;
    let end = 0;
    for (let c = 1; c <= Math.min(ws.columnCount, 80); c++) {
      const t = text(head.getCell(c).value);
      if (!first && /number of hours/i.test(t)) first = c;
      else if (first && !end && /markup|final price/i.test(t)) end = c;
    }
    if (!first) continue;
    if (!end) end = Math.min(ws.columnCount, 80) + 1;

    // Role columns: a name in row 2 (the rate in row 3).
    const columns: Array<{ col: number; role: string; rate: number }> = [];
    for (let c = first; c < end; c++) {
      const role = text(ws.getRow(2).getCell(c).value);
      if (role) columns.push({ col: c, role, rate: number(ws.getRow(3).getCell(c).value) });
    }
    if (!columns.length) continue;

    let found = 0;
    for (let r = 4; r <= Math.min(ws.rowCount, 400); r++) {
      const row = ws.getRow(r);
      const item = text(row.getCell(1).value);
      if (!item) continue; // totals rows and spacers carry no item
      let hours = 0;
      for (const c of columns) {
        const h = number(row.getCell(c.col).value);
        if (h <= 0) continue;
        hours += h;
        const key = c.role.toLowerCase();
        const acc = roles.get(key) ?? roles.set(key, { role: c.role, rate: c.rate, hours: 0 }).get(key)!;
        acc.hours += h;
        if (!acc.rate && c.rate) acc.rate = c.rate;
      }
      items.push({ sheet: ws.name, item: item.slice(0, 200), details: text(row.getCell(2).value).slice(0, 300), hours: round1(hours) });
      found++;
    }
    if (found) sheets.push(ws.name);
  }

  if (!sheets.length) return null;
  const list = [...roles.values()].map((r) => ({ ...r, hours: round1(r.hours) })).sort((a, b) => b.hours - a.hours);
  const totalHours = round1(list.reduce((n, r) => n + r.hours, 0));
  const rated = list.filter((r) => r.rate > 0);
  const ratedHours = rated.reduce((n, r) => n + r.hours, 0);
  const value = Math.round(rated.reduce((n, r) => n + r.hours * r.rate, 0));
  return {
    sheets,
    totalHours,
    value,
    blendedRate: ratedHours > 0 ? Math.round((value / ratedHours) * 100) / 100 : null,
    roles: list,
    items: items.slice(0, 200),
  };
}
