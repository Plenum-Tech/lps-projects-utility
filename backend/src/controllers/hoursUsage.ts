import type { Request, Response } from "express";
import mongoose from "mongoose";
import { addDays, appDayStart } from "../lib/appTime.js";
import { monthsBetween } from "../lib/brandHours.js";
import { agreedRates, costOf, projectBrandId, usageLogs, withAgreedRates, type UsageLog } from "../lib/hoursUsage.js";
import { projectMonth } from "../lib/projectExpiry.js";
import { scopeUnitOf } from "../lib/scopeUnits.js";
import { Brand } from "../models/Brand.js";
import { Project } from "../models/Project.js";
import { Task } from "../models/Task.js";
import { User } from "../models/User.js";
import { parseRange } from "./timeReports.js";

// ---------------------------------------------------------------------------
// Planned vs actual hours report (leadership and admins): per project, the planned hours against the
// time logged in the period, by deliverable type and by person, and per person where their
// time went. See lib/hoursUsage.ts for the planned figure and the cost.
//
// A project is listed when time was logged on it in the period, or when its month falls in
// the period and it has planned hours. The planned figure is for the whole project; the
// actual time is what was logged between the two dates.
// ---------------------------------------------------------------------------

type Id = mongoose.Types.ObjectId;
const dateKey = (d: Date) => d.toISOString().slice(0, 10);

interface ProjectDoc {
  _id: Id;
  name: string;
  brand?: Id | null;
  naming?: { brand?: Id | null; month?: string | null } | null;
  deadline?: Date | null;
  activeThrough?: string | null;
  hoursAllocated?: number | null;
  priceBuilder?: { blendedRate?: number | null } | null;
}

interface TaskDoc {
  _id: Id;
  project?: Id | null;
  estimateMinutes?: number | null;
  titleParts?: { unit?: string | null; items?: Array<{ unit: string }> | null } | null;
}

const sumOrNull = (list: Array<number | null>): number | null => {
  const known = list.filter((n): n is number => n !== null);
  return known.length ? Math.round(known.reduce((n, c) => n + c, 0) * 100) / 100 : null;
};

const NO_TYPE = "No deliverable type";
const NO_ROLE = "No job title";
const NO_TASK = "Not on a task";
const OTHER_WORK = "Other work";

/** "Static + Video": the deliverable types a task covers. */
function scopeLabel(task: TaskDoc): string {
  const units = task.titleParts?.items?.length ? task.titleParts.items.map((i) => i.unit) : task.titleParts?.unit ? [task.titleParts.unit] : [];
  // Known deliverable types by their name; a free-text unit (older tasks) counts as "Other work".
  const distinct = [...new Set(units.map((u) => u.trim()).filter(Boolean).map((u) => scopeUnitOf(u)?.name ?? OTHER_WORK))];
  return distinct.length ? distinct.join(" + ") : NO_TYPE;
}

