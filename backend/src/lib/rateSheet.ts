import type ExcelJS from "exceljs";

// ---------------------------------------------------------------------------
// Rates per hour workbook (.xlsx) → one rate per person.
//
// Any sheet with a header row (in its first 15 rows) that has a rate column ("Rate",
// "Rate per hour", "Hourly rate", "Cost per hour") and a person column ("Email" and / or
// "Name" / "Employee" / "Person" / "Staff"). One line per person under it. People are matched
// by email first, else by their full name.
// ---------------------------------------------------------------------------

export interface RateSheetRow {
  sheet: string;
  row: number;
  name: string;
  email: string;
  /** null = the rate cell is not a number from 0 to 100,000. */
  rate: number | null;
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

/** "AED 350", "350.00", 350 → 350; anything else → null. */
function rateOf(value: ExcelJS.CellValue): number | null {
  const raw = typeof value === "number" ? value : Number(text(value).replace(/[^0-9.\-]/g, "") || NaN);
  if (!Number.isFinite(raw) || raw < 0 || raw > 100000) return null;
  return Math.round(raw * 100) / 100;
}

const RATE = /hourly|rate|cost\s*(per|\/)\s*h/i;
const EMAIL = /e-?mail/i;
const NAME = /name|employee|person|staff|resource/i;

/** The rate lines of a workbook; null when no sheet has a person column and a rate column. */
export function readRateSheet(wb: ExcelJS.Workbook): RateSheetRow[] | null {
  const out: RateSheetRow[] = [];
  let found = false;
  for (const ws of wb.worksheets) {
    if (ws.state === "veryHidden") continue;
    const width = Math.min(ws.columnCount, 60);
    for (let r = 1; r <= Math.min(ws.rowCount, 15); r++) {
      const head = ws.getRow(r);
      let rateCol = 0;
      let emailCol = 0;
      let nameCol = 0;
      for (let c = 1; c <= width; c++) {
        const t = text(head.getCell(c).value);
        if (!t || t.length > 40) continue;
        if (!emailCol && EMAIL.test(t)) emailCol = c;
        else if (!rateCol && RATE.test(t)) rateCol = c;
        else if (!nameCol && NAME.test(t) && !/id|code|no\.?$|number/i.test(t)) nameCol = c;
      }
      if (!rateCol || (!emailCol && !nameCol)) continue;
      found = true;
      for (let i = r + 1; i <= Math.min(ws.rowCount, 2000); i++) {
        const row = ws.getRow(i);
        const name = nameCol ? text(row.getCell(nameCol).value).slice(0, 120) : "";
        const email = emailCol ? text(row.getCell(emailCol).value).toLowerCase().slice(0, 200) : "";
        if (!name && !email) continue;
        const cell = row.getCell(rateCol).value;
        if (text(cell) === "") continue; // no rate given for this person
        out.push({ sheet: ws.name, row: i, name, email, rate: rateOf(cell) });
      }
      break;
    }
  }
  return found ? out : null;
}
