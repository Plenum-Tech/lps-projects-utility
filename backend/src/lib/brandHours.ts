import mongoose from "mongoose";
import { Project } from "../models/Project.js";
import { TimeLog } from "../models/TimeLog.js";

// ---------------------------------------------------------------------------
// Brand hours (Nov 2026): a brand has one estimate of hours per month (Brand.estimatedHours,
// entered by Nazeer, the traffic managers and leadership). Tasks carry no estimate of their own
// any more: every hour logged on the brand — on tasks of its projects (archived ones too) or as
// brand time — is counted against the brand's estimate.
// ---------------------------------------------------------------------------

export const monthStartOf = (month: string) => new Date(`${month}-01T00:00:00.000Z`);
export const nextMonthStartOf = (month: string) => {
  const [y, m] = month.split("-").map(Number);
  return new Date(Date.UTC(y!, m!, 1));
};

/** Every month ("YYYY-MM") from the month of `from` to the month of `to`, both included (24 at most). */
export function monthsBetween(from: string, to: string): string[] {
  const out: string[] = [];
  let [y, m] = from.slice(0, 7).split("-").map(Number) as [number, number];
  const last = to.slice(0, 7);
  for (let i = 0; i < 24; i++) {
    const key = `${y}-${String(m).padStart(2, "0")}`;
    if (key > last) break;
    out.push(key);
    if (++m > 12) {
      m = 1;
      y++;
    }
  }
  return out;
}

/** Minutes logged per brand id between two instants: approved and waiting time, on the brand's projects or as brand time. */
export async function brandLoggedMinutes(start: Date, end: Date): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  const everyProject = await Project.find({}).select("brand naming.brand").lean<Array<{ _id: mongoose.Types.ObjectId; brand?: unknown; naming?: { brand?: unknown } | null }>>();
  const brandOfProject = new Map(everyProject.map((p) => [String(p._id), p.brand ? String(p.brand) : p.naming?.brand ? String(p.naming.brand) : null]));
  const logs = await TimeLog.aggregate<{ _id: { project: mongoose.Types.ObjectId | null; brand: mongoose.Types.ObjectId | null }; minutes: number }>([
    { $match: { status: { $in: ["approved", "pending"] }, startTime: { $gte: start, $lt: end } } },
    { $group: { _id: { project: "$project", brand: "$brand" }, minutes: { $sum: "$durationMinutes" } } },
  ]);
  for (const l of logs) {
    const id = l._id.brand ? String(l._id.brand) : l._id.project ? brandOfProject.get(String(l._id.project)) : null;
    if (id) out.set(id, (out.get(id) ?? 0) + (l.minutes ?? 0));
  }
  return out;
}
