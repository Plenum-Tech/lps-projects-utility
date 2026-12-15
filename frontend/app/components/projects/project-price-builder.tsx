import { useRef, useState, type RefObject } from "react";
import { LuFileSpreadsheet } from "react-icons/lu";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useProjectPriceBuilderImport } from "@/hooks/use-projects";
import { cn } from "@/lib/utils";
import type { PriceBuilderRead } from "@/types";

const hoursText = (n: number) => `${Number.isInteger(n) ? n : n.toFixed(1)} h`;

/**
 * The project's own price builder workbook (.xlsx): read first (nothing saved) and shown by role
 * and item, then its hours are saved as the project's planned hours. Nazeer, the traffic
 * managers and leadership.
 */
export function ProjectPriceBuilder({ projectId, openRef }: { projectId: string; /** Opened from elsewhere (the project's … menu): no button of its own. */ openRef?: RefObject<(() => void) | null> }) {
  const importer = useProjectPriceBuilderImport(projectId);
  const picker = useRef<HTMLInputElement>(null);
  if (openRef) openRef.current = () => picker.current?.click();
  const [read, setRead] = useState<{ file: File; data: PriceBuilderRead; hours: string } | null>(null);
  const hours = read ? Number(read.hours) : 0;
  const invalid = !read || read.hours.trim() === "" || !Number.isFinite(hours) || hours < 0 || hours > 1_000_000;

  return (
    <>
      {!read && !openRef && (
        <Button type="button" variant="ghost" size="sm" disabled={importer.isPending} onClick={() => picker.current?.click()}>
          <LuFileSpreadsheet aria-hidden /> {importer.isPending ? "Reading…" : "Import price builder"}
        </Button>
      )}
      <input
        ref={picker}
        type="file"
        accept=".xlsx"
        className="hidden"
        aria-label="Price builder workbook of the project (.xlsx)"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) importer.mutate({ file }, { onSuccess: (data) => setRead({ file, data, hours: String(data.totalHours) }) });
        }}
      />
      {read && (
        <div className="space-y-2 rounded-md border bg-muted/30 p-2.5">
          <p className="text-xs">
            <span className="font-medium">{read.data.fileName}</span> — sheet {read.data.sheets.join(", ")}: <span className="font-medium">{hoursText(read.data.totalHours)}</span> agreed
            {read.data.blendedRate ? `, average AED ${Math.round(read.data.blendedRate)} per hour` : ""}.
          </p>
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <p className="mb-1 text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">By role</p>
              <ul className="max-h-36 space-y-0.5 overflow-y-auto text-xs">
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
              <ul className="max-h-36 space-y-0.5 overflow-y-auto text-xs">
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
              if (!invalid) importer.mutate({ file: read.file, apply: true, hours }, { onSuccess: () => setRead(null) });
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
              aria-label="Planned hours for the project from the price builder"
              aria-invalid={invalid || undefined}
            />
            <span className="text-xs text-muted-foreground">planned hours</span>
            <Button type="submit" size="sm" disabled={invalid || importer.isPending}>
              Save
            </Button>
            <Button type="button" size="sm" variant="outline" onClick={() => setRead(null)} disabled={importer.isPending}>
              Cancel
            </Button>
          </form>
          <p className="text-[11px] text-muted-foreground">The total is every hour on the sheet. Lower the number first if only part of it belongs to this project.</p>
        </div>
      )}
    </>
  );
}
