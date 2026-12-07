import mongoose from "mongoose";
import { Brand } from "../models/Brand.js";
import { Project } from "../models/Project.js";
import { TimeLog } from "../models/TimeLog.js";
import { User } from "../models/User.js";
import { monthStartOf, nextMonthStartOf } from "./brandHours.js";

// ---------------------------------------------------------------------------
// Planned vs actual hours (Dec 2026). Planned hours live on the project
// (Project.hoursAllocated, taken from the brand's hours per month when the project is
// created); a project without its own figure is compared with its brand's figure. Going over
// never blocks anyone — like the scope, it is only reported.
//
// Cost: minutes × the person's rate per hour (the rate stored on the time log, else the
// person's current rate). The cost of the hours over plan = hours over × the average rate of
// the time logged; null while nobody who logged has a rate.
// ---------------------------------------------------------------------------

type Id = mongoose.Types.ObjectId;

export interface UsageLog {
  project: string | null;
  /** The brand logged on directly, else the project's brand. */
  brand: string | null;
  task: string | null;
  user: string;
  minutes: number;
  /** 0 when the person has no rate. */
  cost: number;
  rated: boolean;
  /** Priced with the brand's agreed average rate (the person has no rate of their own). */
  agreed?: boolean;
}

/**
 * Prices the time of people without a rate of their own with the average rate agreed in the
 * brand's price builder, so every person's time has a cost wherever a rate is known.
 */
export function withAgreedRates(logs: UsageLog[], rateOfBrand: Map<string, number>, rateOfProject: Map<string, number> = new Map()): UsageLog[] {
  return logs.map((l) => {
    if (l.rated) return l;
    // The project's own price builder first, else its brand's.
    const rate = (l.project ? rateOfProject.get(l.project) : undefined) ?? (l.brand ? rateOfBrand.get(l.brand) : undefined) ?? 0;
    return rate > 0 ? { ...l, cost: (rate * l.minutes) / 60, rated: true, agreed: true } : l;
  });
}

/** Brand (or project) id → the average agreed rate per hour of its price builder (those that have one). */
export function agreedRates(brands: Array<{ _id: unknown; priceBuilder?: { blendedRate?: number | null } | null }>): Map<string, number> {
  const out = new Map<string, number>();
  for (const b of brands) if ((b.priceBuilder?.blendedRate ?? 0) > 0) out.set(String(b._id), b.priceBuilder!.blendedRate!);
  return out;
}

/** A project's brand: its own, else the one in its structured name. */
export const projectBrandId = (p: { brand?: unknown; naming?: { brand?: unknown } | null }): string | null =>
  p.brand ? String(p.brand) : p.naming?.brand ? String(p.naming.brand) : null;

/** Time logged between two instants (approved and waiting), per project / brand / task / person, with its cost. */
export async function usageLogs(start: Date, end: Date): Promise<UsageLog[]> {
  const [rows, users, projects] = await Promise.all([
    TimeLog.aggregate<{ _id: { project: Id | null; brand: Id | null; task: Id | null; user: Id; rate: number | null }; minutes: number }>([
      { $match: { status: { $in: ["approved", "pending"] }, startTime: { $gte: start, $lt: end } } },
      { $group: { _id: { project: "$project", brand: "$brand", task: "$task", user: "$user", rate: "$hourlyRate" }, minutes: { $sum: "$durationMinutes" } } },
    ]),
    User.find({}).select("hourlyRate").lean<Array<{ _id: Id; hourlyRate?: number }>>(),
    Project.find({}).select("brand naming.brand").lean<Array<{ _id: Id; brand?: unknown; naming?: { brand?: unknown } | null }>>(),
  ]);
  const rateOf = new Map(users.map((u) => [String(u._id), u.hourlyRate ?? 0]));
  const brandOfProject = new Map(projects.map((p) => [String(p._id), projectBrandId(p)]));
  return rows
    .filter((r) => (r.minutes ?? 0) > 0)
    .map((r) => {
      const user = String(r._id.user);
      const rate = (r._id.rate ?? 0) > 0 ? r._id.rate! : (rateOf.get(user) ?? 0);
      const project = r._id.project ? String(r._id.project) : null;
      return {
        project,
        brand: r._id.brand ? String(r._id.brand) : project ? (brandOfProject.get(project) ?? null) : null,
        task: r._id.task ? String(r._id.task) : null,
        user,
        minutes: r.minutes,
        cost: (rate * r.minutes) / 60,
        rated: rate > 0,
      };
    });
}

