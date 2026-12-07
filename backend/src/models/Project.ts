import mongoose, { Schema } from "mongoose";
import { cached, invalidateOnWrite } from "../lib/refCache.js";
import { deliveryInvalidateOnWrite } from "../lib/delivery/cache.js";
import { addLegacyRef } from "./legacy.js";
import { TEAM_ROLE_KEYS } from "../lib/manpowerRoles.js";

export const PROGRESS_MODES = ["manual", "task_completion", "total_time", "deadline"] as const;
export type ProgressMode = (typeof PROGRESS_MODES)[number];

export const PROJECT_LIMITS = {
  /** Composed names (brand 80 + type 30 + month + title 80) fit; legacy names too. */
  nameMax: 200,
  summaryMax: 5000,
  maxMembers: 200,
  maxDepartments: 20,
  maxHourlyRate: 100000,
} as const;

/** 2-12 uppercase letters/digits, e.g. "WEB" or "WASLCMP1026". */
export const PROJECT_CODE_REGEX = /^[A-Z0-9]{2,12}$/;

export interface IProjectMember {
  user: mongoose.Types.ObjectId;
  hourlyRate: number;
  addedAt: Date;
}

/**
 * Structured name parts (`Brand_Type_MonYYYY_Name`, see lib/projectNaming.ts).
 * null/absent = legacy free-text name.
 */
export interface IProjectNaming {
  brand: mongoose.Types.ObjectId;
  type: string;
  /** "YYYY-MM". */
  month: string;
  title: string;
}

export const PROJECT_APPROVAL_STATUSES = ["pending", "approved", "rejected"] as const;
export type ProjectApprovalStatus = (typeof PROJECT_APPROVAL_STATUSES)[number];

/** Approval of a new project (absent on projects created before approval existed = approved). */
export interface IProjectApproval {
  status: ProjectApprovalStatus;
  requestedAt: Date;
  requestedBy: mongoose.Types.ObjectId | null;
  decidedAt?: Date | null;
  decidedBy?: mongoose.Types.ObjectId | null;
  reason?: string;
  /** One emailed link per approver: SHA-256 of the token, never the token itself. */
  tokens: Array<{ user: mongoose.Types.ObjectId; hash: string; expiresAt: Date }>;
}

/** One role of the project team (manpower plan roles + "others"). */
export interface IProjectTeamEntry {
  role: string;
  users: mongoose.Types.ObjectId[];
}

export interface IProject extends mongoose.Document {
  /** Composed from `naming` when set (lists, search, sort, CSV use this). */
  name: string;
  naming?: IProjectNaming | null;
  code: string;
  summary?: string;
  /** Manpower plan row (key) this project belongs to, in the plan of its month; null = automatic match. */
  manpowerRow?: string | null;
  /** Pitch projects (pitch tracker import / brand flow): potential revenue (AED) and the tracker's status. */
  pitch?: {
    revenue: number | null;
    revenueTbc: boolean;
    status: string;
    /** The pitch's dates — each one is a task for the lead. */
    clientPresentation?: Date | null;
    milestone1?: Date | null;
    milestone2?: Date | null;
    /** Missed-date emails already sent (lib/pitches.ts): one per step per due date. */
    /** silent = recorded without an email (dates already missed at go-live). */
    missedNotified?: Array<{ step: string; dueDate: Date; at: Date; silent?: boolean }>;
  } | null;
  /** Structured scope: deliverables per unit (lib/scopeUnits.ts). */
  scopeItems?: Array<{ unit: string; quantity: number; languages: number; languageList?: string[]; sizes: number }>;
  /** The brand's platforms and scope notes, copied from the brand (create / brand change). */
  platforms?: string[];
  scopeNotes?: string[];
  /** The brand's "other scope" text (not itemised as rows), copied like the scope notes. */
  scopeText?: string;
  /**
   * Set on projects created from the brand rules onwards: no tasks until the project has a
   * scope. Older projects have no flag (exempt; flagged "no scope" in the app instead).
   */
  requiresScope?: boolean;
  category?: mongoose.Types.ObjectId | null;
  /** Brand (client); a task's brand is its project's brand. */
  brand?: mongoose.Types.ObjectId | null;
  departments: mongoose.Types.ObjectId[];
  /** Project manager (Worksuite project_admin). */
  manager?: mongoose.Types.ObjectId | null;
  members: mongoose.Types.DocumentArray<IProjectMember & mongoose.Types.Subdocument>;
  /** Team by role (same layout as the manpower plan); everyone on it is also a member. */
  team: IProjectTeamEntry[];
  status: mongoose.Types.ObjectId;
  startDate: Date;
  deadline?: Date | null;
  progressMode: ProgressMode;
  progress: number;
  hoursAllocated?: number | null;
  /**
   * The project's own price builder workbook the planned hours were read from
   * (lib/priceBuilder.ts): the agreed hours by role and the average agreed rate per hour.
   */
  priceBuilder?: {
    fileName: string;
    at: Date;
    by?: mongoose.Types.ObjectId | null;
    totalHours: number;
    value: number;
    blendedRate: number | null;
    roles: Array<{ role: string; rate: number; hours: number }>;
  } | null;
  budget?: number | null;
  isPublic: boolean;
  manualTimeLogs: boolean;
  requireTaskApproval: boolean;
  taskCounter: number;
  /** BRAND-MONTH-TYPE-NAME abbreviation, unique (lib/tags.ts); follows the name. */
  tag?: string | null;
  approval?: IProjectApproval | null;
  /** First "Generate on Pearity" for the project: from then on its tag never changes. */
  pearityGeneratedAt?: Date | null;
  pearityGeneratedBy?: mongoose.Types.ObjectId | null;
  createdBy: mongoose.Types.ObjectId;
  /** Last month ("YYYY-MM") the project runs in: a project with open tasks carries on month to month (lib/projectCarry.ts); null = its own month. */
  activeThrough?: string | null;
  /** Copied from last month's project by the month migration (Brands → Migrate to next month); null = created new. */
  migratedFrom?: mongoose.Types.ObjectId | null;
  archivedAt?: Date | null;
  /** "YYYY-MM-DD" idempotency key for the deadline reminder job. */
  lastDeadlineReminderOn?: string | null;
  createdAt: Date;
  updatedAt: Date;
}

