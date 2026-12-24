import { Fragment, useState, type ReactNode } from "react";
import { LuChevronDown, LuChevronRight, LuHourglass, LuSearch } from "react-icons/lu";
import { Link } from "react-router";

import { EmptyState, PageHeader, QueryError } from "@/components/globals/query-states";
import { ReportSkeleton } from "@/components/reports/report-shared";
import { Input } from "@/components/ui/input";
import { useHoursUsageReport } from "@/hooks/use-work-reports";
import { formatMinutes } from "@/lib/time";
import { cn } from "@/lib/utils";
import type { HoursUsageReport as Report } from "@/types";

// ---------------------------------------------------------------------------
// Planned vs actual hours (leadership). Projects: the planned hours against the time logged in
// the period — green within the plan, red over it — opening to the deliverable types and the
// people. People: where each person's time went. Going over never blocks anyone.
// ---------------------------------------------------------------------------

const th = "px-3 py-2 text-left text-xs font-semibold tracking-wide whitespace-nowrap text-muted-foreground uppercase";
const td = "px-3 py-2 align-middle";
const num = "px-3 py-2 text-right align-middle whitespace-nowrap tabular-nums";
const today = () => new Date().toISOString().slice(0, 10);
const monthStart = () => `${today().slice(0, 7)}-01`;
const money = (n: number) => `AED ${n.toLocaleString("en-US", { maximumFractionDigits: 0 })}`;

type ProjectRow = Report["projects"][number];
type Filter = "all" | "over" | "within" | "noPlan";

const sumOrNull = (list: Array<number | null | undefined>): number | null => {
  const known = list.filter((n): n is number => n !== null && n !== undefined);
  return known.length ? Math.round(known.reduce((n, c) => n + c, 0) * 100) / 100 : null;
};

/** Tile figures for the projects that match the current search. */
function totalsOf(projects: ProjectRow[]) {
  const withPlan = projects.filter((p) => p.plannedMinutes !== null);
  const over = withPlan.filter((p) => p.overMinutes > 0);
  const excess = over.map((p) => p.excessCost).filter((n): n is number => n !== null);
  return {
    plannedMinutes: withPlan.reduce((n, p) => n + p.plannedMinutes!, 0),
    actualMinutes: withPlan.reduce((n, p) => n + p.actualMinutes, 0),
    overMinutes: over.reduce((n, p) => n + p.overMinutes, 0),
    projectsOver: over.length,
    projectsNoPlan: projects.length - withPlan.length,
    noPlanMinutes: projects.filter((p) => p.plannedMinutes === null).reduce((n, p) => n + p.actualMinutes, 0),
    plannedCost: sumOrNull(projects.map((p) => p.plannedCost)),
    actualCost: sumOrNull(projects.filter((p) => p.plannedCost != null).map((p) => p.cost)),
    excessCost: excess.length ? Math.round(excess.reduce((n, c) => n + c, 0) * 100) / 100 : null,
    withPlan: withPlan.length,
  };
}

function Tile({ label, value, note, tone }: { label: string; value: string; note: string; tone?: "good" | "bad" }) {
  return (
    <div className="rounded-xl border bg-card p-4">
      <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">{label}</p>
      <p className={cn("mt-1 font-heading text-2xl font-semibold tabular-nums", tone === "good" && "text-emerald-600", tone === "bad" && "text-destructive")}>{value}</p>
      <p className="text-xs text-muted-foreground">{note}</p>
    </div>
  );
}

/** The time logged as a share of the plan: green within, red over. */
function UsageBar({ planned, actual }: { planned: number | null; actual: number }) {
  if (planned === null) return <span className="text-xs text-muted-foreground">No planned hours</span>;
  const pct = planned > 0 ? Math.round((actual / planned) * 100) : actual > 0 ? 999 : 0;
  const over = actual > planned;
  return (
    <div className="min-w-40">
      <div className="h-2 overflow-hidden rounded-full bg-muted" role="img" aria-label={`${pct > 900 ? "Over" : `${pct}%`} of the planned hours used`}>
        <div className={cn("h-full rounded-full", over ? "bg-destructive" : "bg-emerald-500")} style={{ width: `${Math.min(100, pct)}%` }} />
      </div>
      <p className={cn("mt-1 text-xs tabular-nums", over ? "font-medium text-destructive" : "text-muted-foreground")}>
        {pct > 900 ? "Over" : `${pct}%`} used{over ? ` · ${formatMinutes(actual - planned)} over` : ` · ${formatMinutes(planned - actual)} left`}
      </p>
    </div>
  );
}

