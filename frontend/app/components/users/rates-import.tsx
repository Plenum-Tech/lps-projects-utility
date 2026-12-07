import { useRef, useState } from "react";
import { LuFileSpreadsheet } from "react-icons/lu";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useRatesImport, type RatesImportRead } from "@/hooks/use-users";

/**
 * Rates per hour from a workbook (.xlsx with a "Rate" column and an "Email" or "Name" column):
 * the file is read first (nothing saved) and shown, then saved on the people matched.
 */
export function RatesImportButton() {
  const importer = useRatesImport();
  const picker = useRef<HTMLInputElement>(null);
  const [read, setRead] = useState<{ file: File; data: RatesImportRead } | null>(null);
  const data = read?.data;

  return (
    <>
      <Button type="button" variant="outline" disabled={importer.isPending} onClick={() => picker.current?.click()}>
        <LuFileSpreadsheet aria-hidden />
        {importer.isPending && !read ? "Reading…" : "Import rates"}
      </Button>
      <input
        ref={picker}
        type="file"
        accept=".xlsx"
        className="hidden"
        aria-label="Rates per hour workbook (.xlsx)"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) importer.mutate({ file }, { onSuccess: (result) => setRead({ file, data: result }) });
        }}
      />
      <Dialog open={read !== null} onOpenChange={(open) => !open && !importer.isPending && setRead(null)}>
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>Import rates per hour</DialogTitle>
            <DialogDescription>
              {data
                ? `${data.fileName}: ${data.matched.length} ${data.matched.length === 1 ? "person" : "people"} matched, ${data.changed} with a new rate${
                    data.skipped.length ? `, ${data.skipped.length} ${data.skipped.length === 1 ? "line" : "lines"} not used` : ""
                  }. Nothing is saved until you press Save.`
                : ""}
            </DialogDescription>
          </DialogHeader>
          {data && (
            <div className="max-h-[55vh] space-y-4 overflow-y-auto">
              {data.matched.length > 0 && (
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b text-left text-xs text-muted-foreground">
                      <th className="py-1.5 font-medium">Person</th>
                      <th className="py-1.5 text-right font-medium">Rate now</th>
                      <th className="py-1.5 text-right font-medium">New rate / hour</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.matched.map((m) => (
                      <tr key={m.id} className="border-b last:border-0">
                        <td className="py-1.5">
                          {m.name}
                          <span className="block text-xs text-muted-foreground">{m.email}</span>
                        </td>
                        <td className="py-1.5 text-right tabular-nums text-muted-foreground">{m.current || "—"}</td>
                        <td className={m.current !== m.rate ? "py-1.5 text-right font-medium tabular-nums" : "py-1.5 text-right tabular-nums text-muted-foreground"}>
                          {m.rate}
                          {m.current === m.rate && <span className="ml-1 text-xs">(same)</span>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
              {data.skipped.length > 0 && (
                <div>
                  <p className="text-sm font-medium text-destructive">Lines not used</p>
                  <ul className="mt-1 space-y-0.5 text-xs text-muted-foreground">
                    {data.skipped.map((s) => (
                      <li key={`${s.row}-${s.label}`}>
                        Line {s.row} · <span className="text-foreground">{s.label}</span> — {s.reason}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setRead(null)} disabled={importer.isPending}>
              Cancel
            </Button>
            <Button
              type="button"
              disabled={!data || data.changed === 0 || importer.isPending}
              onClick={() => read && importer.mutate({ file: read.file, apply: true }, { onSuccess: () => setRead(null) })}
            >
              {importer.isPending ? "Saving…" : data && data.changed > 0 ? `Save ${data.changed} ${data.changed === 1 ? "rate" : "rates"}` : "Nothing to save"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
