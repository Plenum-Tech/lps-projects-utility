import { useState } from "react";
import { LuPencil } from "react-icons/lu";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useSetProjectPlannedHours } from "@/hooks/use-projects";

/**
 * Set / change a project's planned hours (Nazeer, the traffic managers and leadership). Applied
 * at once; going over the figure never blocks anyone.
 */
export function PlannedHoursEditor({ projectId, hours }: { projectId: string; hours: number | null }) {
  const save = useSetProjectPlannedHours(projectId);
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState("");
  const parsed = value.trim() === "" ? null : Number(value);
  const invalid = parsed !== null && (!Number.isFinite(parsed) || parsed < 0 || parsed > 1_000_000);
  const submit = (next: number | null) => save.mutate(next, { onSuccess: () => setEditing(false) });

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