const memberSchema = new Schema<IProjectMember>(
  {
    user: { type: Schema.Types.ObjectId, ref: "User", required: true },
    hourlyRate: { type: Number, default: 0, min: 0, max: PROJECT_LIMITS.maxHourlyRate },
    addedAt: { type: Date, default: () => new Date() },
  },
  { _id: false }
);

const namingSchema = new Schema<IProjectNaming>(
  {
    brand: { type: Schema.Types.ObjectId, ref: "Brand", required: true },
    type: { type: String, required: true, trim: true, maxlength: 30 },
    month: { type: String, required: true, match: /^\d{4}-(0[1-9]|1[0-2])$/ },
    title: { type: String, required: true, trim: true, maxlength: 80 },
  },
  { _id: false }
);

const projectSchema = new Schema<IProject>(
  {
    name: { type: String, required: true, trim: true, maxlength: PROJECT_LIMITS.nameMax },
    naming: { type: namingSchema, default: null },
    code: { type: String, required: true, trim: true, uppercase: true, match: PROJECT_CODE_REGEX },
    summary: { type: String, trim: true, maxlength: PROJECT_LIMITS.summaryMax },
    manpowerRow: { type: String, default: null, maxlength: 64 },
    scopeItems: {
      type: [
        new Schema(
          {
            unit: { type: String, required: true, maxlength: 40 },
            quantity: { type: Number, required: true, min: 1 },
            languages: { type: Number, default: 1, min: 1 },
            languageList: { type: [String], default: undefined },
            sizes: { type: Number, default: 1, min: 1 },
          },
          { _id: false }
        ),
      ],
      default: [],
    },
    platforms: { type: [{ type: String, trim: true, maxlength: 40 }], default: undefined },
    scopeNotes: { type: [{ type: String, trim: true, maxlength: 300 }], default: undefined },
    scopeText: { type: String, maxlength: 10000, default: undefined },
    requiresScope: { type: Boolean, default: undefined },
    category: { type: Schema.Types.ObjectId, ref: "ProjectCategory", default: null },
    brand: { type: Schema.Types.ObjectId, ref: "Brand", default: null },
    departments: { type: [{ type: Schema.Types.ObjectId, ref: "Department" }], default: [] },
    manager: { type: Schema.Types.ObjectId, ref: "User", default: null },
    members: { type: [memberSchema], default: [] },
    status: { type: Schema.Types.ObjectId, ref: "ProjectStatus", required: true },
    startDate: { type: Date, required: true },
    deadline: { type: Date, default: null },
    progressMode: { type: String, enum: PROGRESS_MODES, default: "task_completion" },
    progress: { type: Number, default: 0, min: 0, max: 100 },
    hoursAllocated: { type: Number, default: null, min: 0 },
    priceBuilder: { type: Schema.Types.Mixed, default: null },
    budget: { type: Number, default: null, min: 0 },
    pitch: {
      type: new Schema(
        {
          revenue: { type: Number, default: null, min: 0 },
          revenueTbc: { type: Boolean, default: false },
          status: { type: String, trim: true, maxlength: 500, default: "" },
          clientPresentation: { type: Date, default: null },
          milestone1: { type: Date, default: null },
          milestone2: { type: Date, default: null },
          missedNotified: {
            type: [
              new Schema(
                { step: { type: String, required: true }, dueDate: { type: Date, required: true }, at: { type: Date, required: true }, silent: { type: Boolean } },
                { _id: false }
              ),
            ],
            default: [],
          },
        },
        { _id: false }
      ),
      default: null,
    },
    isPublic: { type: Boolean, default: false },
    manualTimeLogs: { type: Boolean, default: true },
    requireTaskApproval: { type: Boolean, default: false },
    team: {
      type: [
        new Schema<IProjectTeamEntry>(
          {
            role: { type: String, required: true, enum: TEAM_ROLE_KEYS as string[] },
            users: { type: [{ type: Schema.Types.ObjectId, ref: "User" }], default: [] },
          },
          { _id: false }
        ),
      ],
      default: [],
    },
    taskCounter: { type: Number, default: 0, min: 0 },
    tag: { type: String, default: null, trim: true, maxlength: 80 },
    pearityGeneratedAt: { type: Date, default: null },
    pearityGeneratedBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
    approval: {
      type: new Schema<IProjectApproval>(
        {
          status: { type: String, enum: PROJECT_APPROVAL_STATUSES, required: true },
          requestedAt: { type: Date, required: true },
          requestedBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
          decidedAt: { type: Date, default: null },
          decidedBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
          reason: { type: String, default: "", trim: true, maxlength: 500 },
          tokens: {
            type: [
              new Schema(
                {
                  user: { type: Schema.Types.ObjectId, ref: "User", required: true },
                  hash: { type: String, required: true },
                  expiresAt: { type: Date, required: true },
                },
                { _id: false }
              ),
            ],
            default: [],
          },
        },
        { _id: false }
      ),
      default: undefined,
    },
    createdBy: { type: Schema.Types.ObjectId, ref: "User", required: true },
    migratedFrom: { type: Schema.Types.ObjectId, ref: "Project", default: null },
    activeThrough: { type: String, default: null, match: /^\d{4}-(0[1-9]|1[0-2])$/ },
    archivedAt: { type: Date, default: null },
    lastDeadlineReminderOn: { type: String, default: null },
  },
  { timestamps: true }
);

