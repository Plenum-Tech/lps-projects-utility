import { Fragment, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router";
import { LuChevronDown, LuChevronRight, LuPlus, LuSearch, LuTags, LuTriangleAlert, LuUpload } from "react-icons/lu";

import { BrandFlowDialog } from "@/components/brands/brand-flow-dialog";
import { PlanLeads } from "@/components/brands/plan-leads";
import { MatchBadge } from "@/components/brands/scope-compare";
import { PlanEmailBanner } from "@/components/manpower/plan-send-banner";
import { AllocCell, CellLegend, cellTone, PendingPlanBanner, planVersionText, SaveBar, StatusDot, teamCell, useNameOf, usePlanEdits, type CellOption } from "@/components/brands/alloc-cell";
import { EmptyState, QueryError } from "@/components/globals/query-states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { useCurrentUser } from "@/hooks/use-auth";
import { useBrandOverview } from "@/hooks/use-brand-dashboard";
import { useScopeUnits } from "@/hooks/use-scope-units";
import { neededRoles } from "@/lib/brand-roles";
import { firstName, isSingleRole } from "@/lib/manpower";
import { cn } from "@/lib/utils";
import type { BrandChecks, BrandOverviewResponse, BrandSummary } from "@/types";

// ---------------------------------------------------------------------------
// Brands → Overview (checks per brand, least set up first) and Allocation
// (brands × plan roles, colour-only cells editing the month's manpower plan).
// Brands that aren't ready (no scope / not in the plan / no lead) are flagged in a banner.
// ---------------------------------------------------------------------------

type Filter = "all" | "noscope" | "nodocs" | "noplan" | "nolead";
const FILTERS: Array<[Filter, string]> = [
  ["all", "All"],
  ["noscope", "No scope"],
  ["nodocs", "No documents"],
  ["noplan", "Not in manpower plan"],
  ["nolead", "No lead"],
];
const CHECK: Record<Exclude<Filter, "all">, keyof BrandChecks> = { noscope: "scope", nodocs: "docs", noplan: "plan", nolead: "lead" };
const score = (b: BrandSummary) => Object.values(b.checks).filter(Boolean).length;

export const thisMonth = () => new Date().toISOString().slice(0, 7);

export function monthLabel(month: string) {
  return new Date(`${month}-01T00:00:00Z`).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
}

/** Month picker shared by the Brands tabs. */
export function MonthPicker({ month, onChange }: { month: string; onChange: (month: string) => void }) {
  return (
    <label className="flex items-center gap-2 text-sm">
      <span className="text-muted-foreground">Month</span>
      <Input type="month" value={month} onChange={(e) => e.target.value && onChange(e.target.value)} className="h-8 w-40" aria-label="Month" />
    </label>
  );
}

/** "New brand" (brand creators only — Nazeer; leadership approves). */
export function NewBrandButton() {
  const { data: user } = useCurrentUser();
  const [open, setOpen] = useState(false);
  if (!user?.access?.brandCreator) return null;
  return (
    <>
      <Button type="button" onClick={() => setOpen(true)}>
        <LuPlus aria-hidden /> New brand
      </Button>
      <BrandFlowDialog open={open} onOpenChange={setOpen} />
    </>
  );
}

function KpiCard({ label, value, of, on, onClick }: { label: string; value: number; of: number | null; on: boolean; onClick: () => void }) {
  const pct = of === null ? null : Math.round((100 * value) / Math.max(1, of));
  const bar = pct === null ? "" : pct < 34 ? "bg-red-600 dark:bg-red-400" : pct < 67 ? "bg-amber-500" : "bg-emerald-600 dark:bg-emerald-400";
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      className={cn("rounded-xl border bg-card p-3 text-left text-card-foreground transition-colors hover:bg-muted/40", on && "ring-2 ring-primary")}
    >
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="text-2xl font-bold tabular-nums">
        {value}
        {of !== null && <span className="ml-1 text-xs font-normal text-muted-foreground">/ {of}</span>}
      </p>
      {pct !== null && (
        <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-muted">
          <i className={cn("block h-full", bar)} style={{ width: `${pct}%` }} />
        </div>
      )}
    </button>
  );
}

