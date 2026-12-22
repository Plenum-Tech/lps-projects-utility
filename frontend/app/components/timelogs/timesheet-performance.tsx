import { Fragment, useMemo, useState } from "react";
import { LuChevronDown, LuChevronRight, LuGauge, LuSettings2 } from "react-icons/lu";
import { Link } from "react-router";

import { FilterSelect } from "@/components/globals/filter-select";
import { EmptyState, PageHeader, QueryError } from "@/components/globals/query-states";
import { DateRangeInputs, DepartmentFilter, RangePresets, ReportFilterBar } from "@/components/reports/report-filters";
import { ReportSkeleton } from "@/components/reports/report-shared";
import { TimeNav } from "@/components/timelogs/time-nav";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useBrands } from "@/hooks/use-brands";
import { useTimesheetPerformance, useUpdatePerformanceSettings, type TimesheetPerformanceParams } from "@/hooks/use-work-reports";
import { STATUS_META, brandWithOrg, todayKey } from "@/lib/tasks";
import { addDaysKey, formatMinutes, mondayOf, monthStartKey } from "@/lib/time";
import { cn } from "@/lib/utils";
import type { TimesheetPerformance } from "@/types";

// ---------------------------------------------------------------------------
// Timesheet performance (leadership): each brand's estimated hours per month against the time
// logged on it, the time logged per person and per task with the time each rework took, and
// brand hours. Tasks carry no estimate of their own (Nov 2026). Live from the time logs.
// ---------------------------------------------------------------------------

type View = "estimate" | "people" | "tasks" | "brands";
type Settings = TimesheetPerformance["settings"];

const monthName = (month: string) => new Date(`${month}-01T00:00:00Z`).toLocaleDateString("en-GB", { month: "short", year: "numeric", timeZone: "UTC" });
const usedText = (pct: number) => (pct > 900 ? "over" : `${pct}%`);

/** Share of the brand's estimate used: green, amber from 90%, red over 100%. */
function UsedPill({ value }: { value: number | null }) {
  if (value === null) return <span className="text-xs text-muted-foreground">no estimate</span>;
  return (
    <span
      className={cn(
        "inline-flex rounded-full px-2 py-0.5 text-xs font-semibold whitespace-nowrap tabular-nums",
        value > 100 ? "bg-critical/10 text-critical" : value >= 90 ? "bg-warn/10 text-warn" : "bg-good/10 text-good",
      )}
    >
      {usedText(value)}
    </span>
  );
}

/** Estimate (grey) with the logged time on top (green within it, red over it), on a shared scale. */
function EstimateBar({ estimate, actual, max }: { estimate: number; actual: number; max: number }) {
  const width = (n: number) => `${max > 0 ? Math.min(100, (n / max) * 100) : 0}%`;
  return (
    <span className="relative inline-block h-2 w-36 overflow-hidden rounded-full bg-muted align-middle" aria-hidden>
      <span className="absolute inset-y-0 left-0 rounded-full bg-foreground/20" style={{ width: width(estimate) }} />
      <span className={cn("absolute top-0.5 bottom-0.5 left-0 rounded-full", actual > estimate ? "bg-critical" : "bg-good")} style={{ width: width(actual) }} />
    </span>
  );
}

function Tile({ label, value, note, tone }: { label: string; value: string; note: string; tone?: "warn" | "bad" | "good" }) {
  return (
    <div className="rounded-xl border bg-card p-4">
      <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">{label}</p>
      <p className={cn("mt-1 font-heading text-2xl font-semibold tracking-tight tabular-nums", tone === "warn" && "text-warn", tone === "bad" && "text-critical", tone === "good" && "text-good")}>{value}</p>
      <p className="text-xs text-muted-foreground">{note}</p>
    </div>
  );
}

function TaskLink({ id, code, title }: { id: string; code: string; title: string }) {
  return (
    <Link to={`/tasks?task=${id}`} className="hover:underline">
      {code && <span className="mr-1.5 rounded border px-1 font-mono text-[11px] text-muted-foreground">{code}</span>}
      {title}
    </Link>
  );
}

const statusLabel = (status: keyof typeof STATUS_META) => STATUS_META[status]?.label ?? status;
const th = "px-3 py-2 text-left text-xs font-semibold tracking-wide whitespace-nowrap text-muted-foreground uppercase";
const td = "px-3 py-2 align-middle";
const num = "px-3 py-2 text-right align-middle whitespace-nowrap tabular-nums";

