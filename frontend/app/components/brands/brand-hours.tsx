import { useState } from "react";
import { LuPencil } from "react-icons/lu";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useSetBrandHours } from "@/hooks/use-brand-dashboard";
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
}: {
  brandId: string;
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
        {canSet && !editing && (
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
      <p className="mt-1.5 text-[11px] text-muted-foreground">Entered by Nazeer, the traffic managers and leadership. The same figure applies every month until it is changed.</p>
    </div>
  );
}