/**
 * Brands of one organisation sit together under its heading; a brand without one stands
 * alone. A brand named after its organisation (old "ENOC") isn't one of its brands: it is
 * kept aside as `orgBrand` (its projects still need moving to a brand).
 */
export function groupByOrg<T extends { name: string; organisation: string }>(list: T[]): Array<{ org: string; brands: T[]; orgBrand?: T }> {
  const out: Array<{ org: string; brands: T[]; orgBrand?: T }> = [];
  const byOrg = new Map<string, (typeof out)[number]>();
  for (const b of list) {
    const key = b.organisation.trim().toLowerCase();
    if (!key) {
      out.push({ org: "", brands: [b] });
      continue;
    }
    let g = byOrg.get(key);
    if (!g) {
      g = { org: b.organisation.trim(), brands: [] };
      byOrg.set(key, g);
      out.push(g);
    }
    if (b.name.trim().toLowerCase() === key) g.orgBrand = b;
    else g.brands.push(b);
  }
  // A brand named like its organisation is "the organisation itself" only when the organisation has
  // other brands (ENOC → Zoom, Autopro…). Alone (C4, MAHE, GITEX…), it's just a brand: a normal row.
  return out
    .map((g) => (g.orgBrand && g.brands.length === 0 ? { org: "", brands: [g.orgBrand] } : g))
    .filter((g) => g.brands.length || g.orgBrand);
}

/** "ENOC - Zoom" under the ENOC heading → "Zoom" (the organisation is already on the heading). */
export function shortName(name: string, org: string): string {
  if (!name.toLowerCase().startsWith(org.toLowerCase())) return name;
  const rest = name.slice(org.length).replace(/^\s*[-–:|]\s*/, "");
  return rest && rest !== name.slice(org.length) ? rest.trim() : name;
}

/** Active in the month: in its live manpower plan, or with a project running in it. */
const isActiveIn = (b: { checks: BrandChecks; current: unknown[] }) => b.checks.plan || b.current.length > 0;

