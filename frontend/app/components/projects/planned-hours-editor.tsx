import { useState } from "react";
import { LuPencil } from "react-icons/lu";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useSetProjectPlannedHours } from "@/hooks/use-projects";
import { cn } from "@/lib/utils";

/**
 * Set / change a project's planned hours (Nazeer, the traffic managers and leadership). Applied
 * at once; going over the figure never blocks anyone.
 */
export function PlannedHoursEditor({ projectId, hours, inline }: { projectId: string; hours: number | null; inline?: boolean }) {
  const save = useSetProjectPlannedHours(projectId);
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState("");
  const parsed = value.trim() === "" ? null : Number(value);
  const invalid = parsed !== null && (!Number.isFinite(parsed) || parsed < 0 || parsed > 1_000_000);
  const submit = (next: number | null) => save.mutate(next, { onSuccess: () => setEditing(false) });

  if (inline) return <PlannedHoursBox projectId={projectId} hours={hours} />;
  if (!editing) {
    return (
      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={() => {
          setValue(hours === null ? "" : String(hours));
          setEditing(true);
        }}
      >
        <LuPencil aria-hidden /> {hours === null ? "Set planned hours" : "Change planned hours"}
      </Button>
    );
  }
  return (
    <form
      className="flex flex-wrap items-center gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (!invalid) submit(parsed);
      }}
    >
      <Input
        type="number"
        min={0}
        step="0.5"
        className="h-8 w-28"
        value={value}
        onChange={(event) => setValue(event.target.value)}
        placeholder="Hours"
        aria-label="Planned hours for the project"
        aria-invalid={invalid || undefined}
        autoFocus
      />
      <Button type="submit" size="sm" disabled={invalid || save.isPending}>
        Save
      </Button>
      <Button type="button" size="sm" variant="outline" onClick={() => setEditing(false)} disabled={save.isPending}>
        Cancel
      </Button>
      {hours !== null && (
        <Button type="button" size="sm" variant="ghost" onClick={() => submit(null)} disabled={save.isPending}>
          Clear
        </Button>
      )}
      {invalid && <p className="w-full text-xs text-destructive">Enter a number of hours, 0 or more.</p>}
    </form>
  );
}

/** The planned hours as a box that is always there: type the figure, Save (empty = no planned hours). */
function PlannedHoursBox({ projectId, hours }: { projectId: string; hours: number | null }) {
  const save = useSetProjectPlannedHours(projectId);
  const current = hours === null ? "" : String(hours);
  const [value, setValue] = useState(current);
  const [seen, setSeen] = useState(current);
  // A new figure from the server (saved, price builder import) replaces what is in the box.
  if (seen !== current) {
    setSeen(current);
    setValue(current);
  }
  const parsed = value.trim() === "" ? null : Number(value);
  const invalid = parsed !== null && (!Number.isFinite(parsed) || parsed < 0 || parsed > 1_000_000);
  const dirty = value.trim() !== current;
  return (
    <form
      className="flex items-center gap-1.5"
      onSubmit={(event) => {
        event.preventDefault();
        if (!invalid && dirty) save.mutate(parsed);
      }}
    >
      <Input
        type="number"
        min={0}
        step="0.5"
        className={cn("h-9 w-20 font-heading text-lg font-semibold tabular-nums", current === "" && !dirty && "border-destructive placeholder:text-destructive/70")}
        value={value}
        onChange={(event) => setValue(event.target.value)}
        placeholder="—"
        title="Planned hours for the project. Empty = none. Going over never blocks anyone."
        aria-label="Planned hours for the project"
        aria-invalid={invalid || undefined}
      />
      <span className="text-sm text-muted-foreground">h</span>
      {dirty && (
        <Button type="submit" size="sm" disabled={invalid || save.isPending}>
          Save
        </Button>
      )}
    </form>
  );
}