const money = (n: number) => Math.round(n * 100) / 100;

/** Cost of a set of logs, and of `overMinutes` at their average rate (null = nobody has a rate). */
export function costOf(logs: UsageLog[], overMinutes: number, agreedRate?: number | null): { cost: number | null; excessCost: number | null } {
  const ratedMinutes = logs.reduce((n, l) => n + (l.rated ? l.minutes : 0), 0);
  if (ratedMinutes <= 0) {
    // Nobody has a rate of their own: the brand's average agreed rate (its price builder), if any.
    if (!agreedRate || agreedRate <= 0) return { cost: null, excessCost: null };
    const minutes = logs.reduce((n, l) => n + l.minutes, 0);
    return { cost: money((minutes * agreedRate) / 60), excessCost: money((Math.max(0, overMinutes) * agreedRate) / 60) };
  }
  const cost = logs.reduce((n, l) => n + l.cost, 0);
  return { cost: money(cost), excessCost: overMinutes > 0 ? money((cost / ratedMinutes) * overMinutes) : 0 };
}

export interface BrandOverHours {
  id: string;
  name: string;
  plannedMinutes: number;
  loggedMinutes: number;
  overMinutes: number;
  excessCost: number | null;
}

/** Brands that logged more than their planned hours in a month ("YYYY-MM"), most over first. */
export async function brandsOverHours(month: string): Promise<BrandOverHours[]> {
  const [rawLogs, brands] = await Promise.all([
    usageLogs(monthStartOf(month), nextMonthStartOf(month)),
    Brand.find({ estimatedHours: { $ne: null } })
      .select("name organisation estimatedHours priceBuilder.blendedRate")
      .lean<Array<{ _id: Id; name: string; organisation?: string; estimatedHours?: number | null; priceBuilder?: { blendedRate?: number | null } | null }>>(),
  ]);
  const allBrands = await Brand.find({ "priceBuilder.blendedRate": { $gt: 0 } })
    .select("priceBuilder.blendedRate")
    .lean<Array<{ _id: Id; priceBuilder?: { blendedRate?: number | null } | null }>>();
  const ratedProjects = await Project.find({ "priceBuilder.blendedRate": { $gt: 0 } })
    .select("priceBuilder.blendedRate")
    .lean<Array<{ _id: Id; priceBuilder?: { blendedRate?: number | null } | null }>>();
  const logs = withAgreedRates(rawLogs, agreedRates(allBrands), agreedRates(ratedProjects));
  const byBrand = new Map<string, UsageLog[]>();
  for (const l of logs) if (l.brand) byBrand.set(l.brand, [...(byBrand.get(l.brand) ?? []), l]);
  return brands
    .map((b) => {
      const mine = byBrand.get(String(b._id)) ?? [];
      const loggedMinutes = mine.reduce((n, l) => n + l.minutes, 0);
      const plannedMinutes = Math.round((b.estimatedHours ?? 0) * 60);
      const overMinutes = Math.max(0, loggedMinutes - plannedMinutes);
      return {
        id: String(b._id),
        name: b.organisation ? `${b.organisation} › ${b.name}` : b.name,
        plannedMinutes,
        loggedMinutes,
        overMinutes,
        excessCost: costOf(mine, overMinutes, b.priceBuilder?.blendedRate).excessCost,
      };
    })
    .filter((b) => b.overMinutes > 0)
    .sort((a, b) => b.overMinutes - a.overMinutes);
}
