import { AccessDenied } from "@/components/globals/query-states";
import { HoursUsageReport } from "@/components/reports/hours-usage-report";
import { TimeNav } from "@/components/timelogs/time-nav";
import { useCurrentUser } from "@/hooks/use-auth";

import type { Route } from "./+types/timesheet.hours";

export function meta({}: Route.MetaArgs) {
  return [{ title: "Planned vs actual hours | LPS" }];
}

/** The planned vs actual hours report as a tab of the Timesheet page — leadership. */
export default function TimesheetHoursRoute() {
  const { data: user } = useCurrentUser();
  if (!user) return null;
  if (!user.leadership) {
    return <AccessDenied title="Leadership only" description="Planned vs actual hours is available to leadership." />;
  }
  return <HoursUsageReport nav={<TimeNav current="/timesheet/hours" />} />;
}