/** GET /api/reports/hours-usage?from&to — leadership and admins. */
export async function hoursUsageReport(req: Request, res: Response): Promise<void> {
  const range = parseRange(req);
  if ("error" in range) {
    res.status(range.status).json({ error: range.error });
    return;
  }
  const from = range.from!;
  const to = range.to!;
  const months = new Set(monthsBetween(dateKey(from), dateKey(to)));

  const [rawLogs, allProjects, brands, users] = await Promise.all([
    usageLogs(appDayStart(from), appDayStart(addDays(to, 1))),
    Project.find({}).select("name brand naming deadline activeThrough hoursAllocated priceBuilder.blendedRate priceBuilder.fileName").lean<ProjectDoc[]>(),
    Brand.find({})
      .select("name organisation estimatedHours priceBuilder.blendedRate")
      .lean<Array<{ _id: Id; name: string; organisation?: string; estimatedHours?: number | null; priceBuilder?: { blendedRate?: number | null } | null }>>(),
    User.find({}).select("name hourlyRate designation").lean<Array<{ _id: Id; name: string; hourlyRate?: number; designation?: string }>>(),
  ]);
  // A person's own rate per hour, else the average rate agreed in the brand's price builder.
  const logs = withAgreedRates(rawLogs, agreedRates(brands), agreedRates(allProjects));
  const brandOf = new Map(brands.map((b) => [String(b._id), b]));
  const brandName = (id: string | null) => {
    const b = id ? brandOf.get(id) : null;
    return b ? (b.organisation ? `${b.organisation} › ${b.name}` : b.name) : null;
  };
  const userName = new Map(users.map((u) => [String(u._id), u.name]));
  // A person's role = their job title (Manage Users); people without one are listed together.
  const roleOf = new Map(users.map((u) => [String(u._id), (u.designation ?? "").trim() || NO_ROLE]));

  const logsByProject = new Map<string, UsageLog[]>();
  for (const l of logs) if (l.project) logsByProject.set(l.project, [...(logsByProject.get(l.project) ?? []), l]);

  // Planned: the project's own hours, else its brand's hours per month.
  const planned = (p: ProjectDoc): { minutes: number | null; source: "project" | "brand" | null } => {
    if (p.hoursAllocated !== null && p.hoursAllocated !== undefined && p.hoursAllocated > 0) return { minutes: Math.round(p.hoursAllocated * 60), source: "project" };
    const brandId = projectBrandId(p);
    const hours = brandId ? brandOf.get(brandId)?.estimatedHours : null;
    return hours !== null && hours !== undefined ? { minutes: Math.round(hours * 60), source: "brand" } : { minutes: null, source: null };
  };

  const listed = allProjects.filter((p) => {
    if (logsByProject.has(String(p._id))) return true;
    const month = projectMonth(p as never);
    return Boolean(month && months.has(month) && planned(p).minutes !== null);
  });
  const tasks = listed.length
    ? await Task.find({ project: { $in: listed.map((p) => p._id) } })
        .select("project estimateMinutes titleParts.unit titleParts.items.unit")
        .lean<TaskDoc[]>()
    : [];
  const taskOf = new Map(tasks.map((t) => [String(t._id), t]));
  const tasksByProject = new Map<string, TaskDoc[]>();
  for (const t of tasks) if (t.project) tasksByProject.set(String(t.project), [...(tasksByProject.get(String(t.project)) ?? []), t]);

  const projects = listed
    .map((p) => {
      const id = String(p._id);
      const mine = logsByProject.get(id) ?? [];
      const actualMinutes = mine.reduce((n, l) => n + l.minutes, 0);
      const plan = planned(p);
      const overMinutes = plan.minutes === null ? 0 : Math.max(0, actualMinutes - plan.minutes);
      const brandId = projectBrandId(p);
      const agreedRate = p.priceBuilder?.blendedRate ?? (brandId ? brandOf.get(brandId)?.priceBuilder?.blendedRate : null) ?? null;
      const { cost, excessCost } = costOf(mine, overMinutes, agreedRate);
      // The planned hours in money: × the average rate agreed in the price builder (the project's, else the brand's).
      const plannedCost = plan.minutes !== null && agreedRate && agreedRate > 0 ? Math.round(((plan.minutes * agreedRate) / 60) * 100) / 100 : null;

      // By deliverable type: the task estimates against the time logged.
      const scope = new Map<string, { label: string; tasks: number; estimateMinutes: number; minutes: number }>();
      const row = (label: string) => scope.get(label) ?? scope.set(label, { label, tasks: 0, estimateMinutes: 0, minutes: 0 }).get(label)!;
      for (const t of tasksByProject.get(id) ?? []) {
        const r = row(scopeLabel(t));
        r.tasks += 1;
        r.estimateMinutes += t.estimateMinutes ?? 0;
      }
      for (const l of mine) {
        const t = l.task ? taskOf.get(l.task) : null;
        row(t ? scopeLabel(t) : NO_TASK).minutes += l.minutes;
      }

      // By role: everyone with the same job title is one line (the report shows roles, not names).
      const people = new Map<string, { id: string; name: string; minutes: number; ratedMinutes: number; cost: number; rated: boolean; agreed: boolean; users: Set<string> }>();
      for (const l of mine) {
        const role = roleOf.get(l.user) ?? NO_ROLE;
        const r =
          people.get(role) ?? people.set(role, { id: role, name: role, minutes: 0, ratedMinutes: 0, cost: 0, rated: false, agreed: false, users: new Set() }).get(role)!;
        r.minutes += l.minutes;
        if (l.rated) r.ratedMinutes += l.minutes;
        r.cost += l.cost;
        r.rated = r.rated || l.rated;
        r.agreed = r.agreed || Boolean(l.agreed);
        r.users.add(l.user);
      }
      const names = [...new Set(mine.map((l) => userName.get(l.user) ?? ""))].filter(Boolean);

      return {
        id,
        name: p.name,
        brand: brandId ? { id: brandId, name: brandName(brandId) ?? "" } : null,
        month: projectMonth(p as never),
        plannedMinutes: plan.minutes,
        plannedSource: plan.source,
        /** The project has its own price builder workbook. */
        ownPriceBuilder: Boolean(p.priceBuilder),
        actualMinutes,
        usedPct: plan.minutes === null ? null : plan.minutes > 0 ? Math.round((actualMinutes / plan.minutes) * 100) : actualMinutes > 0 ? 999 : 0,
        overMinutes,
        taskEstimateMinutes: (tasksByProject.get(id) ?? []).reduce((n, t) => n + (t.estimateMinutes ?? 0), 0),
        cost,
        plannedCost,
        excessCost,
        scope: [...scope.values()].filter((s) => s.minutes > 0 || s.estimateMinutes > 0).sort((a, b) => b.minutes - a.minutes || a.label.localeCompare(b.label)),
        people: [...people.values()]
          .sort((a, b) => b.minutes - a.minutes)
          .map((r) => ({
            id: r.id,
            name: r.name,
            minutes: r.minutes,
            cost: r.rated ? Math.round(r.cost * 100) / 100 : null,
            /** Average AED per hour of the role's priced time here; "agreed" = (partly) the price builder average. */
            rate: r.rated && r.ratedMinutes > 0 ? Math.round((r.cost / r.ratedMinutes) * 60) : null,
            rateSource: !r.rated ? null : r.agreed ? ("agreed" as const) : ("own" as const),
            /** How many people logged time in this role. */
            count: r.users.size,
          })),
        /** Who logged time on the project (for the search box). */
        peopleNames: names,
      };
    })
    .sort((a, b) => b.overMinutes - a.overMinutes || (b.usedPct ?? -1) - (a.usedPct ?? -1) || b.actualMinutes - a.actualMinutes || a.name.localeCompare(b.name));
  const projectRow = new Map(projects.map((p) => [p.id, p]));

  // Per person: where their time went (projects, and time logged straight on a brand).
  const peopleAcc = new Map<string, { minutes: number; cost: number; rated: boolean; ratedMinutes: number; brandMinutes: number; projects: Map<string, number>; brands: Set<string> }>();
  for (const l of logs) {
    const r = peopleAcc.get(l.user) ?? peopleAcc.set(l.user, { minutes: 0, cost: 0, rated: false, ratedMinutes: 0, brandMinutes: 0, projects: new Map(), brands: new Set() }).get(l.user)!;
    r.minutes += l.minutes;
    if (l.rated) r.ratedMinutes += l.minutes;
    r.cost += l.cost;
    r.rated = r.rated || l.rated;
    if (l.project) r.projects.set(l.project, (r.projects.get(l.project) ?? 0) + l.minutes);
    else r.brandMinutes += l.minutes;
    // Brand names for the search box, including time logged straight on a brand.
    const brand = brandName(l.brand);
    if (brand) r.brands.add(brand);
  }
  const people = [...peopleAcc.entries()]
    .map(([id, r]) => {
      const rows = [...r.projects.entries()]
        .map(([pid, minutes]) => {
          const p = projectRow.get(pid);
          return { id: pid, name: p?.name ?? "Project", minutes, projectOver: (p?.overMinutes ?? 0) > 0 };
        })
        .sort((a, b) => b.minutes - a.minutes);
      return {
        id,
        name: userName.get(id) ?? "Unknown",
        minutes: r.minutes,
        brandMinutes: r.brandMinutes,
        overProjectMinutes: rows.reduce((n, p) => n + (p.projectOver ? p.minutes : 0), 0),
        cost: r.rated ? Math.round(r.cost * 100) / 100 : null,
        /** The part of their time the cost covers (time with a rate: their own, or the brand's agreed rate). */
        costMinutes: r.ratedMinutes,
        projects: rows,
        /** Brands this person logged time on, including brand-only time (for the search box). */
        brands: [...r.brands].sort((a, b) => a.localeCompare(b)),
      };
    })
    .sort((a, b) => b.minutes - a.minutes || a.name.localeCompare(b.name));

  const withPlan = projects.filter((p) => p.plannedMinutes !== null);
  const over = withPlan.filter((p) => p.overMinutes > 0);
  const excess = over.map((p) => p.excessCost).filter((n): n is number => n !== null);
  const loggedUsers = new Set(logs.map((l) => l.user));
  const ratedUsers = new Set(logs.filter((l) => l.rated).map((l) => l.user));

  res.json({
    from: dateKey(from),
    to: dateKey(to),
    totals: {
      projects: projects.length,
      plannedMinutes: withPlan.reduce((n, p) => n + p.plannedMinutes!, 0),
      actualMinutes: withPlan.reduce((n, p) => n + p.actualMinutes, 0),
      overMinutes: over.reduce((n, p) => n + p.overMinutes, 0),
      projectsOver: over.length,
      projectsNoPlan: projects.length - withPlan.length,
      noPlanMinutes: projects.filter((p) => p.plannedMinutes === null).reduce((n, p) => n + p.actualMinutes, 0),
      /** Money: the planned hours at the agreed rates, and the time logged at each person's rate (null = no rates). */
      plannedCost: sumOrNull(projects.map((p) => p.plannedCost)),
      // Like for like: the cost of the time on the projects that have a planned cost.
      actualCost: sumOrNull(projects.filter((p) => p.plannedCost !== null).map((p) => p.cost)),
      excessCost: excess.length ? Math.round(excess.reduce((n, c) => n + c, 0) * 100) / 100 : null,
      /** People who logged time in the period, and how many of them have a rate per hour. */
      people: loggedUsers.size,
      peopleWithRate: ratedUsers.size,
    },
    projects,
    people,
  });
}