projectSchema.index({ code: 1 }, { unique: true });
projectSchema.index({ tag: 1 });
projectSchema.index({ "approval.tokens.hash": 1 });
projectSchema.index({ "members.user": 1, archivedAt: 1 });
projectSchema.index({ departments: 1 });
projectSchema.index({ deadline: 1, archivedAt: 1 });
// Brand filter / project counts per brand / Delivery Pulse brand joins.
projectSchema.index({ brand: 1 });
// Type / Month filters on the projects list.
projectSchema.index({ "naming.type": 1, "naming.month": 1 });

projectSchema.set("toJSON", {
  transform: (_doc, ret) => {
    const json = ret as unknown as Record<string, unknown>;
    delete json.__v;
    delete json.lastDeadlineReminderOn;
    // Approval link tokens never leave the server.
    const approval = json.approval as Record<string, unknown> | undefined;
    if (approval) delete approval.tokens;
    // The agreed rates stay on the server: only where the planned hours were read from.
    const pb = json.priceBuilder as { fileName?: string; at?: Date; totalHours?: number } | null | undefined;
    json.priceBuilder = pb ? { fileName: pb.fileName, at: pb.at, totalHours: pb.totalHours } : null;
    return json;
  },
});

invalidateOnWrite(projectSchema, "project:");
deliveryInvalidateOnWrite(projectSchema);

// Imported documents (bun run import:worksuite) carry `legacy` for idempotent re-runs.
addLegacyRef(projectSchema);

export const Project = mongoose.model<IProject>("Project", projectSchema);

/** Ids of archived projects (task lists/boards/dashboards hide their tasks). Cached 15 s; dropped on project writes. */
export async function archivedProjectIds(): Promise<mongoose.Types.ObjectId[]> {
  const ids = await cached("project:archived", 15_000, async () => {
    const rows = await Project.find({ archivedAt: { $ne: null } }).select("_id").lean();
    return rows.map((r) => r._id as mongoose.Types.ObjectId);
  });
  return [...ids];
}
