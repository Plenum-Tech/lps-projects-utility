import { Router } from "express";
import {
  taskExport,
  taskSummary,
  timeBreakdown,
  timeExport,
  timeExportXlsx,
  timesheetExport,
  timesheetReport,
  timeSummary,
} from "../controllers/timeReports.js";
import { pearityExport, pearityReport } from "../controllers/pearityReport.js";
import { hoursUsageReport } from "../controllers/hoursUsage.js";
import { requireLeadership } from "../controllers/insights.js";
import { projectReadinessReport } from "../controllers/projectReadiness.js";
import { scopeCreepReport } from "../controllers/scopeCreep.js";
import { timesheetPerformance, updatePerformanceSettings } from "../controllers/timesheetPerformance.js";
import { requireAuth } from "../middlewares/requireAuth.js";
import { requireTimeReportAccess } from "../lib/reportAccess.js";

/**
 * Work reports under /api/reports. Task Report and Pearity stats: everyone (view-only). Time Log
 * Report and timesheets: admins, heads (their department) and Finance. Scope creep: leadership.
 */
const router = Router();
const everyone = [requireAuth];
const guard = [requireAuth, requireTimeReportAccess];

router.get("/tasks/summary", ...everyone, taskSummary);
router.get("/tasks/export", ...everyone, taskExport);
// Pearity stats: view-only, everyone (like the Task Report and Delivery Pulse).
router.get("/pearity", ...everyone, pearityReport);
router.get("/pearity/export", ...everyone, pearityExport);
router.get("/time/summary", ...guard, timeSummary);
router.get("/time/export", ...guard, timeExport);
router.get("/time/export.xlsx", ...guard, timeExportXlsx);
router.get("/time/breakdown", ...guard, timeBreakdown);
// Timesheet performance (estimate vs actual, rework time): leadership.
router.get("/timesheets/performance", requireAuth, requireLeadership, timesheetPerformance);
router.patch("/timesheets/performance/settings", requireAuth, requireLeadership, updatePerformanceSettings);
router.get("/timesheets", ...guard, timesheetReport);
router.get("/timesheets/export", ...guard, timesheetExport);
router.get("/scope-creep", requireAuth, requireLeadership, scopeCreepReport);
// Planned vs actual hours per project and per person: leadership and admins.
router.get(
  "/hours-usage",
  requireAuth,
  (req, res, next) => (req.user?.role === "admin" ? next() : void requireLeadership(req, res, next)),
  hoursUsageReport
);
// Project readiness score (planned at the start of the month / pitch): leadership.
router.get("/project-readiness", requireAuth, requireLeadership, projectReadinessReport);

export default router;