export function BrandsOverview({ month, data, isPending, error, refetch }: { month: string; data: BrandOverviewResponse | undefined; isPending: boolean; error: unknown; refetch: () => void }) {
  const navigate = useNavigate();
  const [filter, setFilter] = useState<Filter>("all");
  const [showAll, setShowAll] = useState(false);
  const [q, setQ] = useState("");
  // Brands not active in the month: collapsed until opened (a search shows them).
  const [showInactive, setShowInactive] = useState(false);
  // The active brands can be folded away the same way (open until closed; a search shows them).
  const [showActive, setShowActive] = useState(true);

  // Active brands, plus every brand of an organisation with an active brand (ENOC → Zoom, Autopro, Tasjeel …).
  const base = useMemo(() => {
    const all = data?.brands ?? [];
    if (showAll) return all;
    const orgs = new Set(all.filter((b) => b.active && b.organisation).map((b) => b.organisation.toLowerCase()));
    return all.filter((b) => b.active || (b.organisation && orgs.has(b.organisation.toLowerCase())));
  }, [data, showAll]);
  const list = useMemo(() => {
    const term = q.trim().toLowerCase();
    // A search looks through every brand (also those without current projects, e.g. just created).
    return (term ? (data?.brands ?? []) : base)
      .filter((b) => !term || b.name.toLowerCase().includes(term) || b.organisation.toLowerCase().includes(term))
      .filter((b) => filter === "all" || !b.checks[CHECK[filter]])
      .sort((a, b) => score(a) - score(b) || b.current.length - a.current.length || a.name.localeCompare(b.name));
  }, [base, data, q, filter]);

  const inactiveOpen = showInactive || q.trim() !== "";
  const activeOpen = showActive || q.trim() !== "";
  // Active this month = in the month's live manpower plan (its latest approved version) or with a
  // project running in the month; the other valid brands are listed below a divider.
  const sections = useMemo(
    () => [
      { idle: false, groups: groupByOrg(list.filter(isActiveIn)) },
      { idle: true, groups: groupByOrg(list.filter((b) => !isActiveIn(b))) },
    ],
    [list]
  );

  if (error && !data) return <QueryError title="Couldn't load the brands" error={error} onRetry={refetch} />;
  if (isPending && !data) return <Skeleton className="h-96 w-full" />;
  const n = base.length;
  const count = (k: keyof BrandChecks) => base.filter((b) => b.checks[k]).length;
  const pick = (f: Filter) => setFilter(filter === f && f !== "all" ? "all" : f);

  // Brands (not pitches) that aren't ready for new projects: a scope and a lead are needed
  // (brands carry over month to month; the plan is copied on the 1st).
  const blockable = base.filter((b) => !b.isPitch && b.status !== "rejected");
  const noScope = blockable.filter((b) => !b.checks.scope).length;
  const noLead = blockable.filter((b) => !b.checks.lead).length;
  const notReady = blockable.filter((b) => !b.checks.scope || !b.checks.lead).length;
  const fix: Array<{ n: number; text: string; filter: Filter }> = [
    { n: noScope, text: "no scope", filter: "noscope" },
    { n: noLead, text: "no lead", filter: "nolead" },
  ];

  return (
    <div className="space-y-3">
      {notReady > 0 && (
        <div role="status" className="flex flex-wrap items-center gap-3 rounded-xl border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-900 dark:border-red-900 dark:bg-red-950/60 dark:text-red-200">
          <LuTriangleAlert aria-hidden className="size-5 shrink-0" />
          <p className="min-w-0 flex-1">
            <span className="font-semibold">
              {notReady} brand{notReady === 1 ? " isn't" : "s aren't"} ready for new projects.
            </span>{" "}
            A brand needs a scope and a lead. Upload the scope on the brand page (.docx, PDF, image or Excel; it&apos;s read automatically) and set the
            lead.
          </p>
          <div className="flex flex-wrap gap-2">
            {fix
              .filter((f) => f.n > 0)
              .map((f) => (
                <Button key={f.filter} type="button" size="sm" variant="outline" className="border-red-300 bg-transparent dark:border-red-800" onClick={() => setFilter(f.filter)}>
                  {f.n} {f.text}
                </Button>
              ))}
          </div>
        </div>
      )}
      <div className="grid grid-cols-2 gap-2.5 md:grid-cols-4">
        {/* Active = in the month's live manpower plan or with a project this month, out of every valid brand. */}
        <KpiCard label={`Active in ${monthLabel(month)} (plan or projects)`} value={base.filter(isActiveIn).length} of={n} on={filter === "all"} onClick={() => setFilter("all")} />
        <KpiCard label="With scope" value={count("scope")} of={n} on={filter === "noscope"} onClick={() => pick("noscope")} />
        <KpiCard label="With documents" value={count("docs")} of={n} on={filter === "nodocs"} onClick={() => pick("nodocs")} />
        <KpiCard label="With a lead" value={count("lead")} of={n} on={filter === "nolead"} onClick={() => pick("nolead")} />
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border bg-card p-3">
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filter">
          {FILTERS.map(([f, label]) => (
            <button
              key={f}
              type="button"
              aria-pressed={filter === f}
              onClick={() => setFilter(f)}
              className={cn("rounded-full border px-2.5 py-0.5 text-xs", filter === f ? "border-primary bg-primary/10 font-medium text-primary" : "hover:bg-muted")}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-1.5 text-xs">
            <input type="checkbox" className="size-4 accent-primary" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} />
            All {data?.brands.length ?? 0} brands
          </label>
          <div className="relative">
            <LuSearch aria-hidden className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search brands…" aria-label="Search brands" className="h-8 w-52 pl-7" />
          </div>
        </div>
      </div>

      {list.length === 0 ? (
        <EmptyState icon={LuTags} title="No brands match" description={showAll ? "Try another filter or search." : `No active brand in ${monthLabel(month)} matches. Tick “All brands” to see the rest.`} />
      ) : (
        <div className="overflow-x-auto rounded-xl border bg-card">
          <table className="w-full min-w-[66rem] text-sm">
            <thead className="text-xs text-muted-foreground uppercase">
              <tr className="border-b text-left">
                <th className="px-3 py-2 font-medium">Brand</th>
                <th className="px-3 py-2 font-medium">Scope</th>
                <th className="px-3 py-2 font-medium">Documents</th>
                <th className="px-3 py-2 font-medium">Manpower plan</th>
                <th className="px-3 py-2 font-medium">Team</th>
                <th className="px-3 py-2 font-medium">Lead(s)</th>
                <th className="px-3 py-2 font-medium" title="Program · Creative · Production Lead, from the month's manpower plan">Plan leads</th>
                <th className="px-3 py-2 font-medium">Current projects</th>
                <th className="px-3 py-2 font-medium" title="Hours logged on the brand in the month against its estimated hours per month">Hours (logged / estimated)</th>
              </tr>
            </thead>
            <tbody>
              {sections.map((section) => (
                <Fragment key={section.idle ? "idle" : "current"}>
                {!section.idle && section.groups.length > 0 && (
                  <tr
                    className="cursor-pointer border-b bg-muted hover:bg-muted/70"
                    onClick={() => setShowActive((v) => !v)}
                    aria-expanded={activeOpen}
                  >
                    <td colSpan={9} className="px-3 py-2 text-xs font-medium text-muted-foreground">
                      <span className="inline-flex items-center gap-1.5">
                        {activeOpen ? <LuChevronDown aria-hidden className="size-4" /> : <LuChevronRight aria-hidden className="size-4" />}
                        Active in {monthLabel(month)} — in the month&apos;s manpower plan or with projects · {list.filter(isActiveIn).length} brands
                        <span className="font-normal text-primary">{activeOpen ? "Hide" : "Show"}</span>
                      </span>
                    </td>
                  </tr>
                )}
                {section.idle && section.groups.length > 0 && (
                  <tr
                    className="cursor-pointer border-b bg-muted hover:bg-muted/70"
                    onClick={() => setShowInactive((v) => !v)}
                    aria-expanded={inactiveOpen}
                  >
                    <td colSpan={9} className="px-3 py-2 text-xs font-medium text-muted-foreground">
                      <span className="inline-flex items-center gap-1.5">
                        {inactiveOpen ? <LuChevronDown aria-hidden className="size-4" /> : <LuChevronRight aria-hidden className="size-4" />}
                        Inactive in {monthLabel(month)} — not in the month&apos;s manpower plan, no projects · {list.filter((b) => !isActiveIn(b)).length} brands
                        <span className="font-normal text-primary">{inactiveOpen ? "Hide" : "Show"}</span>
                      </span>
                    </td>
                  </tr>
                )}
              {(section.idle ? inactiveOpen : activeOpen) && section.groups.map((g) => (
                <Fragment key={g.org || g.brands[0]!._id}>
                {g.org && (
                  <tr className="border-b bg-muted/50">
                    <td colSpan={9} className="px-3 py-1.5 text-xs">
                      <span className="font-semibold text-foreground">{g.org}</span>
                      <span className="ml-1.5 text-muted-foreground">· organisation · {g.brands.length} brand{g.brands.length === 1 ? "" : "s"}</span>
                      {g.orgBrand && g.orgBrand.projectCount > 0 && (
                        <Link
                          to={`/brands/${g.orgBrand._id}?month=${month}`}
                          className="ml-2 font-medium text-red-700 hover:underline dark:text-red-400"
                          title={`These projects are on "${g.orgBrand.name}" itself — move each one to its brand`}
                        >
                          {g.orgBrand.projectCount} project{g.orgBrand.projectCount === 1 ? "" : "s"} not on a brand yet →
                        </Link>
                      )}
                    </td>
                  </tr>
                )}
                {g.brands.map((b) => (
                <tr
                  key={b._id}
                  className="cursor-pointer border-b last:border-0 hover:bg-muted/40"
                  onClick={() => void navigate(`/brands/${b._id}?month=${month}`)}
                >
                  <td className={cn("px-3 py-2", g.org && "pl-7")}>
                    <Link to={`/brands/${b._id}?month=${month}`} className="font-semibold hover:underline" onClick={(e) => e.stopPropagation()}>
                      {g.org ? shortName(b.name, g.org) : b.name}
                    </Link>
                    {b.status === "pending" && <Badge variant="outline" className="ml-2">waiting for approval</Badge>}
                    {b.monthlyRetainer && (
                      <Badge variant="outline" className="ml-2" title="Gets a new project on the 1st of each month">
                        Monthly retainer
                      </Badge>
                    )}
                    {b.organisation && !g.org && b.organisation.trim().toLowerCase() !== b.name.trim().toLowerCase() && (
                      <p className="text-xs text-muted-foreground">{b.organisation}</p>
                    )}
                  </td>
                  <td className="px-3 py-2">
                    <span className="inline-flex items-center gap-1.5"><StatusDot ok={b.checks.scope} />{b.checks.scope ? `${b.scopeItems.length} item${b.scopeItems.length === 1 ? "" : "s"}` : "no scope"}</span>
                    {b.scopeMatch && (
                      <span className="ml-1.5">
                        <MatchBadge
                          score={b.scopeMatch.score}
                          title={`Matches the agreement: ${b.scopeMatch.score}/100${b.scopeMatch.missing.length ? ` · ${b.scopeMatch.missing.length} missing` : ""}${b.scopeMatch.extra.length ? ` · ${b.scopeMatch.extra.length} extra` : ""}${b.scopeMatch.changed.length ? ` · ${b.scopeMatch.changed.length} changed` : ""}`}
                        />
                      </span>
                    )}
                    {!b.checks.scope && !b.isPitch && (
                      <Link
                        to={`/brands/${b._id}?month=${month}#scope`}
                        onClick={(e) => e.stopPropagation()}
                        className="mt-0.5 flex items-center gap-1 text-xs font-medium text-primary hover:underline"
                      >
                        <LuUpload aria-hidden className="size-3" /> Add scope
                      </Link>
                    )}
                  </td>
                  <td className="px-3 py-2">
                    <span className="inline-flex items-center gap-1.5"><StatusDot ok={b.checks.docs} />{b.checks.docs ? b.scopeFiles : "none"}</span>
                    {b.projectFiles > 0 && <span className="ml-1.5 text-xs text-muted-foreground">({b.projectFiles} on projects)</span>}
                  </td>
                  <td className="px-3 py-2"><span className="inline-flex items-center gap-1.5"><StatusDot ok={b.checks.plan} />{b.checks.plan ? `${b.planLines.length} line${b.planLines.length === 1 ? "" : "s"}` : "not linked"}</span></td>
                  <td className="px-3 py-2 tabular-nums">{b.people || "—"}</td>
                  <td className="px-3 py-2">
                    <span className="inline-flex items-center gap-1.5">
                      <StatusDot ok={b.checks.lead} />
                      {b.leads.length ? b.leads.map((l) => firstName(l.name)).join(", ") : "none"}
                    </span>
                  </td>
                  <td className="px-3 py-2">
                    <PlanLeads roles={b.roles} short className="max-w-[16rem]" />
                  </td>
                  <td className="px-3 py-2 tabular-nums">{b.current.length}</td>
                  <td className="px-3 py-2 tabular-nums whitespace-nowrap">
                    {b.estimatedHours === null || b.estimatedHours === undefined ? (
                      <span className="text-muted-foreground">{b.loggedHours ? `${b.loggedHours} h / —` : "—"}</span>
                    ) : (
                      <span className={(b.loggedHours ?? 0) > b.estimatedHours ? "font-medium text-destructive" : undefined}>
                        {b.loggedHours ?? 0} / {b.estimatedHours} h
                      </span>
                    )}
                  </td>
                </tr>
                ))}
                </Fragment>
              ))}
                </Fragment>
              ))}
            </tbody>
          </table>
          <p className="border-t px-3 py-2 text-xs text-muted-foreground">{list.length} shown · red dot / “not set” = missing (flag only — nothing is blocked)</p>
        </div>
      )}
    </div>
  );
}

/** Pool for a role: people holding it somewhere in the month's plan, least busy first. */
export function poolOptions(data: Pick<BrandOverviewResponse, "pool" | "people" | "names">, role: string, brandsOf: (id: string) => number): CellOption[] {
  return (data.pool[role] ?? [])
    .map((id) => ({ id, name: data.people[id]?.name ?? data.names?.[id] ?? "Unknown", brands: brandsOf(id) }))
    .sort((a, b) => a.brands - b.brands || a.name.localeCompare(b.name));
}

export function BrandsAllocation({ month, data, isPending, error, refetch }: { month: string; data: BrandOverviewResponse | undefined; isPending: boolean; error: unknown; refetch: () => void }) {
  // A non-leader's edits start from the version waiting for approval (their earlier changes show and add up).
  const edits = usePlanEdits(month, Boolean(data?.canEditPlan), !data?.planSavesApproved ? (data?.pendingPlan?.version ?? null) : null);
  const nameOf = useNameOf(data?.names, data?.people);
  const scopeUnits = useScopeUnits();
  const [showAll, setShowAll] = useState(false);
  const [q, setQ] = useState("");
  const roles = data?.roles ?? [];
  const brands = useMemo(() => {
    const term = q.trim().toLowerCase();
    return (data?.brands ?? [])
      .filter((b) => b.status !== "rejected")
      .filter((b) => (showAll ? true : b.active && (b.checks.plan || b.checks.scope || b.current.length > 0 || Boolean(b.organisation))))
      .filter((b) => !term || b.name.toLowerCase().includes(term) || b.organisation.toLowerCase().includes(term))
      .sort((a, b) => (a.organisation || a.name).localeCompare(b.organisation || b.name) || a.name.localeCompare(b.name));
  }, [data, showAll, q]);
  const groups = useMemo(() => groupByOrg(brands), [brands]);
  const onBrand = useMemo(() => {
    const map = new Map<string, Set<string>>();
    for (const b of data?.brands ?? []) map.set(b._id, new Set(Object.values(b.roles).flatMap((l) => l.map((p) => p._id))));
    return map;
  }, [data]);

  if (error && !data) return <QueryError title="Couldn't load the allocation" error={error} onRetry={refetch} />;
  if (isPending || !data) return <Skeleton className="h-96 w-full" />;
  const max = data.max;
  const brandsOf = (id: string) => (data.people[id]?.brands ?? 0) + edits.brandDelta(id, (brand) => onBrand.get(brand)?.has(id) ?? false);
  const brandInfo = new Map((data.brands ?? []).map((b) => [b._id, { name: b.name, isPitch: b.isPitch }]));

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border bg-card p-3">
        <CellLegend max={max} pending={Boolean(data.pendingPlan)} />
        <div className="flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-1.5 text-xs">
            <input type="checkbox" className="size-4 accent-primary" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} />
            All brands
          </label>
          <Input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search brands…" aria-label="Search brands" className="h-8 w-48" />
        </div>
        <p className="w-full text-xs text-muted-foreground">
          {data.canEditPlan
            ? `Click a cell → pick from the dropdown right there. Same people as the Manpower plan (${monthLabel(month)}: ${planVersionText(data.planVersion, data.pendingPlan)}).`
            : `Same people as the Manpower plan (${monthLabel(month)}: ${planVersionText(data.planVersion, data.pendingPlan)}). Only leadership and Nazeer change it.`}
        </p>
      </div>
      {data.planNotice && <PlanEmailBanner month={month} notice={data.planNotice} />}
      {data.pendingPlan && <PendingPlanBanner pending={data.pendingPlan} savesApproved={data.planSavesApproved} month={month} canSend={Boolean(data.canEditPlan)} />}
      <div className="overflow-x-auto rounded-xl border bg-card">
        <table className="w-full text-sm">
          <thead className="text-xs text-muted-foreground">
            <tr className="border-b text-left">
              <th className="sticky left-0 z-10 bg-card px-3 py-2 font-medium">Brand</th>
              {roles.map((r) => (
                <th key={r.key} className="px-1.5 py-2 font-medium whitespace-nowrap">{r.label}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {groups.map((g) => (
              <Fragment key={g.org || g.brands[0]!._id}>
              {g.org && (
                <tr className="border-b bg-muted/50">
                  <td className="sticky left-0 z-10 bg-muted px-3 py-1.5 text-xs whitespace-nowrap">
                    <span className="font-semibold">{g.org}</span>
                    <span className="ml-1.5 text-muted-foreground">· {g.brands.length} brand{g.brands.length === 1 ? "" : "s"}</span>
                  </td>
                  <td colSpan={roles.length} />
                </tr>
              )}
              {g.brands.map((b) => {
              const need = neededRoles(b.scopeItems, [], scopeUnits);
              return (
                <tr key={b._id} className="border-b last:border-0">
                  <td className={cn("sticky left-0 z-10 bg-card px-3 py-1.5 whitespace-nowrap", g.org && "pl-7")}>
                    <span className="inline-flex items-center gap-1.5">
                      <Link to={`/brands/${b._id}?month=${month}`} className="font-semibold hover:underline">{g.org ? shortName(b.name, g.org) : b.name}</Link>
                      <StatusDot ok={b.checks.scope} label={b.checks.scope ? "Has a scope" : "No scope"} />
                      {new Set(b.planLines.map((l) => l.name.replace(/\s+/g, " ").trim().toLowerCase())).size < b.planLines.length && (
                        <span className="rounded bg-amber-100 px-1.5 py-px text-xs font-medium text-amber-800 dark:bg-amber-500/15 dark:text-amber-300" title="The brand has two plan lines with the same name — remove one on the Manpower plan page">
                          duplicate line
                        </span>
                      )}
                    </span>
                  </td>
                  {roles.map((r) => {
                    // Shown (and edited from): the proposed people when a plan version waits for approval.
                    const { current, approved, pending } = teamCell(b, r.key);
                    const people = edits.get(b._id, r.key, current);
                    const isNeeded = need.has(r.key) && !(b.pending?.notNeeded ?? b.notNeeded).includes(r.key);
                    return (
                      <td key={r.key} className="px-1 py-1">
                        <AllocCell
                          label={`${r.label} for ${b.name}`}
                          people={people}
                          nameOf={nameOf}
                          options={poolOptions(data, r.key, brandsOf)}
                          tone={cellTone(people, isNeeded, brandsOf, max)}
                          editable={data.canEditPlan && b.status !== "rejected"}
                          edited={edits.isEdited(b._id, r.key)}
                          pending={pending && !edits.isEdited(b._id, r.key)}
                          approved={approved}
                          brandsOf={brandsOf}
                          single={isSingleRole(r.key)}
                          onChange={(ids) => edits.set(b._id, r.key, current, ids)}
                        />
                      </td>
                    );
                  })}
                </tr>
              );
              })}
              </Fragment>
            ))}
          </tbody>
        </table>
        {brands.length === 0 && <p className="p-4 text-sm text-muted-foreground">No brands to show. Tick “All brands”.</p>}
      </div>
      <SaveBar
        count={edits.count}
        ready={edits.ready}
        saving={edits.save.isPending}
        onReset={edits.reset}
        onSave={() => edits.submit(brandInfo, `Brands → Allocation: ${edits.count} change${edits.count === 1 ? "" : "s"}`, refetch)}
      />
    </div>
  );
}

/** The overview data for both tabs. */
export function useBrandsMonth(month: string) {
  return useBrandOverview(month);
}
