import { LuLock } from "react-icons/lu";

import { EmptyState } from "@/components/globals/query-states";
import { HoursUsageReport } from "@/components/reports/hours-usage-report";
import { useCurrentUser } from "@/hooks/use-auth";

import type { Route } from "./+types/reports.hours";

export function meta({}: Route.MetaArgs) {
  return [{ title: "Planned vs Actual Hours | LPS" }];
}

/** Planned vs actual hours per project and per person — leadership only (the API answers 403 to everyone else). */
export default function HoursUsageRoute() {
  const { data: user } = useCurrentUser();
  if (!user) return null;
  if (!user.leadership && user.role !== "admin") {
    return (
      <div className="mx-auto w-full max-w-4xl px-4 py-8 sm:px-6 lg:px-8">
        <EmptyState icon={LuLock} title="Planned vs actual hours is for leadership and admins" description="Ask leadership if you need this report." />
      </div>
    );
  }
  return <HoursUsageReport />;
}
