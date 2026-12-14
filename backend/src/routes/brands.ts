import { manpowerImportUpload } from "../controllers/manpowerImport.js";
import { Router } from "express";
import { createBrandFlow, extractBrandScope, readPitchSheet } from "../controllers/brandFlow.js";
import { previewPitchImport, runPitchImport } from "../controllers/pitchImport.js";
import { exportPitches, listPitches, recordPitchOutcome, updatePitch } from "../controllers/pitches.js";
import { brandReadiness } from "../controllers/brandReadiness.js";
import { previewMonthMigration, runMigration } from "../controllers/monthMigration.js";
import { createBrand, decideBrand, deleteBrand, listBrands, moveProjects, previewMoveProjects, renameBrand, setBrandEstimatedHours, importPriceBuilder, updateBrand, convertPitchToBrand } from "../controllers/brands.js";
import { brandDetail, brandOverview, copyBrandPlan, deleteBrandFile, downloadBrandFile, splitBrand, uploadBrandFiles } from "../controllers/brandDashboard.js";
import { requireBrandCreator, requireBrandManager, requireBrandRenamer } from "../lib/brandAccess.js";
import { uploadTaskFilesMiddleware } from "../controllers/taskFiles.js";
import { scopeExtractRateLimit, scopeMatchRateLimit } from "../middlewares/rateLimit.js";
import { listScopeVersions, scopeMatch } from "../controllers/brandScope.js";
import { requireAuth } from "../middlewares/requireAuth.js";
import { requireRole } from "../middlewares/requireRole.js";

// /api/brands — read for everyone; brand creators (Nazeer, lib/brandAccess.ts)
// create and split brands, leadership approves them (unless the creator is
// leadership); edit / delete for admins.
const router = Router();
router.use(requireAuth);

router.get("/", listBrands);
// Brands section: overview + allocation in one call, the brand page.
router.get("/overview", brandOverview);
// New projects: which brands are ready (scope, current plan line, lead) — the project form's picker.
router.get("/readiness", brandReadiness);
// Pitch & Growth (/pitches): every visible Pitch project of a quarter with its automatic status, and the .xlsx.
router.get("/pitches", listPitches);
router.get("/pitches/export", exportPitches);
router.patch("/pitches/:id", updatePitch);
router.post("/pitches/:id/steps/:step/outcome", recordPitchOutcome);
router.post("/", requireBrandCreator, createBrand);
// Month migration: the picked brands' plan lines and projects move to the next month, approved at once.
router.get("/month-migration", requireBrandCreator, previewMonthMigration);
router.post("/month-migration", requireBrandCreator, runMigration);
// Brand flow (Brands → New brand): read the scope from files, read the pitch
// tracker, then create the brand with its project, lead tasks and team.
router.post("/scope-extract", requireRole("admin"), scopeExtractRateLimit, uploadTaskFilesMiddleware, extractBrandScope);
// Similarity of scope rows to the agreement (advice only), as the rows are edited.
router.post("/scope-match", requireRole("admin"), scopeMatchRateLimit, scopeMatch);
router.post("/pitch-sheet", requireRole("admin"), uploadTaskFilesMiddleware, readPitchSheet);
router.post("/flow", requireBrandCreator, uploadTaskFilesMiddleware, createBrandFlow);
// Pitch tracker import: preview the sheet's rows, then create the ticked ones.
router.post("/pitch-import/preview", requireRole("admin"), uploadTaskFilesMiddleware, previewPitchImport);
router.post("/pitch-import", requireRole("admin"), runPitchImport);
router.post("/:id/approval", decideBrand);
router.get("/:id/detail", brandDetail);
// The brand's scope history: every version with what changed against the one before.
router.get("/:id/scope-versions", listScopeVersions);
router.post("/:id/split", requireBrandCreator, splitBrand);
// Rename (admins only, applied at once) and moving projects to another brand (leadership; others → approval).
router.post("/:id/rename", requireBrandRenamer, renameBrand);
// A won pitch becomes a brand (brand creators and leadership; checked in the handler).
router.post("/:id/convert-to-brand", convertPitchToBrand);
// Copy the brand's manpower plan lines from one month into another (plan editors; checked in the handler).
router.post("/:id/copy-plan", copyBrandPlan);
// Estimated hours per month: Nazeer, traffic managers and leadership (checked in the handler).
router.patch("/:id/estimated-hours", setBrandEstimatedHours);
// The price builder workbook → the brand's estimated hours (same people; checked in the handler).
router.post("/:id/price-builder", manpowerImportUpload, importPriceBuilder);
router.post("/:id/move-projects/preview", previewMoveProjects);
router.post("/:id/move-projects", moveProjects);
// The brand's scope documents: everyone downloads; creators and leadership add / remove.
router.get("/:id/files/:fileId", downloadBrandFile);
router.post("/:id/files", requireBrandManager, uploadTaskFilesMiddleware, uploadBrandFiles);
router.delete("/:id/files/:fileId", requireBrandManager, deleteBrandFile);
router.patch("/:id", requireRole("admin"), updateBrand);
router.delete("/:id", requireRole("admin"), deleteBrand);

export default router;