function ProjectDetail({ project }: { project: ProjectRow }) {
  return (
    <div className="grid gap-4 bg-muted/30 px-4 py-3 lg:grid-cols-2">
      <div>
        <p className="mb-1.5 text-xs font-semibold tracking-wide text-muted-foreground uppercase">By deliverable type</p>
        {project.scope.length === 0 ? (
          <p className="text-sm text-muted-foreground">No tasks or time yet.</p>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b">
                <th className="py-1 text-left text-xs font-medium text-muted-foreground">Type</th>
                <th className="py-1 text-right text-xs font-medium text-muted-foreground">Tasks</th>
                <th className="py-1 text-right text-xs font-medium text-muted-foreground">Task estimates</th>
                <th className="py-1 text-right text-xs font-medium text-muted-foreground">Spent</th>
                <th className="py-1 text-right text-xs font-medium text-muted-foreground">Left / over</th>
              </tr>
            </thead>
            <tbody>
              {project.scope.map((s) => {
                const diff = s.estimateMinutes - s.minutes;
                return (
                  <tr key={s.label} className="border-b last:border-0">
                    <td className="py-1">{s.label}</td>
                    <td className="py-1 text-right tabular-nums">{s.tasks || "—"}</td>
                    <td className="py-1 text-right tabular-nums">{s.estimateMinutes ? formatMinutes(s.estimateMinutes) : "—"}</td>
                    <td className="py-1 text-right tabular-nums">{formatMinutes(s.minutes)}</td>
                    <td className={cn("py-1 text-right tabular-nums", s.estimateMinutes > 0 && diff < 0 && "font-medium text-destructive")}>
                      {s.estimateMinutes ? (diff < 0 ? `−${formatMinutes(-diff)}` : formatMinutes(diff)) : "—"}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        <p className="mt-1.5 text-[11px] text-muted-foreground">
          Task estimates so far: {formatMinutes(project.taskEstimateMinutes)}
          {project.plannedMinutes !== null ? ` of ${formatMinutes(project.plannedMinutes)} planned` : ""}.
        </p>
      </div>
      <div>
        <p className="mb-1.5 text-xs font-semibold tracking-wide text-muted-foreground uppercase">By role</p>
        {project.people.length === 0 ? (
          <p className="text-sm text-muted-foreground">No time logged in the period.</p>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b">
                <th className="py-1 text-left text-xs font-medium text-muted-foreground">Role</th>
                <th className="py-1 text-right text-xs font-medium text-muted-foreground">Spent</th>
                <th className="py-1 text-right text-xs font-medium text-muted-foreground">Share</th>
                <th className="py-1 text-right text-xs font-medium text-muted-foreground">Rate / hour</th>
                <th className="py-1 text-right text-xs font-medium text-muted-foreground">Cost</th>
              </tr>
            </thead>
            <tbody>
              {project.people.map((p) => (
                <tr key={p.id} className="border-b last:border-0">
                  <td className="py-1">
                    {p.name}
                    {(p.count ?? 1) > 1 && <span className="ml-1.5 text-xs text-muted-foreground">· {p.count} people</span>}
                  </td>
                  <td className="py-1 text-right tabular-nums">{formatMinutes(p.minutes)}</td>
                  <td className="py-1 text-right tabular-nums">{project.actualMinutes > 0 ? `${Math.round((p.minutes / project.actualMinutes) * 100)}%` : "—"}</td>
                  <td className="py-1 text-right tabular-nums">
                    {p.rate ? (
                      <>
                        {p.rate}
                        {p.rateSource === "agreed" && <span className="text-muted-foreground" title="Priced, at least in part, with the average rate agreed in the price builder (someone in this role has no rate of their own)"> *</span>}
                      </>
                    ) : (
                      "—"
                    )}
                  </td>
                  <td className="py-1 text-right tabular-nums">{p.cost === null ? <span className="text-muted-foreground">no rate</span> : money(p.cost)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {project.people.some((p) => p.rateSource === "agreed") && (
          <p className="mt-1.5 text-[11px] text-muted-foreground">* Priced, at least in part, with the average rate agreed in the price builder: someone in this role has no rate per hour of their own yet.</p>
        )}
        {project.overMinutes > 0 && project.excessCost !== null && (
          <p className="mt-1.5 text-xs">
            <span className="font-medium text-destructive">
              {formatMinutes(project.overMinutes)} over plan = {money(project.excessCost)}
            </span>{" "}
            <span className="text-muted-foreground">(hours over × the rate per hour of the people who logged the time)</span>
          </p>
        )}
      </div>
    </div>
  );
}

/** Planned vs actual hours (leadership): projects and people between two dates. */
export function HoursUsageReport({ nav }: { nav?: ReactNode } = {}) {
  const [from, setFrom] = useState(monthStart);
  const [to, setTo] = useState(today);
  const [tab, setTab] = useState<"projects" | "people">("projects");
  const [filter, setFilter] = useState<Filter>("all");
  const [q, setQ] = useState("");
  const [open, setOpen] = useState<Set<string>>(new Set());
  const report = useHoursUsageReport(from, to);
  const data: Report | undefined = report.data;

  const toggle = (id: string) =>
    setOpen((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  // The search looks at the project, its brand, the people who logged time on it and the roles.
  // On People it also looks at the brands that person logged time on, including brand-only time.
  const term = q.trim().toLowerCase();
  const hit = (...texts: Array<string | null | undefined>) => !term || texts.some((t) => (t ?? "").toLowerCase().includes(term));
  const searchedProjects = (data?.projects ?? []).filter((p) => hit(p.name, p.brand?.name, ...(p.peopleNames ?? []), ...p.people.map((r) => r.name)));
  const projects = searchedProjects.filter((p) => (filter === "all" ? true : filter === "noPlan" ? p.plannedMinutes === null : filter === "over" ? p.overMinutes > 0 : p.plannedMinutes !== null && p.overMinutes === 0));
  const people = (data?.people ?? []).filter((person) => hit(person.name, ...(person.brands ?? []), ...person.projects.map((p) => p.name)));
  const totals = totalsOf(searchedProjects);
  const ratesMissing = data ? data.totals.people - data.totals.peopleWithRate : 0;

  return (
    <div className="mx-auto w-full max-w-[1400px] space-y-4 px-4 py-8 sm:px-6 lg:px-8">
      <PageHeader
        title="Planned vs actual hours"
        description="The hours planned for each project against the time the team logged. Going over the plan does not block anyone; it is shown here in red."
        actions={
          <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
            <label className="flex items-center gap-2">
              From
              <Input type="date" value={from} max={to} onChange={(e) => e.target.value && setFrom(e.target.value)} className="h-8 w-40" />
            </label>
            <label className="flex items-center gap-2">
              To
              <Input type="date" value={to} min={from} onChange={(e) => e.target.value && setTo(e.target.value)} className="h-8 w-40" />
            </label>
          </div>
        }
      />
      {nav}
      <p className="rounded-lg border bg-card px-3 py-2 text-sm">
        <span className="font-medium">Planned hours come from the price builder</span> — the hours agreed with the client. They are entered on the brand (by hand or with
        &quot;Import price builder&quot;), every new project of the brand starts with that number, and the time logged is compared with it project by project.
      </p>
      {report.isError && !data ? (
        <QueryError title="Couldn't load the hours report" error={report.error} onRetry={() => void report.refetch()} />
      ) : !data ? (
        <ReportSkeleton />
      ) : (
        <div className={cn("space-y-4 transition-opacity", report.isPlaceholderData && "opacity-60")}>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Tile
              label="Planned vs actual"
              value={`${formatMinutes(totals.actualMinutes)} / ${formatMinutes(totals.plannedMinutes)}`}
              note={`${totals.withPlan} projects with planned hours · money: ${totals.actualCost == null ? "—" : money(totals.actualCost)} spent / ${totals.plannedCost == null ? "—" : money(totals.plannedCost)} planned`}
            />
            <Tile
              label="Projects over plan"
              value={String(totals.projectsOver)}
              note={totals.projectsOver ? `${formatMinutes(totals.overMinutes)} over in total` : "all within their planned hours"}
              tone={totals.projectsOver ? "bad" : "good"}
            />
            <Tile
              label="Cost of the hours over"
              value={totals.excessCost === null ? "—" : money(totals.excessCost)}
              note={totals.excessCost === null ? "no rates yet: import the brand's price builder" : "hours over × each person's rate per hour"}
              tone={totals.excessCost ? "bad" : undefined}
            />
            <Tile label="No planned hours" value={String(totals.projectsNoPlan)} note={`${formatMinutes(totals.noPlanMinutes)} logged on them`} />
          </div>
          {ratesMissing > 0 && (
            <p className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
              {ratesMissing} of the {data.totals.people} people who logged time have no rate per hour, so their time is not in the cost figures.
            </p>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="inline-flex rounded-lg border bg-card p-0.5" role="tablist" aria-label="View">
              {(["projects", "people"] as const).map((key) => (
                <button
                  key={key}
                  type="button"
                  role="tab"
                  aria-selected={tab === key}
                  onClick={() => setTab(key)}
                  className={cn("rounded-md px-3 py-1.5 text-sm font-medium", tab === key ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground")}
                >
                  {key === "projects" ? `Projects (${term ? projects.length : data.projects.length})` : `People (${term ? people.length : data.people.length})`}
                </button>
              ))}
            </div>
            <div className="relative ml-auto">
              <LuSearch aria-hidden className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                type="search"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="Search project, brand or person…"
                aria-label="Search project, brand or person"
                className="h-8 w-64 pl-7"
              />
            </div>
            {tab === "projects" && (
              <div className="flex flex-wrap gap-1.5 text-xs">
                {(
                  [
                    ["all", "All"],
                    ["over", "Over plan"],
                    ["within", "Within plan"],
                    ["noPlan", "No planned hours"],
                  ] as Array<[Filter, string]>
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    aria-pressed={filter === key}
                    onClick={() => setFilter(key)}
                    className={cn("rounded-full border px-2.5 py-1", filter === key ? "border-primary bg-primary/10 font-medium text-foreground" : "text-muted-foreground hover:text-foreground")}
                  >
                    {label}
                  </button>
                ))}
              </div>
            )}
          </div>

          {tab === "projects" ? (
            projects.length === 0 ? (
              <EmptyState icon={LuHourglass} title="No projects to show" description="No time was logged between these dates, or no project matches the filter or the search." />
            ) : (
              <div className="overflow-x-auto rounded-xl border bg-card">
                <table className="w-full min-w-[1080px] text-sm">
                  <thead>
                    <tr className="border-b bg-muted/40">
                      <th className={th}>Project</th>
                      <th className={cn(th, "text-right")}>Planned</th>
                      <th className={cn(th, "text-right")} title="The estimates on the project's tasks, added up">
                        Task estimates
                      </th>
                      <th className={cn(th, "text-right")}>Actual</th>
                      <th className={th}>Used</th>
                      <th className={cn(th, "text-right")} title="Planned hours × the average rate per hour agreed in the price builder (of the project, else of the brand)">
                        Planned cost
                      </th>
                      <th className={cn(th, "text-right")} title="The time logged × the rate per hour of each person (their own, else the agreed average rate)">
                        Actual cost
                      </th>
                      <th className={cn(th, "text-right")} title="Cost of the hours over the plan: hours over × the average rate of the time logged">
                        Cost over
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {projects.map((p) => {
                      const isOpen = open.has(p.id);
                      return (
                        <Fragment key={p.id}>
                          <tr className="border-b last:border-0 hover:bg-muted/30">
                            <td className={td}>
                              <button type="button" onClick={() => toggle(p.id)} aria-expanded={isOpen} className="flex items-start gap-1.5 text-left">
                                {isOpen ? <LuChevronDown aria-hidden className="mt-0.5 size-4 shrink-0" /> : <LuChevronRight aria-hidden className="mt-0.5 size-4 shrink-0" />}
                                <span>
                                  <span className="font-medium">{p.name}</span>
                                  <span className="block text-xs text-muted-foreground">{p.brand?.name ?? "No brand"}</span>
                                </span>
                              </button>
                            </td>
                            <td className={num}>
                              {p.plannedMinutes === null ? "—" : formatMinutes(p.plannedMinutes)}
                              {p.plannedSource === "brand" && <span className="block text-[11px] text-muted-foreground">brand&apos;s figure</span>}
                            </td>
                            <td className={cn(num, p.plannedMinutes !== null && p.taskEstimateMinutes > p.plannedMinutes && "text-destructive")}>
                              {p.taskEstimateMinutes ? formatMinutes(p.taskEstimateMinutes) : "—"}
                              {p.plannedMinutes !== null && p.taskEstimateMinutes > 0 && (
                                <span className="block text-[11px] text-muted-foreground">
                                  {p.taskEstimateMinutes > p.plannedMinutes
                                    ? `${formatMinutes(p.taskEstimateMinutes - p.plannedMinutes)} above plan`
                                    : `${formatMinutes(p.plannedMinutes - p.taskEstimateMinutes)} not on tasks yet`}
                                </span>
                              )}
                            </td>
                            <td className={cn(num, p.overMinutes > 0 && "font-medium text-destructive")}>{formatMinutes(p.actualMinutes)}</td>
                            <td className={td}>
                              <UsageBar planned={p.plannedMinutes} actual={p.actualMinutes} />
                            </td>
                            <td className={num}>{p.plannedCost == null ? <span className="text-muted-foreground">—</span> : money(p.plannedCost)}</td>
                            <td className={cn(num, p.plannedCost != null && p.cost !== null && p.cost > p.plannedCost && "font-medium text-destructive")}>
                              {p.cost === null ? <span className="text-muted-foreground">{p.actualMinutes > 0 ? "no rates" : "—"}</span> : money(p.cost)}
                            </td>
                            <td className={num}>
                              {p.overMinutes === 0 ? "—" : p.excessCost === null ? <span className="text-muted-foreground">no rates</span> : <span className="font-medium text-destructive">{money(p.excessCost)}</span>}
                            </td>
                          </tr>
                          {isOpen && (
                            <tr className="border-b last:border-0">
                              <td colSpan={8} className="p-0">
                                <ProjectDetail project={p} />
                                <p className="bg-muted/30 px-4 pb-3 text-xs">
                                  <Link to={`/projects/${p.id}`} className="font-medium text-primary hover:underline">
                                    Open the project
                                  </Link>
                                </p>
                              </td>
                            </tr>
                          )}
                        </Fragment>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )
          ) : people.length === 0 ? (
            <EmptyState icon={LuHourglass} title={term ? "Nobody matches the search" : "No time logged"} description={term ? "Try another name, brand or project." : "Nobody logged time between these dates."} />
          ) : (
            <div className="overflow-x-auto rounded-xl border bg-card">
              <table className="w-full min-w-[900px] text-sm">
                <thead>
                  <tr className="border-b bg-muted/40">
                    <th className={th}>Person</th>
                    <th className={cn(th, "text-right")}>Time logged</th>
                    <th className={cn(th, "text-right")}>On projects over plan</th>
                    <th className={cn(th, "text-right")}>Brand time</th>
                    <th className={cn(th, "text-right")}>Cost</th>
                    <th className={th}>Where it went</th>
                  </tr>
                </thead>
                <tbody>
                  {people.map((person) => {
                    const isOpen = open.has(`u:${person.id}`);
                    const shown = isOpen ? person.projects : person.projects.slice(0, 3);
                    return (
                      <tr key={person.id} className="border-b align-top last:border-0">
                        <td className={cn(td, "font-medium")}>{person.name}</td>
                        <td className={num}>{formatMinutes(person.minutes)}</td>
                        <td className={cn(num, person.overProjectMinutes > 0 && "text-destructive")}>{person.overProjectMinutes ? formatMinutes(person.overProjectMinutes) : "—"}</td>
                        <td className={num}>{person.brandMinutes ? formatMinutes(person.brandMinutes) : "—"}</td>
                        <td className={num}>
                          {person.cost === null ? <span className="text-muted-foreground">no rate</span> : money(person.cost)}
                          {person.cost !== null && (person.costMinutes ?? person.minutes) < person.minutes && (
                            <span className="block text-[11px] text-muted-foreground">for {formatMinutes(person.costMinutes)} of their time</span>
                          )}
                        </td>
                        <td className={td}>
                          {person.projects.length === 0 ? (
                            <span className="text-xs text-muted-foreground">Brand time only</span>
                          ) : (
                            <ul className="space-y-0.5 text-xs">
                              {shown.map((p) => (
                                <li key={p.id} className={cn(p.projectOver && "text-destructive")}>
                                  {p.name} · <span className="tabular-nums">{formatMinutes(p.minutes)}</span>
                                  {p.projectOver ? " (project over plan)" : ""}
                                </li>
                              ))}
                              {person.projects.length > 3 && (
                                <li>
                                  <button type="button" className="font-medium text-primary hover:underline" onClick={() => toggle(`u:${person.id}`)}>
                                    {isOpen ? "Show fewer" : `${person.projects.length - 3} more`}
                                  </button>
                                </li>
                              )}
                            </ul>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          <p className="text-xs text-muted-foreground">
            Planned hours are set on the project (taken from the brand&apos;s hours per month when the project is created); a project without its own figure is compared with its brand&apos;s. Actual
            = time logged between the two dates, approved and waiting. Time logged straight on a brand, without a project, is in the People view only.
          </p>
        </div>
      )}
    </div>
  );
}
