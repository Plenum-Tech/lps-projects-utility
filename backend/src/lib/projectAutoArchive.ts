import mongoose from "mongoose";
import { Project } from "../models/Project.js";
import { TimeLog } from "../models/TimeLog.js";
import { appDayStart, appToday } from "./appTime.js";
import { logActivity } from "./activityLog.js";
import { recordProjectActivity } from "./projectAccess.js";
import { projectClosesOn } from "./projectExpiry.js";
import { isPitchProject } from "./projectReadiness.js";

/**
 * Projects closed for six months go to the archive by themselves (owner, 22 Dec 2026).
 *
 * A project counts when it closed (end of its month, or its later deadline — see projectExpiry)
 * at least AUTO_ARCHIVE_MONTHS ago and nobody logged time on it since then. Pitch projects stay
 * (the pitch tracker keeps their history); projects that never close (no month, no deadline) stay.
 * Archiving is the same as doing it by hand: read-only, hidden from boards, restorable.
 */
export const AUTO_ARCHIVE_MONTHS = 6;

/** "YYYY-MM-DD" `months` before `day`. */
function monthsBefore(day: string, months: number): string {
  const [y, m, d] = day.split("-").map(Number);
  const first = new Date(Date.UTC(y!, m! - 1 - months, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  return new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), Math.min(d!, last))).toISOString().slice(0, 10);
}

export interface AutoArchiveResult {
  cutoff: string;
  archived: number;
  projects: Array<{ _id: string; code: string; name: string; closedOn: string }>;
}

export async function runProjectAutoArchive(now: Date = new Date(), options: { dryRun?: boolean } = {}): Promise<AutoArchiveResult> {
  const today = appToday(now).toISOString().slice(0, 10);
  const cutoff = monthsBefore(today, AUTO_ARCHIVE_MONTHS);
  const cutoffDate = appDayStart(cutoff);
  const open = await Project.find({ archivedAt: null }).select("name code naming deadline activeThrough pitch");
  const due = open
    .filter((p) => !isPitchProject(p))
    .map((p) => ({ p, closedOn: projectClosesOn(p) }))
    .filter((x): x is { p: (typeof open)[number]; closedOn: string } => x.closedOn !== null && x.closedOn <= cutoff);
  const ids = due.map((x) => x.p._id as mongoose.Types.ObjectId);
  // Time logged since the cutoff means the project is still in use.
  const busy = new Set((await TimeLog.distinct("project", { project: { $in: ids }, startTime: { $gte: cutoffDate } })).map(String));
  const list = due.filter((x) => !busy.has(String(x.p._id)));
  const result: AutoArchiveResult = {
    cutoff,
    archived: 0,
    projects: list.map((x) => ({ _id: String(x.p._id), code: x.p.code ?? "", name: x.p.name, closedOn: x.closedOn })),
  };
  if (options.dryRun) return result;
  for (const { p, closedOn } of list) {
    const done = await Project.updateOne({ _id: p._id, archivedAt: null }, { $set: { archivedAt: now } });
    if (!done.modifiedCount) continue;
    result.archived++;
    const id = p._id as mongoose.Types.ObjectId;
    recordProjectActivity(id, null, "archived", { auto: true, closedOn, months: AUTO_ARCHIVE_MONTHS });
    logActivity({ action: "project_archived", actorName: "Automatic (closed 6 months)", targetType: "project", targetId: id, targetName: `${p.code} · ${p.name}`, details: { auto: true, closedOn } });
  }
  if (result.archived) console.log(`[jobs] auto-archive: ${result.archived} project(s) closed on or before ${cutoff}`);
  return result;
}