/** Each brand's estimate for the months covered against everything logged on it. */
function BrandEstimateTable({ data }: { data: TimesheetPerformance }) {
  if (data.brands.length === 0) {
    return <EmptyState icon={LuGauge} title="No brand hours to compare" description="No brand has estimated hours or logged time in these months. Estimated hours are entered on the brand's page." className="py-10" />;
  }
  const max = Math.max(1, ...data.brands.map((b) => Math.max(b.estimatedMinutes ?? 0, b.loggedMinutes)));
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[800px] text-sm">
        <thead className="border-y bg-muted/40">
          <tr>
            <th className={th}>Brand</th>
            <th className={cn(th, "text-right")} title="The brand's estimated hours per month, for the months covered">Estimated</th>
            <th className={cn(th, "text-right")} title="Time logged on the brand's tasks and as brand time, approved and waiting">Logged</th>
            <th className={th}>Estimate vs logged</th>
            <th className={cn(th, "text-right")}>Used</th>
            <th className={cn(th, "text-right")}>Left / over</th>
          </tr>
        </thead>
        <tbody className="divide-y">
          {data.brands.map((b) => {
            const gap = b.estimatedMinutes === null ? null : b.estimatedMinutes - b.loggedMinutes;
            return (
              <tr key={b.id}>
                <td className={td}>
                  <Link to={`/brands/${b.id}`} className="font-medium hover:underline">
                    {b.name}
                  </Link>
                </td>
                <td className={num}>{b.estimatedMinutes === null ? <span className="text-xs text-muted-foreground">not entered</span> : formatMinutes(b.estimatedMinutes)}</td>
                <td className={num}>{formatMinutes(b.loggedMinutes)}</td>
                <td className={td}>{b.estimatedMinutes === null ? <span className="text-xs text-muted-foreground">—</span> : <EstimateBar estimate={b.estimatedMinutes} actual={b.loggedMinutes} max={max} />}</td>
                <td className={num}><UsedPill value={b.usedPct} /></td>
                <td className={num}>
                  {gap === null ? "—" : gap >= 0 ? `${formatMinutes(gap)} left` : <span className="font-medium text-critical">{formatMinutes(-gap)} over</span>}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function PeopleTable({ data }: { data: TimesheetPerformance }) {
  const [open, setOpen] = useState<Set<string>>(new Set());
  if (data.people.length === 0) return <EmptyState icon={LuGauge} title="No task time in this period" description="Nobody logged time on a task between these dates." className="py-10" />;
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[800px] text-sm">
        <thead className="border-y bg-muted/40">
          <tr>
            <th className={th}>Person</th>
            <th className={cn(th, "text-right")}>Tasks</th>
            <th className={cn(th, "text-right")} title="Time logged on tasks in the period">Logged</th>
            <th className={cn(th, "text-right")}>Rework time</th>
            <th className={cn(th, "text-right")} title="Original = 1; each rework adds one">Avg iterations</th>
            <th className={cn(th, "text-right")} title="Completed tasks with a due date that finished on or before it">On time</th>
          </tr>
        </thead>
        <tbody className="divide-y">
          {data.people.map((p) => {
            const isOpen = open.has(p.user._id);
            return (
              <Fragment key={p.user._id}>
                <tr
                  className={cn("cursor-pointer hover:bg-muted/40", isOpen && "bg-good/5")}
                  onClick={() => setOpen((prev) => {
                    const next = new Set(prev);
                    if (!next.delete(p.user._id)) next.add(p.user._id);
                    return next;
                  })}
                >
                  <td className={td}>
                    <span className="flex items-center gap-1.5">
                      {isOpen ? <LuChevronDown aria-hidden className="size-4 text-muted-foreground" /> : <LuChevronRight aria-hidden className="size-4 text-muted-foreground" />}
                      <span>
                        <span className="font-medium">{p.user.name}</span>
                        <span className="block text-xs text-muted-foreground">{p.user.department || "No department"}</span>
                      </span>
                    </span>
                  </td>
                  <td className={num}>{p.tasks}</td>
                  <td className={num}>{formatMinutes(p.periodMinutes)}</td>
                  <td className={num}>
                    {formatMinutes(p.reworkMinutes)}{" "}
                    <span className="text-xs text-muted-foreground">{p.periodMinutes > 0 ? Math.round((p.reworkMinutes / p.periodMinutes) * 100) : 0}%</span>
                  </td>
                  <td className={num}>{p.avgIterations?.toFixed(1) ?? "—"}</td>
                  <td className={num}>
                    {p.onTimePct === null ? (
                      "—"
                    ) : (
                      <span
                        className={cn("inline-flex rounded-full px-2 py-0.5 text-xs font-semibold", p.onTimePct >= 85 ? "bg-good/10 text-good" : p.onTimePct >= 75 ? "bg-warn/10 text-warn" : "bg-critical/10 text-critical")}
                        title={`${p.completedWithDue} completed tasks with a due date`}
                      >
                        {p.onTimePct}%
                      </span>
                    )}
                  </td>
                </tr>
                {isOpen && p.taskRows.length === 0 && (
                  <tr>
                    <td colSpan={6} className="bg-muted/20 px-4 py-3 text-xs text-muted-foreground">
                      {p.user.name} logged no time on a task in this period.
                    </td>
                  </tr>
                )}
                {isOpen && p.taskRows.length > 0 && (
                  <tr>
                    <td colSpan={6} className="bg-muted/20 px-4 py-3">
                      <p className="mb-2 text-xs font-medium">
                        {p.user.name} — tasks with time in the period{p.tasks > p.taskRows.length ? ` (first ${p.taskRows.length} of ${p.tasks})` : ""}, with all their own time on each
                      </p>
                      <table className="w-full text-sm">
                        <thead>
                          <tr>
                            <th className={th}>Task</th>
                            <th className={th}>Brand</th>
                            <th className={cn(th, "text-right")}>Logged</th>
                            <th className={cn(th, "text-right")}>Iterations</th>
                            <th className={th}>Status</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y">
                          {[...p.taskRows]
                            .sort((a, b) => b.actual - a.actual)
                            .map((t) => (
                              <tr key={t.id}>
                                <td className={td}>
                                  <TaskLink id={t.id} code={t.code} title={t.title} />
                                  {t.rework && <span className="ml-1.5 rounded bg-warn/10 px-1.5 py-0.5 text-[11px] font-medium text-warn">Rework</span>}
                                </td>
                                <td className={cn(td, "text-xs text-muted-foreground")}>{t.brand || "—"}</td>
                                <td className={num}>{formatMinutes(t.actual)}</td>
                                <td className={num}>{t.iterations}</td>
                                <td className={cn(td, "text-xs text-muted-foreground")}>{statusLabel(t.status)}</td>
                              </tr>
                            ))}
                        </tbody>
                      </table>
                    </td>
                  </tr>
                )}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function TasksTable({ data }: { data: TimesheetPerformance }) {
  if (data.tasks.length === 0) return <EmptyState icon={LuGauge} title="No task time in this period" description="Nobody logged time on a task between these dates." className="py-10" />;
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[800px] text-sm">
        <thead className="border-y bg-muted/40">
          <tr>
            <th className={th}>Task</th>
            <th className={th}>Done by</th>
            <th className={cn(th, "text-right")} title="All the time logged on the task and its reworks">Logged</th>
            <th className={th}>Time per iteration</th>
            <th className={th}>Status</th>
          </tr>
        </thead>
        <tbody className="divide-y">
          {data.tasks.map((t) => (
            <tr key={t.id}>
              <td className={cn(td, "max-w-96")}>
                <TaskLink id={t.id} code={t.code} title={t.title} />
                {t.brand && <span className="block text-xs text-muted-foreground">{t.brand}</span>}
              </td>
              <td className={cn(td, "max-w-48 text-xs text-muted-foreground")}>{t.doers.join(", ") || "—"}</td>
              <td className={num}>{formatMinutes(t.actualMinutes)}</td>
              <td className={td}>
                <span className="flex flex-wrap gap-1">
                  {t.iterations.map((it, i) => (
                    <Link
                      key={it.id}
                      to={`/tasks?task=${it.id}`}
                      className={cn("rounded px-1.5 py-0.5 text-[11.5px] whitespace-nowrap tabular-nums hover:underline", i === 0 ? "bg-muted text-foreground/80" : "bg-warn/10 text-warn")}
                    >
                      {it.label} {formatMinutes(it.minutes)}
                    </Link>
                  ))}
                </span>
              </td>
              <td className={cn(td, "text-xs whitespace-nowrap text-muted-foreground")}>{statusLabel(t.status)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {data.taskCount > data.tasks.length && <p className="px-4 py-2 text-xs text-muted-foreground">Showing the first {data.tasks.length} of {data.taskCount} tasks, most time first.</p>}
    </div>
  );
}

function BrandHoursTable({ data }: { data: TimesheetPerformance }) {
  if (data.brandHours.length === 0) return <EmptyState icon={LuGauge} title="No brand hours in this period" description="Nobody logged hours on a brand between these dates." className="py-10" />;
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[800px] text-sm">
        <thead className="border-y bg-muted/40">
          <tr>
            <th className={th}>Person</th>
            <th className={cn(th, "text-right")}>Hours</th>
            <th className={th}>Brands (hours)</th>
            <th className={th} title="Brands allocated to them in the manpower plan with no hours logged in the period">Allocated brands with no hours</th>
          </tr>
        </thead>
        <tbody className="divide-y">
          {data.brandHours.map((row) => (
            <tr key={row.user._id} className="align-top">
              <td className={td}>
                <span className="font-medium">{row.user.name}</span>
                <span className="block text-xs text-muted-foreground">{row.user.department || "No department"}</span>
              </td>
              <td className={num}>{formatMinutes(row.minutes)}</td>
              <td className={td}>
                <span className="flex flex-wrap gap-1">
                  {row.brands.map((b) => (
                    <span key={b.name} className="rounded bg-muted px-1.5 py-0.5 text-[11.5px] whitespace-nowrap tabular-nums">
                      {b.name} {formatMinutes(b.minutes)}
                    </span>
                  ))}
                </span>
              </td>
              <td className={td}>
                {row.allocatedWithoutHours.length === 0 ? (
                  <span className="inline-flex rounded-full bg-good/10 px-2 py-0.5 text-xs font-semibold text-good">0</span>
                ) : (
                  <span className="flex flex-wrap items-center gap-1">
                    <span className="inline-flex rounded-full bg-warn/10 px-2 py-0.5 text-xs font-semibold text-warn">{row.allocatedWithoutHours.length}</span>
                    <span className="text-xs text-muted-foreground">{row.allocatedWithoutHours.join(", ")}</span>
                  </span>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** The iteration threshold (leadership sets it for everyone). */
function Thresholds({ settings }: { settings: Settings }) {
  const [open, setOpen] = useState(false);
  const [iterations, setIterations] = useState(String(settings.iterationFlag));
  const update = useUpdatePerformanceSettings();
  if (!open) {
    return (
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => {
          setIterations(String(settings.iterationFlag));
          setOpen(true);
        }}
      >
        <LuSettings2 aria-hidden />
        Flag from iteration {settings.iterationFlag}
      </Button>
    );
  }
  const iterationsNumber = Number(iterations);
  const valid = Number.isInteger(iterationsNumber) && iterationsNumber >= 2 && iterationsNumber <= 10;
  return (
    <form
      className="flex flex-wrap items-center gap-2 rounded-lg border bg-card px-2.5 py-1.5 text-xs"
      onSubmit={(event) => {
        event.preventDefault();
        if (valid) update.mutate({ overEstimatePct: settings.overEstimatePct, iterationFlag: iterationsNumber }, { onSuccess: () => setOpen(false) });
      }}
    >
      <label className="flex items-center gap-1.5">
        Flag a task on iteration
        <Input type="number" min={2} max={10} value={iterations} onChange={(e) => setIterations(e.target.value)} className="h-7 w-14" aria-label="Iteration threshold" />
        or later
      </label>
      <Button type="submit" size="sm" disabled={!valid || update.isPending}>
        Save
      </Button>
      <Button type="button" size="sm" variant="ghost" onClick={() => setOpen(false)}>
        Cancel
      </Button>
    </form>
  );
}

function Flags({ data }: { data: TimesheetPerformance }) {
  const { flags, settings } = data;
  const box = "rounded-lg border p-3";
  return (
    <div className="grid gap-3 p-4 pt-0 md:grid-cols-3">
      <div className={box}>
        <p className={cn("text-sm font-semibold", flags.brandsOver.count > 0 ? "text-critical" : "text-good")}>
          {flags.brandsOver.count} brand{flags.brandsOver.count === 1 ? "" : "s"} over the estimated hours
        </p>
        <ul className="mt-1.5 space-y-1 text-sm">
          {flags.brandsOver.top.map((b) => (
            <li key={b.id}>
              <Link to={`/brands/${b.id}`} className="hover:underline">
                {b.name}
              </Link>
              <span className="block text-xs text-muted-foreground">
                est {formatMinutes(b.estimatedMinutes)}, logged {formatMinutes(b.loggedMinutes)} — {formatMinutes(b.loggedMinutes - b.estimatedMinutes)} over
              </span>
            </li>
          ))}
        </ul>
      </div>
      <div className={box}>
        <p className={cn("text-sm font-semibold", flags.brandsNoEstimate.count > 0 ? "text-warn" : "text-good")}>
          {flags.brandsNoEstimate.count} brand{flags.brandsNoEstimate.count === 1 ? "" : "s"} with time but no estimated hours
        </p>
        <p className="mt-1.5 text-sm text-muted-foreground">
          {flags.brandsNoEstimate.count > 0
            ? `${formatMinutes(flags.brandsNoEstimate.minutes)} logged on them can't be compared. Enter the hours on the brand's page.`
            : "Every brand with time has estimated hours."}
        </p>
        {flags.brandsNoEstimate.top.length > 0 && (
          <p className="mt-1 text-sm">Most: {flags.brandsNoEstimate.top.map((b) => `${b.name} (${formatMinutes(b.loggedMinutes)})`).join(", ")}</p>
        )}
      </div>
      <div className={box}>
        <p className={cn("text-sm font-semibold", flags.iterations.count > 0 ? "text-warn" : "text-good")}>
          {flags.iterations.count} task{flags.iterations.count === 1 ? "" : "s"} on iteration {settings.iterationFlag} or later
        </p>
        <ul className="mt-1.5 space-y-1 text-sm">
          {flags.iterations.top.map((t) => (
            <li key={t.id}>
              <TaskLink id={t.id} code={t.code} title={t.title} />
              <span className="block text-xs text-muted-foreground">
                {t.brand ? `${t.brand} · ` : ""}
                {t.iterations} iterations, {formatMinutes(t.reworkMinutes)} rework
              </span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

export function TimesheetPerformancePage() {
  const initial: TimesheetPerformanceParams = useMemo(() => ({ from: monthStartKey(), to: todayKey(), department: "", brand: "" }), []);
  const [filters, setFilters] = useState<TimesheetPerformanceParams>(initial);
  const [view, setView] = useState<View>("estimate");
  const report = useTimesheetPerformance(filters);
  const brands = useBrands();
  const brandOptions = useMemo(
    () => (brands.data ?? []).map((b) => ({ value: b._id, label: brandWithOrg(b) })).sort((a, b) => a.label.localeCompare(b.label)),
    [brands.data],
  );
  const presets = useMemo(() => {
    const today = todayKey();
    return [
      { label: "This week", from: mondayOf(), to: today },
      { label: "This month", from: monthStartKey(), to: today },
      { label: "Last 30 days", from: addDaysKey(today, -29), to: today },
    ];
  }, []);
  const data = report.data;
  const t = data?.totals;
  // The brand comparison is by whole month: the months the period touches.
  const months = data && data.brandMonths.length > 0 ? (data.brandMonths.length === 1 ? monthName(data.brandMonths[0]!) : `${monthName(data.brandMonths[0]!)} – ${monthName(data.brandMonths[data.brandMonths.length - 1]!)}`) : "";
  const used = t && t.brandEstimatedMinutes > 0 ? Math.round((t.brandLoggedMinutes / t.brandEstimatedMinutes) * 100) : null;

  return (
    <div className="mx-auto w-full max-w-[1400px] space-y-4 px-4 py-8 sm:px-6 lg:px-8">
      <PageHeader
        title="Timesheet performance"
        description="Each brand's estimated hours against the time logged on it, the time logged by person and by task, and the time each rework took. Updated as time is logged."
        actions={<TimeNav current="/timesheet/performance" />}
      />

      <ReportFilterBar onReset={() => setFilters(initial)} canReset={JSON.stringify(filters) !== JSON.stringify(initial)}>
        <DateRangeInputs idPrefix="performance" from={filters.from} to={filters.to} onChange={(range) => setFilters((f) => ({ ...f, ...range }))} />
        <RangePresets presets={presets} from={filters.from} to={filters.to} onSelect={(range) => setFilters((f) => ({ ...f, ...range }))} />
        <DepartmentFilter value={filters.department} onChange={(department) => setFilters((f) => ({ ...f, department }))} />
        <FilterSelect label="Brand" value={filters.brand} onChange={(brand) => setFilters((f) => ({ ...f, brand }))} options={brandOptions} anyLabel="All brands" className="max-w-56" searchable searchPlaceholder="Search brands…" />
      </ReportFilterBar>

      {report.isError && !data ? (
        <QueryError title="Couldn't load the performance view" error={report.error} onRetry={() => void report.refetch()} />
      ) : !data || !t ? (
        <ReportSkeleton />
      ) : (
        <div className={cn("space-y-4 transition-opacity", report.isPlaceholderData && "opacity-60")}>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
            <Tile
              label="Brand estimate"
              value={formatMinutes(t.brandEstimatedMinutes)}
              note={`${t.brandsWithEstimate} brand${t.brandsWithEstimate === 1 ? "" : "s"} with estimated hours · ${months}`}
            />
            <Tile label="Logged on them" value={formatMinutes(t.brandLoggedMinutes)} note={`on the same brands in ${months}, approved and waiting`} />
            <Tile
              label="Estimate used"
              value={used === null ? "—" : usedText(used)}
              note={
                used === null
                  ? "no brand has estimated hours yet"
                  : `${formatMinutes(Math.abs(t.brandEstimatedMinutes - t.brandLoggedMinutes))} ${t.brandLoggedMinutes > t.brandEstimatedMinutes ? "over" : "left"}`
              }
              tone={used === null ? undefined : used > 100 ? "bad" : used >= 90 ? "warn" : "good"}
            />
            <Tile
              label="Rework time"
              value={formatMinutes(t.reworkMinutes)}
              note={`${t.periodMinutes > 0 ? Math.round((t.reworkMinutes / t.periodMinutes) * 100) : 0}% of task time in the period · ${t.reworkTasks} rework task${t.reworkTasks === 1 ? "" : "s"}`}
            />
            <Tile
              label="Brands over estimate"
              value={String(t.brandsOver)}
              note={`of ${t.brandsWithEstimate} with estimated hours · ${t.brandsNoEstimate} with time but no estimate`}
              tone={t.brandsOver > 0 ? "bad" : undefined}
            />
          </div>

          <section className="overflow-hidden rounded-xl border bg-card">
            <div className="flex flex-wrap items-center gap-3 p-4">
              <span className="inline-flex overflow-hidden rounded-md border" role="group" aria-label="View">
                {(
                  [
                    ["estimate", "By brand"],
                    ["people", "By person"],
                    ["tasks", "By task"],
                    ["brands", "Brand hours"],
                  ] as const
                ).map(([value, label]) => (
                  <button
                    key={value}
                    type="button"
                    aria-pressed={view === value}
                    onClick={() => setView(value)}
                    className={cn("px-3 py-1 text-xs", view === value ? "bg-foreground text-background" : "bg-background hover:bg-muted")}
                  >
                    {label}
                  </button>
                ))}
              </span>
              <p className="min-w-0 flex-1 text-xs text-muted-foreground">
                {view === "estimate"
                  ? `A brand's estimated hours per month against all the time logged on it — on its tasks and as brand time — in ${months} (whole month${data.brandMonths.length === 1 ? "" : "s"}; the department filter doesn't apply). The hours are entered on the brand's page.`
                  : view === "people"
                    ? "Tasks each person logged time on in the period, with their rework time, iterations and on-time rate. Click a row for the tasks."
                    : view === "tasks"
                      ? "Each task with its reworks as one row: all the time spent and the time of each iteration, most time first."
                      : "Program, community and brand leads log hours per brand, not per task. This time counts against the brand's estimate too."}
              </p>
              <Thresholds settings={data.settings} />
            </div>
            {view === "estimate" ? <BrandEstimateTable data={data} /> : view === "people" ? <PeopleTable data={data} /> : view === "tasks" ? <TasksTable data={data} /> : <BrandHoursTable data={data} />}
          </section>

          <section className="rounded-xl border bg-card">
            <h2 className="p-4 pb-3 text-sm font-semibold">Needs attention</h2>
            <Flags data={data} />
          </section>
        </div>
      )}
    </div>
  );
}
