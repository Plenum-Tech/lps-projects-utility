import { useRef, useState } from "react";
import { LuFileSpreadsheet, LuPencil } from "react-icons/lu";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { usePriceBuilderImport, useSetBrandHours } from "@/hooks/use-brand-dashboard";
import type { PriceBuilderRead } from "@/types";
import { cn } from "@/lib/utils";

const hoursText = (n: number) => `${Number.isInteger(n) ? n : n.toFixed(1)} h`;

/** "86.5 / 120 h" with its tone: over the estimate is red, from 90% amber. */
export function hoursUse(estimated: number | null | undefined, logged: number) {
  if (estimated === null || estimated === undefined) return null;
  const percent = estimated > 0 ? Math.round((logged / estimated) * 100) : logged > 0 ? 999 : 0;
  return { percent, tone: percent > 100 ? "over" : percent >= 90 ? "near" : "ok" } as const;
}

/**
 * A brand's estimated hours per month against the hours logged in the month shown. Nazeer, the
 * traffic managers and leadership enter the figure (applied at once); everyone else only sees it.
 */
export function BrandHours({
  brandId,
  estimated,
  logged,
  monthName,
  canSet,
  priceBuilder,
}: {
  brandId: string;
  /** The price builder the hours were last read from. */
  priceBuilder?: { fileName: string; at: string; totalHours: number; blendedRate: number | null } | null;
  estimated: number | null | undefined;
  logged: number;
  monthName: string;
  canSet: boolean;
}) {
  const save = useSetBrandHours();
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState("");
  const use = hoursUse(estimated, logged);
  const parsed = value.trim() === "" ? null : Number(value);
  const invalid = parsed !== null && (!Number.isFinite(parsed) || parsed < 0 || parsed > 100000);

  const submit = (hours: number | null) => save.mutate({ id: brandId, hours }, { onSuccess: () => setEditing(false) });

  // Price builder (.xlsx): read it first (nothing saved), then use its hours.
  const importer = usePriceBuilderImport();
  const picker = useRef<HTMLInputElement>(null);
  const [read, setRead] = useState<{ file: File; data: PriceBuilderRead; hours: string } | null>(null);
  const readHours = read ? Number(read.hours) : 0;
  const readInvalid = !read || read.hours.trim() === "" || !Number.isFinite(readHours) || readHours < 0 || readHours > 100000;

  return (
    <div className="mt-3 max-w-xl rounded-lg border bg-card px-3 py-2.5 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p>
          <span className="font-medium">Estimated hours:</span>{" "}
          {estimated === null || estimated === undefined ? (
            <span className="text-muted-foreground">not entered</span>
          ) : (
            <span>{hoursText(estimated)} per month</span>
          )}
        </p>
        {canSet && !editing && !read && (
          <Button type="button" variant="ghost" size="sm" disabled={importer.isPending} onClick={() => picker.current?.click()}>
            <LuFileSpreadsheet aria-hidden /> {importer.isPending ? "Reading…" : "Import price builder"}
          </Button>
        )}
        <input
          ref={picker}
          type="file"
          accept=".xlsx"
          className="hidden"
          aria-label="Price builder workbook (.xlsx)"
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (file) importer.mutate({ id: brandId, file }, { onSuccess: (data) => setRead({ file, data, hours: String(data.totalHours) }) });
          }}
        />
        {canSet && !editing && !read && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => {
              setValue(estimated === null || estimated === undefined ? "" : String(estimated));
              setEditing(true);
            }}
          >
            <LuPencil aria-hidden /> {estimated === null || estimated === undefined ? "Enter" : "Change"}
          </Button>
        )}
      </div>
      {editing && (
        <form
          className="mt-2 flex flex-wrap items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (!invalid) submit(parsed);
          }}
        >
          <Input
            type="number"
            min={0}
            step="0.5"
            className="w-32"
            value={value}
            onChange={(event) => setValue(event.target.value)}
            placeholder="Hours"
            aria-label="Estimated hours per month"
            aria-invalid={invalid || undefined}
            autoFocus
          />
          <span className="text-xs text-muted-foreground">hours per month</span>
          <Button type="submit" size="sm" disabled={invalid || save.isPending}>
            Save
          </Button>
          <Button type="button" size="sm" variant="outline" onClick={() => setEditing(false)} disabled={save.isPending}>
            Cancel
          </Button>
          {estimated !== null && estimated !== undefined && (
            <Button type="button" size="sm" variant="ghost" onClick={() => submit(null)} disabled={save.isPending}>
              Clear
            </Button>
          )}
          {invalid && <p className="w-full text-xs text-destructive">Enter a number of hours, 0 or more.</p>}
        </form>
      )}
      {read && (
        <div className="mt-2 space-y-2 rounded-md border bg-muted/30 p-2.5">
          <p className="text-xs">
            <span className="font-medium">{read.data.fileName}</span> — sheet {read.data.sheets.join(", ")}: <span className="font-medium">{hoursText(read.data.totalHours)}</span> agreed
            {read.data.blendedRate ? `, average AED ${Math.round(read.data.blendedRate)} per hour` : ""}.
          </p>
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <p className="mb-1 text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">By role</p>
              <ul className="max-h-40 space-y-0.5 overflow-y-auto text-xs">
                {read.data.roles.map((r) => (
                  <li key={r.role} className="flex justify-between gap-2">
                    <span className="truncate">{r.role}</span>
                    <span className="shrink-0 tabular-nums">{hoursText(r.hours)}</span>
                  </li>
                ))}
              </ul>
            </div>
            <div>
              <p className="mb-1 text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">By item</p>
              <ul className="max-h-40 space-y-0.5 overflow-y-auto text-xs">
                {read.data.items.map((i, index) => (
                  <li key={`${i.sheet}-${index}`} className={cn("flex justify-between gap-2", i.hours === 0 && "text-muted-foreground")}>
                    <span className="truncate" title={i.details || i.item}>
                      {i.item}
                    </span>
                    <span className="shrink-0 tabular-nums">{i.hours ? hoursText(i.hours) : "no hours"}</span>
                  </li>
                ))}
              </ul>
            </div>
          </div>
          <form
            className="flex flex-wrap items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              if (!readInvalid) importer.mutate({ id: brandId, file: read.file, apply: true, hours: readHours }, { onSuccess: () => setRead(null) });
            }}
          >
            <span className="text-xs">Use</span>
            <Input
              type="number"
              min={0}
              step="0.5"
              className="h-8 w-28"
              value={read.hours}
              onChange={(event) => setRead({ ...read, hours: event.target.value })}
              aria-label="Estimated hours per month from the price builder"
              aria-invalid={readInvalid || undefined}
            />
            <span className="text-xs text-muted-foreground">hours per month</span>
            <Button type="submit" size="sm" disabled={readInvalid || importer.isPending}>
              Save
            </Button>
            <Button type="button" size="sm" variant="outline" onClick={() => setRead(null)} disabled={importer.isPending}>
              Cancel
            </Button>
          </form>
          <p className="text-[11px] text-muted-foreground">
            The total is every hour on the sheet. If it includes one-time items (an annual audit, for example), lower the number to the monthly figure before saving.
          </p>
        </div>
      )}
      <p className="mt-1.5 text-xs text-muted-foreground">
        <span className={cn("font-medium text-foreground", use?.tone === "over" && "text-destructive")}>{hoursText(logged)}</span> logged in {monthName}
        {use ? ` — ${use.percent > 900 ? "over" : `${use.percent}%`} of the estimate${use.tone === "over" ? ` (${hoursText(Math.round((logged - (estimated ?? 0)) * 10) / 10)} over)` : ""}` : ""}
        . Time on the brand&apos;s projects and brand time, approved and waiting.
      </p>
      {use && (
        <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-muted" role="img" aria-label={`${use.percent}% of the estimated hours used`}>
          <div
            className={cn("h-full rounded-full", use.tone === "over" ? "bg-destructive" : use.tone === "near" ? "bg-amber-500" : "bg-emerald-500")}
            style={{ width: `${Math.min(100, use.percent)}%` }}
          />
        </div>
      )}
      <p className="mt-1.5 text-[11px] text-muted-foreground">
        Entered by Nazeer, the traffic managers and leadership, by hand or from the price builder workbook. The same figure applies every month until it is changed.
        {priceBuilder ? ` Last read from "${priceBuilder.fileName}" (${hoursText(priceBuilder.totalHours)} agreed) on ${new Date(priceBuilder.at).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}.` : ""}
      </p>
    </div>
  );
}
