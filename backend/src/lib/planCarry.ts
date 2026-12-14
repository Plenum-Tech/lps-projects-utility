import { latestPlan, ManpowerPlan, type IManpowerRow } from "../models/ManpowerPlan.js";
import { logActivity } from "./activityLog.js";
import { nextMonth } from "./monthMigration.js";
import { currentAppMonth } from "./projectExpiry.js";

// ---------------------------------------------------------------------------
// The manpower plan carries over by itself. The current month and the next one
// get their plan as a copy of the month before's latest approved version, as it
// is (every line, the same people), approved at once — made the first time the
// month is opened (Brands, a brand's page, the Manpower plan) and by the monthly
// job on the 1st.
// The copy keeps following its source: while nobody has changed the month's plan
// by hand (every version of it is a carried copy), a newer approved version of
// the month before is copied again. The first change made in the month itself
// (any save, import, approval request) ends that: the month is then its own plan.
// ---------------------------------------------------------------------------

const CHECK_EVERY_MS = 15_000;
const lastCheck = new Map<string, number>();
const running = new Map<string, Promise<CarryResult | null>>();

export interface CarryResult {
  month: string;
  from: string;
  fromVersion: number;
  version: number;
  lines: number;
}

function previousMonth(month: string): string {
  const [y, m] = month.split("-").map(Number);
  const d = new Date(Date.UTC(y!, m! - 2, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

async function carry(month: string): Promise<CarryResult | null> {
  const versions = await ManpowerPlan.find({ month }).sort({ version: -1 }).select("version carriedFrom").lean<Array<{ version: number; carriedFrom?: { month?: string; version?: number } | null }>>();
  // Changed by hand in the month itself: left alone from then on.
  if (versions.some((v) => !v.carriedFrom?.month)) return null;
  const from = previousMonth(month);
  const source = await latestPlan(from);
  if (!source) return null;
  const last = versions[0] ?? null;
  if (last && last.carriedFrom!.month === from && (last.carriedFrom!.version ?? 0) >= source.version) return null;

  const { jobActor } = await import("./retainers.js");
  const actor = await jobActor();
  if (!actor) return null;
  // The copy's brand lines carry the brands' current names.
  const { nameLinesAfterBrands } = await import("./manpowerLineNames.js");
  const rows = await nameLinesAfterBrands(source.toObject().rows as IManpowerRow[], []);
  const before = last ? (((await latestPlan(month))?.toObject().rows ?? []) as IManpowerRow[]) : [];
  const version = (last?.version ?? 0) + 1;
  try {
    await ManpowerPlan.create({
      month,
      version,
      rows,
      note: `Copied automatically from ${from} version ${source.version} (follows it until this month is changed)`,
      maxProjectsPerPerson: source.maxProjectsPerPerson,
      source: "copy",
      status: "approved",
      createdBy: actor._id,
      carriedFrom: { month: from, version: source.version },
    });
  } catch (err) {
    // Two requests at the same moment: the other one made the copy.
    if ((err as { code?: number }).code === 11000) return null;
    throw err;
  }
  // The month's projects (if it has any yet) follow the plan, quietly.
  if (last) {
    const { syncPlanToProjects } = await import("../controllers/manpower.js");
    await syncPlanToProjects(month, before, rows, actor, undefined, { notify: false });
  }
  logActivity({
    action: "settings_updated",
    actor,
    targetType: "manpower_plan",
    targetName: `Manpower plan ${month} v${version}`,
    details: { month, version, rows: rows.length, source: "copy", from: `${from} v${source.version}`, via: "plan_carry", status: "approved" },
  });
  return { month, from, fromVersion: source.version, version, lines: rows.length };
}

/**
 * Makes sure `month` has its carried-over plan (see above). Only for the current month and the
 * next one; cheap to call on every read (checked at most every few seconds per month). Never throws.
 */
export async function carryPlanForward(month: string, options: { force?: boolean } = {}): Promise<CarryResult | null> {
  try {
    const current = currentAppMonth();
    if (month !== current && month !== nextMonth(current)) return null;
    const now = Date.now();
    if (!options.force && now - (lastCheck.get(month) ?? 0) < CHECK_EVERY_MS) return running.get(month) ?? null;
    lastCheck.set(month, now);
    // Next month copies this month's plan, so this month is carried first (when it has no plan of its own yet).
    const run = (month === current ? carry(month) : carry(current).then(() => carry(month))).finally(() => running.delete(month));
    running.set(month, run);
    return await run;
  } catch (err) {
    console.error("[plan-carry]", month, err instanceof Error ? err.message : err);
    return null;
  }
}
