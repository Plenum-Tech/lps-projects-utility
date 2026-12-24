import { richTextMentionIds, richTextToPlain, sanitizeRichText } from "../lib/richText.js";
import { offPlanAssignees } from "../lib/manpowerAssign.js";
import type { Request, Response } from "express";
import mongoose from "mongoose";
import { getDeliverySettings } from "../lib/delivery/settings.js";
import { syncActualDatesFromLogs } from "../lib/actualDates.js";
import { isProjectApproved, notApprovedMessage, projectApproverIds } from "../lib/projectApproval.js";
import { notifyNoScopeTask } from "../lib/changeRequests.js";
import { scheduleTaskTag } from "../lib/tagAssign.js";
import { isProjectExpired, PROJECT_CLOSED_MESSAGE } from "../lib/projectExpiry.js";
import { logActivity } from "../lib/activityLog.js";
import { isLeadershipUser } from "../lib/leadership.js";
import { isTaskManagerUser } from "../lib/taskManager.js";
import { copyGridFsFile, deleteFromGridFs } from "../lib/gridfs.js";
import { deliverableUsage, extraDeliverableApproved } from "../lib/scopeDeliverables.js";
import { scopeTotals } from "../lib/scopeUnits.js";
import { notifyTask } from "../lib/notifications.js";
import { csvDate, csvDateTime, csvHours, EXPORT_ROW_LIMIT, parseIdList, sendSheet } from "../lib/csv.js";
import {
  applyAutoActualDates,
  applyManualActualDates,
  hasActualDates,
  initialActualDates,
  varianceDays,
  type ActualDateChange,
} from "../lib/actualDates.js";
import { parsePagination, searchRegex } from "../lib/pagination.js";
import { naturalSortKey } from "../lib/naturalSort.js";
import {
  allowedTransitions,
  canManageSubtasks,
  canManageTask,
  canManageTaskAsync,
  canTransition,
  canViewTaskAsync,
  getReadableTaskOr404,
  getTaskOr404,
  getViewableTaskOr404,
  isAssignee,
  isInvalidObjectId,
  loadTaskDetail,
  loggedMinutesByTask,
  parseDateOnly,
  pushTaskUpdate,
  recordTaskHistory,
  serializeTasks,
  type LeanTask,
  TASK_POPULATE,
  taskDepartmentIds,
  taskProjectFlags,
  taskVisibilityFilter,
} from "../lib/taskAccess.js";
import { addDays, appDateKey, appToday, nextRunAfter } from "../lib/taskJobs.js";
import { appDayStart } from "../lib/appTime.js";
import { notifyUsers, taskLink } from "../lib/notifications.js";
import {
  canCreateProjectTasks,
  canManageProject,
  canViewProject,
  isProjectMember,
  projectLink,
  projectVisibilityFilter,
  pushProjectUpdate,
  recordProjectActivity,
  adminIds,
} from "../lib/projectAccess.js";
import { pearitySettings, readOnlyTagRef } from "../lib/pearity.js";
import type { PearityTagRefJson } from "../lib/pearity.js";
import { scheduleProgressRecalc } from "../lib/projectProgress.js";
import { nextShortCode, nextTaskNumber } from "../lib/taskNumbers.js";
import { Milestone } from "../models/Milestone.js";
import type { IMilestone } from "../models/Milestone.js";
import { Notification } from "../models/Notification.js";
import { archivedProjectIds, Project } from "../models/Project.js";
import type { IProject } from "../models/Project.js";
import type { PipelineStage } from "mongoose";
import { TimeLog } from "../models/TimeLog.js";
import { WeeklyTimesheet } from "../models/WeeklyTimesheet.js";
import { Task, TASK_ITERATIONS, REWORK_SOURCES, TASK_TITLE_LIMITS, composeTaskTitle, countsLabel, deliverablesLabel, deliverablesOf, isUncountedUnit, SCOPE_NEEDS_APPROVAL } from "../models/Task.js";
import type { ITask, ITaskRecurrence, ITaskSourceMeeting, RecurrenceUnit, TaskPriority, TaskStatus, ITaskTitleParts, TaskIteration, ReworkSource } from "../models/Task.js";
import { RECURRENCE_UNITS, TASK_LIMITS, TASK_PRIORITIES, TASK_STATUSES } from "../models/Task.js";
import { TaskCategory } from "../models/TaskCategory.js";
import { TaskComment } from "../models/TaskComment.js";
import { scheduleBriefCheck } from "../lib/briefCheck.js";
import { recordOutcomeReadiness } from "../lib/outcomeReadiness.js";
import { TASK_FILE_LIMITS, TaskFile } from "../models/TaskFile.js";
import { TaskHistory } from "../models/TaskHistory.js";
import type { TaskHistoryAction } from "../models/TaskHistory.js";
import { PearityTag } from "../models/PearityTag.js";
import { TaskLabel } from "../models/TaskLabel.js";
import { TaskNote } from "../models/TaskNote.js";
import type { IUser } from "../models/User.js";
import { STAFF_FILTER, User } from "../models/User.js";
import { guestTaskFilter, isGuestUser, withoutPeopleEmails } from "../lib/guests.js";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const STATUS_ERROR = "status must be one of: todo, in_progress, in_review, completed, rejected";
const PRIORITY_ERROR = "priority must be one of: low, medium, high, urgent";
const BOARD_COLUMN_LIMIT = 200;
const MANUAL_REMINDER_COOLDOWN_MS = 60 * 60 * 1000;
/** Positions closer than this trigger a column re-normalisation. */
const MIN_POSITION_GAP = 1e-6;

/** Validation failure carried back to the controller as `res.status(status).json({ error })`. */
export interface Invalid {
  status: number;
  error: string;
}

/** An `Invalid` tied to a form field (sent as `field` next to `error`). */
type FieldInvalid = Invalid & { field: string };

/** `{ error }`, plus `field` when the failure names one. */
function invalidJson(result: Invalid): { error: string; field?: string } {
  const field = (result as Partial<FieldInvalid>).field;
  return field ? { error: result.error, field } : { error: result.error };
}

export function isInvalid(value: unknown): value is Invalid {
  return typeof value === "object" && value !== null && "error" in value && "status" in value;
}

/**
 * Validates an assignee list (1-20 unique user ids). Heads may only assign
 * members of their own department. Returns the users in the given order.
 */
async function resolveAssignees(
  actor: IUser,
  raw: unknown,
  options: { skipDepartmentCheck?: boolean } = {}
): Promise<IUser[] | Invalid> {
  if (!Array.isArray(raw) || raw.length === 0) {
    return { status: 400, error: "assignees must be a non-empty array of user IDs" };
  }
  if (raw.some((id) => typeof id !== "string" || isInvalidObjectId(id))) {
    return { status: 400, error: "assignees must be valid user IDs" };
  }
  const ids = [...new Set(raw as string[])];
  if (ids.length > TASK_LIMITS.maxAssignees) {
    return { status: 400, error: `A task can have at most ${TASK_LIMITS.maxAssignees} assignees` };
  }

  const users = await User.find({ _id: { $in: ids } });
  if (users.length !== ids.length) {
    return { status: 404, error: "Assignee not found" };
  }

  // Heads can only assign to members of their own department (project tasks
  // follow the project-membership rule instead).
  if (actor.role === "head" && !options.skipDepartmentCheck) {
    if (!actor.department) {
      return { status: 403, error: "You must be assigned to a department to assign tasks" };
    }
    const outside = users.some((u) => !u.department || !u.department.equals(actor.department!));
    if (outside) {
      return { status: 403, error: "You can only assign tasks to members of your department" };
    }
  }

  const byId = new Map(users.map((u) => [u._id.toString(), u]));
  return ids.map((id) => byId.get(id)!);
}

async function resolveLabels(raw: unknown): Promise<mongoose.Types.ObjectId[] | Invalid> {
  if (!Array.isArray(raw) || raw.some((id) => typeof id !== "string" || isInvalidObjectId(id))) {
    return { status: 400, error: "labels must be an array of label IDs" };
  }
  const ids = [...new Set(raw as string[])];
  if (ids.length > TASK_LIMITS.maxLabels) {
    return { status: 400, error: `A task can have at most ${TASK_LIMITS.maxLabels} labels` };
  }
  const count = await TaskLabel.countDocuments({ _id: { $in: ids } });
  if (count !== ids.length) return { status: 404, error: "Label not found" };
  return ids.map((id) => new mongoose.Types.ObjectId(id));
}

async function resolveCategory(raw: unknown): Promise<mongoose.Types.ObjectId | null | Invalid> {
  if (raw === null || raw === "") return null;
  if (typeof raw !== "string" || isInvalidObjectId(raw)) {
    return { status: 400, error: "category must be a valid category ID or null" };
  }
  const exists = await TaskCategory.exists({ _id: raw });
  if (!exists) return { status: 404, error: "Category not found" };
  return new mongoose.Types.ObjectId(raw);
}

/** Optional date-only field: undefined = untouched, null/"" = cleared. */
function parseOptionalDate(raw: unknown, field: string): Date | null | undefined | Invalid {
  if (raw === undefined) return undefined;
  if (raw === null || raw === "") return null;
  const parsed = parseDateOnly(raw);
  if (!parsed) return { status: 400, error: `${field} must be a valid date (YYYY-MM-DD)` };
  return parsed;
}

/** Optional estimate in minutes: undefined = untouched, null/"" = cleared, else an integer 0-100000. */
function parseEstimate(raw: unknown): number | null | undefined | Invalid {
  if (raw === undefined) return undefined;
  if (raw === null || raw === "") return null;
  if (typeof raw !== "number" || !Number.isInteger(raw) || raw < 0 || raw > TASK_LIMITS.maxEstimateMinutes) {
    return { status: 400, error: `estimateMinutes must be a whole number between 0 and ${TASK_LIMITS.maxEstimateMinutes}` };
  }
  return raw;
}

interface RecurrenceInput {
  every?: unknown;
  unit?: unknown;
  cycles?: unknown;
}

/** Validates `{ every, unit, cycles }` and computes the first `nextRunAt` after now. */
function parseRecurrence(
  raw: unknown,
  startDate: Date | null | undefined,
  previous?: ITaskRecurrence | null
): ITaskRecurrence | null | Invalid {
  if (raw === null) return null;
  if (typeof raw !== "object") return { status: 400, error: "recurrence must be an object or null" };
  const { every, unit, cycles } = raw as RecurrenceInput;

  if (typeof every !== "number" || !Number.isInteger(every) || every < 1 || every > 365) {
    return { status: 400, error: "recurrence.every must be an integer between 1 and 365" };
  }
  if (typeof unit !== "string" || !RECURRENCE_UNITS.includes(unit as RecurrenceUnit)) {
    return { status: 400, error: "recurrence.unit must be one of: day, week, month" };
  }
  if (typeof cycles !== "number" || !Number.isInteger(cycles) || (cycles !== -1 && (cycles < 1 || cycles > 1000))) {
    return { status: 400, error: "recurrence.cycles must be -1 (forever) or between 1 and 1000" };
  }

  const now = new Date();
  const from = startDate ?? appToday(now);
  return {
    every,
    unit: unit as RecurrenceUnit,
    cycles,
    generated: previous?.generated ?? 0,
    nextRunAt: nextRunAfter(from, every, unit as RecurrenceUnit, now),
  };
}

interface SubtaskInput {
  title?: unknown;
  description?: unknown;
  assignee?: unknown;
  dueDate?: unknown;
}

/** Initial subtasks on create: strings or `{ title, assignee?, dueDate? }`. */
function parseInitialSubtasks(
  raw: unknown,
  assigneeIds: Set<string>,
  actorId: mongoose.Types.ObjectId
): Array<Record<string, unknown>> | Invalid {
  if (!Array.isArray(raw)) return { status: 400, error: "subtasks must be an array" };
  if (raw.length > TASK_LIMITS.maxSubtasks) {
    return { status: 400, error: `A task can have at most ${TASK_LIMITS.maxSubtasks} subtasks` };
  }
  const result: Array<Record<string, unknown>> = [];
  for (const item of raw) {
    const input: SubtaskInput = typeof item === "string" ? { title: item } : ((item ?? {}) as SubtaskInput);
    if (typeof input.title !== "string" || !input.title.trim() || input.title.trim().length > 200) {
      return { status: 400, error: "Each subtask needs a title of 200 characters or fewer" };
    }
    let assignee: mongoose.Types.ObjectId | null = null;
    if (input.assignee !== undefined && input.assignee !== null && input.assignee !== "") {
      if (typeof input.assignee !== "string" || !assigneeIds.has(input.assignee)) {
        return { status: 400, error: "A subtask assignee must be one of the task's assignees" };
      }
      assignee = new mongoose.Types.ObjectId(input.assignee);
    }
    const dueDate = parseOptionalDate(input.dueDate, "subtask dueDate");
    if (isInvalid(dueDate)) return dueDate;
    if (input.description !== undefined && input.description !== null && (typeof input.description !== "string" || input.description.trim().length > 2000)) {
      return { status: 400, error: "A subtask description must be 2000 characters or fewer" };
    }
    result.push({
      title: input.title.trim(),
      description: typeof input.description === "string" ? input.description.trim() : "",
      done: false,
      assignee,
      dueDate: dueDate ?? null,
      createdBy: actorId,
    });
  }
  return result;
}

// ---------------------------------------------------------------------------
// Project integration helpers
// ---------------------------------------------------------------------------

/** Loads a project a task may be created in / moved to (exists, not archived, caller may add tasks). */
async function resolveTaskProject(actor: IUser, raw: unknown): Promise<IProject | Invalid> {
  if (typeof raw !== "string" || isInvalidObjectId(raw)) {
    return { status: 400, error: "project must be a valid project ID or null" };
  }
  const project = await Project.findById(raw);
  if (!project) return { status: 404, error: "Project not found" };
  if (project.archivedAt) return { status: 409, error: "This project is archived and read-only" };
  if (!canCreateProjectTasks(actor, project)) {
    return { status: 403, error: "You can't create tasks in this project" };
  }
  return project;
}

/** Validates a milestone id against the task's project (null/"" clears it). */
async function resolveMilestone(raw: unknown, project: IProject | null): Promise<IMilestone | null | Invalid> {
  if (raw === null || raw === "") return null;
  if (typeof raw !== "string" || isInvalidObjectId(raw)) {
    return { status: 400, error: "milestone must be a valid milestone ID or null" };
  }
  if (!project) return { status: 400, error: "A milestone requires the task to belong to a project" };
  const milestone = await Milestone.findOne({ _id: raw, project: project._id });
  if (!milestone) return { status: 400, error: "Milestone not found in this project" };
  return milestone;
}

/**
 * Project tasks may only be assigned to project members. Non-members are
 * auto-added when the actor can manage the project or add tasks to it; otherwise 400.
 * Returns the users that were added as members. Outside guests are never made
 * members: they only ever see the tasks they are on.
 */
export async function ensureProjectMembers(
  actor: IUser,
  project: IProject,
  assignees: IUser[],
  sendEmail = true
): Promise<IUser[] | Invalid> {
  const outsiders = assignees.filter((u) => !isProjectMember(u, project) && !isGuestUser(u));
  if (outsiders.length === 0) return [];
  // Anyone who may add tasks to the project may bring a colleague in as an assignee.
  if (!canManageProject(actor, project) && !canCreateProjectTasks(actor, project)) {
    return {
      status: 400,
      error: `${outsiders.map((u) => u.name).join(", ")} ${outsiders.length === 1 ? "is" : "are"} not a member of this project`,
    };
  }
  for (const u of outsiders) project.members.push({ user: u._id, hourlyRate: 0, addedAt: new Date() });
  await project.save();
  const projectId = project._id as mongoose.Types.ObjectId;
  recordProjectActivity(projectId, actor, "member_added", { users: outsiders.map((u) => u._id.toString()), viaTask: true });
  notifyUsers({
    recipients: outsiders.map((u) => u._id),
    actor,
    type: "project_member_added",
    title: "Added to a project",
    message: `${actor.name} added you to ${project.code} · ${project.name}.`,
    link: projectLink(projectId),
    project: projectId,
    skipEmail: !sendEmail,
    email: {
      subject: `📁 You were added to ${project.name}`,
      heading: "Added to a Project",
      intro: `${actor.name} added you to this project.`,
      cardTitle: `${project.code} · ${project.name}`,
      buttonLabel: "Open Project",
    },
  });
  pushProjectUpdate(project, "members-changed", { added: outsiders.map((u) => u._id.toString()) });
  return outsiders;
}


/** "due date after milestone end" is a warning, not an error. */
function milestoneWarnings(dueDate: Date | null | undefined, milestone: IMilestone | null): string[] {
  if (milestone?.endDate && dueDate && dueDate.getTime() > milestone.endDate.getTime()) {
    return [`The due date is after the milestone "${milestone.title}" end date`];
  }
  return [];
}

/** Ids of archived projects — their tasks are hidden from boards and lists. */

/**
 * Every task `user` may open: `taskVisibilityFilter` plus subtask assignments
 * and tasks of projects they can view (mirrors `canViewTaskAsync`). Used where
 * the caller names specific tasks (pins, export by ids).
 */
async function extendedVisibilityFilter(user: IUser): Promise<Record<string, unknown>> {
  if (isGuestUser(user)) return guestTaskFilter(user._id as mongoose.Types.ObjectId);
  if (user.role === "admin") return {};
  const projects = await Project.find(projectVisibilityFilter(user)).select("_id").lean();
  return {
    $or: [
      await taskVisibilityFilter(user),
      { "subtasks.assignee": user._id },
      { project: { $in: projects.map((p) => p._id) } },
    ],
  };
}

/**
 * Tasks waiting for the caller's review: `in_review` tasks they may review —
 * admin: all; others: tasks they created + tasks of projects they manage
 * (manager, or the head who created the project). Mirrors `canManageTaskAsync`.
 */
async function approvalsFilter(user: IUser): Promise<Record<string, unknown>> {
  if (user.role === "admin") return { status: "in_review" };
  const managed = await Project.find({
    archivedAt: null,
    $or: [{ manager: user._id }, ...(user.role === "head" ? [{ createdBy: user._id }] : [])],
  })
    .select("_id")
    .lean();
  const or: Record<string, unknown>[] = [{ assignedBy: user._id }];
  if (managed.length > 0) or.push({ project: { $in: managed.map((p) => p._id) } });
  return { status: "in_review", $or: or };
}

/** Whether the caller can review anything at all (drives the "Waiting approval" view). */
async function isReviewer(user: IUser): Promise<boolean> {
  if (isGuestUser(user)) return false;
  if (user.role !== "employee") return true;
  const [managed, created] = await Promise.all([
    Project.exists({ manager: user._id }),
    Task.exists({ assignedBy: user._id }),
  ]);
  return Boolean(managed || created);
}

/** Strict optional "YYYY-MM-DD" query param. */
function queryDate(raw: unknown, name: string): Date | undefined | Invalid {
  if (raw === undefined || raw === "") return undefined;
  const parsed = parseDateOnly(raw);
  return parsed ?? { status: 400, error: `${name} must be a valid date (YYYY-MM-DD)` };
}

/** Optional inclusive date-only range from two query params (null when both are absent). */
function dayRangeQuery(
  req: Request,
  fromName: string,
  toName: string
): { from?: Date; to?: Date } | null | Invalid {
  const from = queryDate(req.query[fromName], fromName);
  if (isInvalid(from)) return from;
  const to = queryDate(req.query[toName], toName);
  if (isInvalid(to)) return to;
  if (from && to && from.getTime() > to.getTime()) {
    return { status: 400, error: `${fromName} must be on or before ${toName}` };
  }
  return from || to ? { from, to } : null;
}

interface ListFilterOptions {
  /** The calendar applies its own overlap range — `from`/`to` are not a due-date filter there. */
  calendar?: boolean;
}

/**
 * `?assignee=<id>` (null when absent or invalid — invalid ids 400 in
 * buildListFilter). Lists that person's tasks company-wide: any signed-in user
 * may open any task read-only, so the role-scoped visibility is skipped.
 */
function listAssigneeId(req: Request): string | null {
  const raw = req.query.assignee;
  return typeof raw === "string" && raw !== "" && !isInvalidObjectId(raw) ? raw : null;
}

/**
 * The overdue list is public (owner, 22 Dec 2026): with the Overdue filter on, every member sees
 * every overdue task in the company, like `?assignee=` — rows they could not otherwise see are
 * view only. Guests keep their own tasks only (guestTaskFilter).
 */
function listOverdueOnly(req: Request): boolean {
  return req.query.due === "overdue" || req.query.overdue === "true";
}

/** The list is company-wide: `?assignee=` or the Overdue filter. */
const listCompanyWide = (req: Request): boolean => listAssigneeId(req) !== null || listOverdueOnly(req);

/**
 * Marks company-wide (`?assignee=`, Overdue) rows: `access` "full" when the caller can
 * view the task (mirrors `canViewTaskAsync` via `extendedVisibilityFilter`),
 * else "read" — the list then hides the row timer / Pin for them, and the
 * Pearity engine link is dropped (see readOnlyTagRef).
 */
async function markRowAccess(user: IUser, tasks: Record<string, unknown>[]): Promise<void> {
  if (tasks.length === 0) return;
  let viewable: Set<string> | null = null;
  if (user.role !== "admin") {
    const rows = await Task.find({
      $and: [{ _id: { $in: tasks.map((t) => t._id) } }, await extendedVisibilityFilter(user)],
    })
      .select("_id")
      .lean();
    viewable = new Set(rows.map((row) => String(row._id)));
  }
  const settings = viewable ? await pearitySettings() : null;
  for (const task of tasks) {
    task.access = !viewable || viewable.has(String(task._id)) ? "full" : "read";
    if (task.access === "read" && task.pearityTag) {
      task.pearityTag = readOnlyTagRef(settings!, task.pearityTag as PearityTagRefJson);
    }
  }
}

/**
 * Adds the scope / filter query params shared by the list, board, calendar and export.
 * `forProject` (GET /api/projects/:id/tasks, or ?project= the caller can view)
 * shows every task of the project instead of the role-scoped visibility, and so
 * does `?assignee=` for everything (see `listAssigneeId`).
 */
async function buildListFilter(
  req: Request,
  forProject?: IProject,
  options: ListFilterOptions = {}
): Promise<Record<string, unknown>[] | Invalid> {
  const user = req.user!;
  const and: Record<string, unknown>[] = [];
  const { scope, assignee, department, label, category, priority, due } = req.query;
  // Guests: their tasks only, whatever else the query asks for (project, ?assignee=, approvals…).
  if (isGuestUser(user)) and.push(guestTaskFilter(user._id as mongoose.Types.ObjectId));

  if (scope !== undefined && scope !== "" && !["assigned", "created", "all", "approvals"].includes(scope as string)) {
    return { status: 400, error: "scope must be one of: assigned, created, all, approvals" };
  }
  const approvals = scope === "approvals";
  const pinnedOnly = req.query.pinned === "true";
  const byAssignee = listCompanyWide(req);

  let project = forProject ?? null;
  const rawProject = req.query.project;
  const noProject = !forProject && rawProject === "none";
  if (!project && rawProject !== undefined && rawProject !== "" && !noProject) {
    if (typeof rawProject !== "string" || isInvalidObjectId(rawProject)) {
      return { status: 400, error: "project must be a valid ID or \"none\"" };
    }
    const found = await Project.findById(rawProject);
    if (found && canViewProject(user, found)) project = found;
    else if (byAssignee) {
      // That person's tasks in the project — unless it is archived.
      and.push({ project: new mongoose.Types.ObjectId(rawProject) });
      if (found?.archivedAt) and.push({ project: { $nin: [found._id] } });
    } else and.push(await taskVisibilityFilter(user), { project: new mongoose.Types.ObjectId(rawProject) });
  }
  if (project) {
    and.push({ project: project._id });
  } else if (rawProject === undefined || rawProject === "" || noProject) {
    // Reviewers see what they may review (approvalsFilter); pinned tasks include
    // project tasks visible through the project; `?assignee=` is company-wide.
    if (!approvals && !byAssignee) {
      and.push(pinnedOnly ? await extendedVisibilityFilter(user) : await taskVisibilityFilter(user));
    }
    if (noProject) {
      and.push({ project: null });
    } else {
      // Archived projects' tasks are hidden from boards and lists
      const archived = await archivedProjectIds();
      if (archived.length > 0) and.push({ project: { $nin: archived } });
    }
  }
  if (approvals) and.push(await approvalsFilter(user));
  if (pinnedOnly) and.push({ _id: { $in: user.pinnedTasks ?? [] } });

  const milestone = req.query.milestone;
  if (milestone !== undefined && milestone !== "") {
    if (milestone === "none") and.push({ milestone: null });
    else if (typeof milestone !== "string" || isInvalidObjectId(milestone)) {
      return { status: 400, error: "milestone must be a valid ID" };
    } else and.push({ milestone: new mongoose.Types.ObjectId(milestone) });
  }

  if (scope === "assigned") and.push({ assignees: user._id });
  else if (scope === "created") and.push({ assignedBy: user._id });

  const idFilters: Array<[unknown, string, string]> = [
    [assignee, "assignees", "assignee"],
    [department, "department", "department"],
    [label, "labels", "label"],
    [category, "category", "category"],
    [req.query.recurringParent, "recurringParent", "recurringParent"],
  ];
  for (const [value, field, name] of idFilters) {
    if (value === undefined || value === "") continue;
    if (typeof value !== "string" || isInvalidObjectId(value)) {
      return { status: 400, error: `${name} must be a valid ID` };
    }
    and.push({ [field]: new mongoose.Types.ObjectId(value) });
  }

  if (req.query.recurring === "true") and.push({ recurrence: { $ne: null } });

  // `?pearityTag=has|none` — tasks with / without a Pearity tag.
  const pearityTag = req.query.pearityTag;
  if (pearityTag !== undefined && pearityTag !== "") {
    if (pearityTag !== "has" && pearityTag !== "none") {
      return { status: 400, error: "pearityTag must be one of: has, none" };
    }
    const tagged = (await PearityTag.find().select("task").lean()).map((t) => t.task);
    and.push({ _id: pearityTag === "has" ? { $in: tagged } : { $nin: tagged } });
  }

  // `?iteration=new|rework|rework-internal|rework-external` — new work (incl. older tasks
  // without the marker), rework, or rework from an internal / external review.
  const iterationFilter = req.query.iteration;
  if (iterationFilter !== undefined && iterationFilter !== "") {
    if (iterationFilter === "rework") and.push({ iteration: "rework" });
    else if (iterationFilter === "rework-internal") and.push({ iteration: "rework", reworkSource: "internal" });
    else if (iterationFilter === "rework-external") and.push({ iteration: "rework", reworkSource: "external" });
    else if (iterationFilter === "new") and.push({ iteration: { $ne: "rework" } });
    else return { status: 400, error: "iteration must be one of: new, rework, rework-internal, rework-external" };
  }

  if (priority !== undefined && priority !== "") {
    if (typeof priority !== "string" || !TASK_PRIORITIES.includes(priority as TaskPriority)) {
      return { status: 400, error: PRIORITY_ERROR };
    }
    and.push({ priority });
  }

  const today = appToday();
  if (due !== undefined && due !== "") {
    if (due === "overdue") {
      and.push({ dueDate: { $lt: today }, status: { $ne: "completed" } });
    } else if (due === "today") {
      and.push({ dueDate: today });
    } else if (due === "week") {
      and.push({ dueDate: { $gte: today, $lt: addDays(today, 7) } });
    } else {
      return { status: 400, error: "due must be one of: overdue, today, week" };
    }
  }
  if (req.query.overdue === "true") {
    and.push({ dueDate: { $lt: today }, status: { $ne: "completed" } });
  }

  if (!options.calendar) {
    const from = queryDate(req.query.from, "from");
    if (isInvalid(from)) return from;
    const to = queryDate(req.query.to, "to");
    if (isInvalid(to)) return to;
    if (from && to && from.getTime() > to.getTime()) return { status: 400, error: "from must be on or before to" };
    if (from || to) {
      and.push({ dueDate: { $ne: null, ...(from ? { $gte: from } : {}), ...(to ? { $lte: to } : {}) } });
    }
  }

  // `?statusIn=todo,in_progress` — any of several statuses (My dashboard links).
  const statusIn = req.query.statusIn;
  if (statusIn !== undefined && statusIn !== "") {
    const list = typeof statusIn === "string" ? statusIn.split(",").map((s) => s.trim()).filter(Boolean) : [];
    if (list.length === 0 || list.some((s) => !TASK_STATUSES.includes(s as TaskStatus))) {
      return { status: 400, error: `statusIn must be a comma-separated list of: ${TASK_STATUSES.join(", ")}` };
    }
    and.push({ status: { $in: [...new Set(list)] } });
  }

  // `?createdOrDueFrom/To` — created (app-timezone day) or due within the range.
  const createdOrDue = dayRangeQuery(req, "createdOrDueFrom", "createdOrDueTo");
  if (isInvalid(createdOrDue)) return createdOrDue;
  if (createdOrDue) {
    const { from, to } = createdOrDue;
    and.push({
      $or: [
        { createdAt: { ...(from ? { $gte: appDayStart(from) } : {}), ...(to ? { $lt: appDayStart(addDays(to, 1)) } : {}) } },
        { dueDate: { $ne: null, ...(from ? { $gte: from } : {}), ...(to ? { $lte: to } : {}) } },
      ],
    });
  }

  // `?completedFrom/To` — completed (completedAt, app-timezone day) within the range.
  const completed = dayRangeQuery(req, "completedFrom", "completedTo");
  if (isInvalid(completed)) return completed;
  if (completed) {
    const { from, to } = completed;
    and.push({
      status: "completed",
      completedAt: {
        $ne: null,
        ...(from ? { $gte: appDayStart(from) } : {}),
        ...(to ? { $lt: appDayStart(addDays(to, 1)) } : {}),
      },
    });
  }

  const search = searchRegex(req.query.search);
  if (search) {
    // Search over title/code/description and assignee names/emails
    const matchingUsers = await User.find({ $or: [{ name: search }, { email: search }] }).select("_id");
    const or: Record<string, unknown>[] = [
      { title: search },
      { shortCode: search },
      { description: search },
      { assignees: { $in: matchingUsers.map((u) => u._id) } },
    ];
    // "#12" / "12" → task number
    const numeric = typeof req.query.search === "string" ? /^#?(\d{1,9})$/.exec(req.query.search.trim()) : null;
    if (numeric) or.push({ number: Number(numeric[1]) });
    and.push({ $or: or });
  }

  return and;
}

/** `?status=` (validated) — shared by every list-style endpoint. */
function applyStatusFilter(req: Request, and: Record<string, unknown>[]): Invalid | null {
  const status = req.query.status;
  if (status === undefined || status === "") return null;
  if (typeof status !== "string" || !TASK_STATUSES.includes(status as TaskStatus)) {
    return { status: 400, error: STATUS_ERROR };
  }
  and.push({ status });
  return null;
}

// ---------------------------------------------------------------------------
// Sorting (server-side, pagination-safe)
// ---------------------------------------------------------------------------

export const TASK_SORT_FIELDS = [
  "createdAt",
  "code",
  "title",
  "startDate",
  "dueDate",
  "actualStartAt",
  "actualEndAt",
  "estimate",
  "loggedMinutes",
  "status",
  "priority",
] as const;
type TaskSortField = (typeof TASK_SORT_FIELDS)[number];

interface TaskSort {
  field: TaskSortField;
  dir: 1 | -1;
}

/** `?sort=<field>&dir=asc|desc` — default newest first. */
function parseTaskSort(req: Request): TaskSort | Invalid {
  const { sort, dir } = req.query;
  if (dir !== undefined && dir !== "" && dir !== "asc" && dir !== "desc") {
    return { status: 400, error: "dir must be asc or desc" };
  }
  if (sort === undefined || sort === "") return { field: "createdAt", dir: dir === "asc" ? 1 : -1 };
  if (typeof sort !== "string" || !TASK_SORT_FIELDS.includes(sort as TaskSortField)) {
    return { status: 400, error: `sort must be one of: ${TASK_SORT_FIELDS.join(", ")}` };
  }
  return { field: sort as TaskSortField, dir: dir === "desc" ? -1 : 1 };
}

/** Sort key that puts missing values last in either direction. */
function missingLast(field: string): Record<string, unknown> {
  return { $cond: [{ $eq: [{ $ifNull: [`$${field}`, null] }, null] }, 1, 0] };
}

/**
 * Ids of one page of tasks matching `filter`, in `sort` order. Computed sorts
 * (hours logged, workflow status order, priority rank) run in the aggregation,
 * so skip/limit stay correct across pages. `_id` breaks ties for stable paging.
 */
async function sortedTaskIds(
  filter: Record<string, unknown>,
  sort: TaskSort,
  limit: number | null,
  offset: number
): Promise<mongoose.Types.ObjectId[]> {
  const d = sort.dir;
  const pipeline: PipelineStage[] = [{ $match: filter }];
  let order: Record<string, 1 | -1>;
  switch (sort.field) {
    case "code":
      // Project tasks by short code; standalone tasks ("#12") by number.
      // Natural (PEAR-2 < PEAR-12), case-insensitive — see lib/naturalSort.ts.
      pipeline.push({ $addFields: { _sortKey: naturalSortKey("$shortCode") } });
      order = { _sortKey: d, number: d, _id: d };
      break;
    case "title":
      pipeline.push({ $addFields: { _sortKey: naturalSortKey("$title") } });
      order = { _sortKey: d, _id: d };
      break;
    case "startDate":
    case "dueDate":
    case "actualStartAt":
    case "actualEndAt":
      pipeline.push({ $addFields: { _missing: missingLast(sort.field) } });
      order = { _missing: 1, [sort.field]: d, _id: d };
      break;
    case "estimate":
      pipeline.push({ $addFields: { _missing: missingLast("estimateMinutes") } });
      order = { _missing: 1, estimateMinutes: d, _id: d };
      break;
    case "loggedMinutes":
      pipeline.push(
        {
          $lookup: {
            from: TimeLog.collection.name,
            let: { taskId: "$_id" },
            pipeline: [
              {
                $match: {
                  $expr: { $eq: ["$task", "$$taskId"] },
                  endTime: { $ne: null },
                  status: { $in: ["pending", "approved"] },
                },
              },
              { $group: { _id: null, minutes: { $sum: "$durationMinutes" } } },
            ],
            as: "_logged",
          },
        },
        { $addFields: { _loggedMinutes: { $ifNull: [{ $arrayElemAt: ["$_logged.minutes", 0] }, 0] } } }
      );
      order = { _loggedMinutes: d, _id: d };
      break;
    case "status":
      pipeline.push({ $addFields: { _rank: { $indexOfArray: [[...TASK_STATUSES], "$status"] } } });
      order = { _rank: d, _id: d };
      break;
    case "priority":
      pipeline.push({ $addFields: { _rank: { $indexOfArray: [[...TASK_PRIORITIES], "$priority"] } } });
      order = { _rank: d, _id: d };
      break;
    default:
      order = { createdAt: d, _id: d };
  }
  pipeline.push({ $sort: order });
  if (offset > 0) pipeline.push({ $skip: offset });
  if (limit !== null) pipeline.push({ $limit: limit });
  pipeline.push({ $project: { _id: 1 } });

  const rows = await Task.aggregate<{ _id: mongoose.Types.ObjectId }>(pipeline);
  return rows.map((r) => r._id);
}

/** Loads `ids` (populated, lean — read-only list rows) preserving their order. */
async function loadTasksInOrder(ids: mongoose.Types.ObjectId[]): Promise<LeanTask[]> {
  if (ids.length === 0) return [];
  const docs = await Task.find({ _id: { $in: ids } }).populate(TASK_POPULATE).lean<LeanTask[]>();
  const byId = new Map(docs.map((t) => [t._id.toString(), t]));
  return ids.flatMap((id) => byId.get(id.toString()) ?? []);
}

/** Copies generated per recurring parent (recurring list "copies" column). */
async function copyCounts(ids: mongoose.Types.ObjectId[]): Promise<Map<string, number>> {
  if (ids.length === 0) return new Map();
  const rows = await Task.aggregate<{ _id: mongoose.Types.ObjectId; count: number }>([
    { $match: { recurringParent: { $in: ids } } },
    { $group: { _id: "$recurringParent", count: { $sum: 1 } } },
  ]);
  return new Map(rows.map((r) => [r._id.toString(), r.count]));
}

/** Shared list responder for `/`, `/mine` and `/created`. */
async function respondWithList(
  req: Request,
  res: Response,
  and: Record<string, unknown>[],
  options: { markAccess?: boolean } = {}
): Promise<void> {
  const { limit, offset } = parsePagination(req);
  const statusError = applyStatusFilter(req, and);
  if (statusError) {
    res.status(statusError.status).json({ error: statusError.error });
    return;
  }
  const sort = parseTaskSort(req);
  if (isInvalid(sort)) {
    res.status(sort.status).json({ error: sort.error });
    return;
  }

  const filter = { $and: and };
  const [ids, total] = await Promise.all([sortedTaskIds(filter, sort, limit, offset), Task.countDocuments(filter)]);
  const tasks = await serializeTasks(await loadTasksInOrder(ids), req.user);
  if (options.markAccess) await markRowAccess(req.user!, tasks);

  if (req.query.recurring === "true") {
    const counts = await copyCounts(ids);
    for (const task of tasks) task.copyCount = counts.get(String(task._id)) ?? 0;
  }
  res.json({ tasks, total, limit, offset });
}

/**
 * Re-normalises a column's positions when a fractional insert collapsed the gap
 * between neighbours (float precision exhausted). The moved task keeps its
 * intended slot: after the previous neighbour or before the next one.
 */
async function normalizeColumnIfNeeded(task: ITask): Promise<void> {
  const [prev, next] = await Promise.all([
    Task.findOne({ status: task.status, _id: { $ne: task._id }, position: { $lte: task.position } })
      .sort({ position: -1 })
      .select("position"),
    Task.findOne({ status: task.status, _id: { $ne: task._id }, position: { $gte: task.position } })
      .sort({ position: 1 })
      .select("position"),
  ]);
  const prevGap = prev ? task.position - prev.position : Infinity;
  const nextGap = next ? next.position - task.position : Infinity;
  if (prevGap >= MIN_POSITION_GAP && nextGap >= MIN_POSITION_GAP) return;

  const others = await Task.find({ status: task.status, _id: { $ne: task._id } })
    .sort({ position: 1, createdAt: 1 })
    .select("_id position");
  const tiedWithPrev = prevGap < MIN_POSITION_GAP;
  let index = others.findIndex((o) =>
    tiedWithPrev ? o.position > task.position : o.position >= task.position
  );
  if (index === -1) index = others.length;
  const ordered = [
    ...others.slice(0, index).map((o) => o._id),
    task._id,
    ...others.slice(index).map((o) => o._id),
  ];

  await Task.bulkWrite(
    ordered.map((id, i) => ({
      updateOne: { filter: { _id: id }, update: { $set: { position: (i + 1) * 1024 } } },
    }))
  );
}

/** Task fields every task email needs. */
/** The task fields the notification emails show (code, project, dates, status). */
export function emailTask(task: ITask) {
  return {
    _id: task._id as mongoose.Types.ObjectId,
    title: task.title,
    dueDate: task.dueDate,
    startDate: task.startDate,
    priority: task.priority,
    status: task.status,
    shortCode: task.shortCode,
    number: task.number,
    project: task.project,
  };
}

/**
 * Anyone @mentioned in the description (and not in `previous`) gets task_mention
 * (in-app + email), whether or not they're on the task; unknown ids and the actor
 * are skipped. People who can't work on the task are told to ask the actor.
 */
async function notifyDescriptionMentions(task: ITask, actor: IUser, previous?: string | null): Promise<void> {
  const before = new Set(richTextMentionIds(previous));
  const added = richTextMentionIds(task.description).filter((id) => !before.has(id) && id !== actor._id.toString());
  if (added.length === 0) return;
  const found = await User.find({ _id: { $in: added } }).select("_id role department isGuest");
  const foundAccess = await Promise.all(found.map((u) => canViewTaskAsync(u, task)));
  // An outside guest not on this task isn't told it exists.
  const users = found.filter((u, i) => foundAccess[i] || !isGuestUser(u));
  if (users.length === 0) return;
  const access = users.map((u) => foundAccess[found.indexOf(u)]!);
  const text = richTextToPlain(task.description);
  const quote = text.length > 600 ? `${text.slice(0, 599)}…` : text;
  const groups: Array<[mongoose.Types.ObjectId[], string]> = [
    [users.filter((_u, i) => access[i]).map((u) => u._id), `${actor.name} mentioned you in the task description.`],
    [
      users.filter((_u, i) => !access[i]).map((u) => u._id),
      `${actor.name} mentioned you in the task description. You may not have access to open this task — ask ${actor.name}.`,
    ],
  ];
  for (const [recipients, intro] of groups) {
    if (recipients.length === 0) continue;
    notifyTask({
      recipients,
      actor,
      type: "task_mention",
      task: emailTask(task),
      title: "You were mentioned",
      message: `${actor.name} mentioned you in the description of "${task.title}"`,
      email: {
        subject: `💬 ${actor.name} mentioned you on: ${task.title}`,
        heading: "You Were Mentioned",
        intro,
        quote,
        quoteAuthor: actor.name,
        buttonLabel: "Open task",
      },
    });
  }
}

const STATUS_LABELS: Record<TaskStatus, string> = {
  todo: "To do",
  in_progress: "In progress",
  in_review: "In review",
  completed: "Completed",
  rejected: "Rejected",
};

/**
 * Shared by PATCH /:id/status, PATCH /:id/move and POST /bulk: validates the
 * transition for the caller, applies side fields, persists, and fans out
 * history / activity / notifications / SSE. `previousStatus` is captured BEFORE
 * mutating. Returns an `Invalid` (nothing written) when the move isn't allowed.
 */
/**
 * Completion rule: a task can't be completed (or sent for review) without a final
 * deliverable — an uploaded final file, a link, or an outcome note — and without
 * time logged on it. Returns the reason, or null when it may complete.
 */
// Completion needs the final file / link or an outcome note (logged time is optional).
/**
 * A task can be completed only with (1) a record of the outcome — an outcome
 * note, the final file or link, or a file on the task — and (2) time spent logged.
 */
/**
 * Closing a task needs all three: the time spent (a time log), the final deliverable
 * (a link, or a file / image uploaded as the final file — the brief's files don't
 * count) and an outcome note.
 */
async function completionBlocker(task: ITask): Promise<string | null> {
  const log = await TimeLog.exists({ task: task._id, status: { $ne: "rejected" } });
  const missing: string[] = [];
  if (!log) missing.push("log the time spent");
  if (!task.finalFile?.fileId && !task.finalFile?.url) missing.push("add the final link or file / image");
  if (!task.submissionNotes?.trim()) missing.push("write an outcome note");
  if (missing.length === 0) return null;
  const list = missing.length === 1 ? missing[0]! : `${missing.slice(0, -1).join(", ")} and ${missing.at(-1)}`;
  return `To close this task, ${list}.`;
}

/** Tasks over their project's approved scope can't move (or take time) until leadership approves them. */
export function overScopeBlock(task: Pick<ITask, "overScope">): Invalid | null {
  // Tasks flagged while the wall was up are free now; only a past "not approved" still stands.
  if (task.overScope?.status === "pending" && SCOPE_NEEDS_APPROVAL) {
    return { status: 409, error: `This task goes over the approved scope (${task.overScope.unit}). It's blocked until leadership approves it.` };
  }
  if (task.overScope?.status === "rejected") {
    return { status: 409, error: "Leadership didn't approve this task beyond the scope, so it can't be worked on." };
  }
  return null;
}

/**
 * The scope wall: a task naming a deliverable beyond its unit's approved total (Reel 12 of 10, or a
 * unit the scope doesn't have) is extra work — pending until leadership approves it. Null = within
 * the scope, a rework, a project without scope, or a deliverable leadership already approved.
 */
async function scopeWall(
  project: Pick<IProject, "_id" | "scopeItems"> | null | undefined,
  titleParts: Pick<ITaskTitleParts, "unit" | "quantity" | "items"> | null | undefined,
  iteration: string | null | undefined,
  except?: mongoose.Types.ObjectId
): Promise<ITask["overScope"]> {
  // No approval for work beyond the scope: nothing is flagged (the Scope Creep report still shows it).
  if (!SCOPE_NEEDS_APPROVAL) return null;
  if (!project || !project.scopeItems?.length || iteration === "rework" || !titleParts) return null;
  const totals = scopeTotals(project.scopeItems);
  const projectId = project._id as mongoose.Types.ObjectId;
  // Every deliverable the task covers (Video 9, 11, 12 of 10 and Static 2: Video 11 and 12 are extra)
  // that leadership hasn't approved yet.
  const extras: Array<{ unit: string; n: number }> = [];
  for (const d of deliverablesOf(titleParts)) {
    // "Others" is never checked against the scope.
    if (isUncountedUnit(d.unit)) continue;
    const allowed = totals.get(d.unit.trim().toLowerCase())?.total ?? 0;
    if (d.n > allowed && !(await extraDeliverableApproved(projectId, d.unit, d.n, except))) extras.push(d);
  }
  if (extras.length === 0) return null;
  // The flag names the type(s) over; the figures are for the first one.
  const first = extras[0]!.unit;
  const key = first.trim().toLowerCase();
  const allowed = totals.get(key)?.total ?? 0;
  const used = (await deliverableUsage([projectId], first)).filter((r) => r.n >= 1 && r.n <= allowed).length;
  const units = [...new Map(extras.map((d) => [d.unit.trim().toLowerCase(), totals.get(d.unit.trim().toLowerCase())?.unit ?? d.unit])).values()];
  return { status: "pending", unit: units.join(", "), allowed, used, requested: extras.length };
}

/** "Video 11, 12": the deliverables of the task beyond the scope's totals. */
function extrasLabel(task: Pick<ITask, "titleParts">, project: Pick<IProject, "scopeItems"> | null | undefined): string {
  const totals = scopeTotals(project?.scopeItems ?? []);
  const all = deliverablesOf(task.titleParts);
  const extras = all.filter((d) => !isUncountedUnit(d.unit) && d.n > (totals.get(d.unit.trim().toLowerCase())?.total ?? 0));
  // Named by count: "2 Static" more than the scope; by number: "Video 11, 12".
  if (task.titleParts?.counted) return countsLabel(extras.length ? extras : all) || "?";
  return deliverablesLabel(extras.length ? extras : all) || "?";
}

/** Leadership is asked to approve the extra (the creator and assignees hear the decision). */
function notifyOverScope(task: ITask, project: Pick<IProject, "name" | "scopeItems">, actor: IUser, verb: "added" | "changed"): void {
  if (task.overScope?.status !== "pending") return;
  const over = task.overScope;
  const extras = extrasLabel(task, project);
  void projectApproverIds().then((recipients) =>
    notifyUsers({
      recipients,
      actor,
      type: "task_over_scope",
      title: "Task over the approved scope",
      message: `${actor.name} ${verb} "${task.title}" in ${project.name}: ${extras} ${over.requested > 1 ? "are" : "is"} beyond the approved scope.`,
      link: "/approvals",
      email: {
        subject: `Over scope: ${task.title}`,
        heading: "Task Over The Approved Scope",
        intro: `${actor.name} ${verb} a task beyond the project's approved scope. It's blocked until leadership approves it.`,
        cardTitle: task.title,
        rows: [
          ["Project", project.name],
          ["Unit", over.unit],
          ["Approved", String(over.allowed)],
          ["Deliverables with tasks", String(over.used)],
          ["This task", `${extras} (extra)`],
        ],
        buttonLabel: "Review in Approvals",
      },
    })
  );
}

export async function applyStatusChange(
  user: IUser,
  task: ITask,
  to: TaskStatus,
  position: number | undefined,
  ip: string | undefined,
  /**
   * `authorized`: the caller already checked who may do this (the Pitch tracker's step
   * outcomes), so the assignee / creator and transition checks are skipped, and so is the
   * completion requirement (a pitch step closes with its outcome note only).
   */
  options: { authorized?: boolean } = {}
): Promise<Invalid | { changed: boolean }> {
  const blocked = overScopeBlock(task);
  if (blocked) return blocked;
  const flags = await taskProjectFlags(task, user);
  const manager = canManageTask(user, task, flags);

  if (!options.authorized && !manager && !isAssignee(user, task)) {
    return { status: 403, error: "You can only move tasks assigned to you or created by you" };
  }
  const transition = { skipReview: flags.skipReview, projectManager: flags.projectManager };
  if (!options.authorized && !canTransition(user, task, to, transition)) {
    const allowed = allowedTransitions(user, task, transition);
    return {
      status: 400,
      error: `Cannot transition from "${task.status}" to "${to}". Allowed: ${allowed.join(", ") || "none"}`,
    };
  }

  if (!options.authorized && (to === "completed" || to === "in_review") && task.status !== to && task.status !== "in_review") {
    const blocker = await completionBlocker(task);
    if (blocker) return { status: 400, error: blocker };
  }

  const previousStatus = task.status;
  const statusChanged = previousStatus !== to;
  const now = new Date();

  if (statusChanged) {
    task.status = to;
    if (to === "in_review") {
      task.submittedAt = now;
    }
    if (to === "completed") {
      task.completedAt = now;
      task.reviewedAt = now;
      task.reviewedBy = user._id;
    } else {
      task.completedAt = null;
    }
    if (to === "rejected") {
      task.reviewedAt = now;
      task.reviewedBy = user._id;
    }
    await applyAutoActualDates(task, previousStatus, to, now);
  }

  if (position !== undefined) {
    task.position = position;
  } else if (statusChanged) {
    // No explicit slot → bottom of the destination column
    task.position = Date.now();
  }

  await task.save();
  if (to === "completed") void syncActualDatesFromLogs(task._id as mongoose.Types.ObjectId);
  // Outcome readiness (advice only — never blocks; errors are swallowed inside).
  if (statusChanged && (to === "completed" || to === "in_review")) await recordOutcomeReadiness(task._id as mongoose.Types.ObjectId);
  await normalizeColumnIfNeeded(task);

  if (statusChanged) {
    recordTaskHistory(task._id as mongoose.Types.ObjectId, user, "status_changed", {
      from: previousStatus,
      to,
    });

    logActivity({
      action: "task_status_updated",
      actor: user,
      targetType: "task",
      targetId: task._id as mongoose.Types.ObjectId,
      targetName: task.title,
      details: { from: previousStatus, to },
      ip,
    });

    // A creator/admin dragging an in-review card to Completed/Rejected is a review.
    const isReview = previousStatus === "in_review" && (to === "completed" || to === "rejected");
    if (isReview) {
      const approved = to === "completed";
      notifyTask({
        recipients: task.assignees,
        actor: user,
        type: approved ? "task_approved" : "task_rejected",
        task: emailTask(task),
        title: approved ? "Task approved" : "Task rejected",
        message: `Your task "${task.title}" has been ${approved ? "approved" : "rejected"}.`,
        email: {
          subject: approved ? `✅ Task Approved: ${task.title}` : `❌ Task Rejected: ${task.title}`,
          heading: approved ? "Task Approved" : "Task Rejected",
          intro: `${user.name} ${approved ? "approved" : "rejected"} your task.`,
        },
      });
    } else {
      notifyTask({
        recipients: [...task.assignees, task.assignedBy],
        actor: user,
        type: "task_status_changed",
        task: emailTask(task),
        title: "Task status changed",
        message: `${user.name} moved "${task.title}" from ${STATUS_LABELS[previousStatus]} to ${STATUS_LABELS[to]}.`,
        email: {
          subject: `🔄 ${task.title}: ${STATUS_LABELS[to]}`,
          heading: "Task Status Changed",
          intro: `${user.name} moved this task from ${STATUS_LABELS[previousStatus]} to ${STATUS_LABELS[to]}.`,
        },
      });
    }
  }

  pushTaskUpdate(task, statusChanged ? "status-changed" : "moved", {
    previousStatus,
    position: task.position,
    actorId: user._id.toString(),
  });
  if (statusChanged) scheduleProgressRecalc(task.project ?? null);
  return { changed: statusChanged };
}

/** HTTP wrapper around `applyStatusChange` — responds with the task detail. */
async function changeStatus(
  req: Request,
  res: Response,
  task: ITask,
  to: TaskStatus,
  position: number | undefined
): Promise<void> {
  const user = req.user!;
  const result = await applyStatusChange(user, task, to, position, req.ip);
  if (isInvalid(result)) {
    res.status(result.status).json({ error: result.error });
    return;
  }
  const detail = await loadTaskDetail(task._id as mongoose.Types.ObjectId, user);
  res.json(detail);
}

// ---------------------------------------------------------------------------
// Interfaces
// ---------------------------------------------------------------------------

export interface CreateTaskBody {
  project?: unknown;
  /** Controlled name parts { unit, quantity, shortName }; the title is composed from them. */
  titleParts?: unknown;
  /** "new" | "rework". */
  iteration?: unknown;
  /** Rework: the original task (same project). */
  reworkOf?: unknown;
  /** Rework: "internal" (our review) | "external" (the client's review). */
  reworkSource?: unknown;
  /** The form uploads attachments right after creation (they count as the brief). */
  hasAttachments?: unknown;
  milestone?: unknown;
  title?: unknown;
  description?: unknown;
  assignees?: unknown;
  /** Legacy single-assignee field — still accepted. */
  assignedTo?: unknown;
  priority?: unknown;
  startDate?: unknown;
  dueDate?: unknown;
  labels?: unknown;
  category?: unknown;
  subtasks?: unknown;
  recurrence?: unknown;
  /** Estimated time in minutes (0-100000) or null. */
  estimateMinutes?: unknown;
}

type UpdateTaskBody = Omit<CreateTaskBody, "subtasks"> & {
  /** ISO date-time; null clears it (back to automatic). */
  actualStartAt?: unknown;
  actualEndAt?: unknown;
};

interface UpdateStatusBody {
  status?: unknown;
}

interface MoveTaskBody {
  status?: unknown;
  position?: unknown;
}

interface SubmitTaskBody {
  submissionNotes?: unknown;
  /** "on" | "off" — mandatory when closing. */
  parity?: unknown;
  /** A file already uploaded to this task (Files) that is the final deliverable. */
  finalFileId?: unknown;
  /** Or a link to the final deliverable (http/https). */
  finalUrl?: unknown;
  /** Or several links (up to MAX_FINAL_LINKS); takes the place of finalUrl. */
  finalUrls?: unknown;
}

const MAX_FINAL_LINKS = 10;

interface ReviewTaskBody {
  decision?: unknown;
  reviewNotes?: unknown;
}

// ---------------------------------------------------------------------------
// Controllers
// ---------------------------------------------------------------------------

export interface CreateTaskOptions {
  /** Tasks created in the app's task form: project, brief, estimate, iteration and the controlled name are required. */
  enforceRules?: boolean;
  /** Imports may add tasks to projects whose month has ended; everything else may not. */
  allowClosedProject?: boolean;
  /** History action for the "created" row (meetings use "created_from_meeting"). */
  historyAction?: TaskHistoryAction;
  /** Links the task back to a meeting transcript line. */
  sourceMeeting?: ITaskSourceMeeting | null;
  /** Initial status (imports); default "todo". */
  status?: TaskStatus;
  /** false = in-app notifications only, no emails (bulk imports). Default true. */
  sendEmail?: boolean;
  /** Actual start / end supplied by an import (source "import"; validated by the caller). */
  actual?: { start: Date | null; end: Date | null };
  /** The pitch tasks and the brand flow's lead tasks may go on a project without scope. */
  allowNoScope?: boolean;
}

/** Shown when a task is added to a new project that has no scope yet. */
export const NO_SCOPE_MESSAGE = "This project has no scope yet — add its scope (or the brand's) before adding tasks.";

/** True when the project's rules refuse tasks: a new project (requiresScope) without scope rows. */
export function projectBlocksTasks(project: Pick<IProject, "requiresScope" | "scopeItems">): boolean {
  return Boolean(project.requiresScope) && (project.scopeItems ?? []).length === 0;
}

/**
 * Creates and assigns a task (POST /, POST /:id/duplicate and
 * POST /api/meetings/:id/tasks share this path): validation, project
 * membership, short code + global number, history, activity, `task_assigned`
 * notifications and SSE. Heads can only assign to members of their own department.
 */
/** `titleParts` -> validated parts, undefined when absent. */
function parseTitleParts(raw: unknown): ITaskTitleParts | undefined | Invalid {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "object") return { status: 400, error: "titleParts must be { unit, quantity, shortName }" };
  const r = raw as { unit?: unknown; quantity?: unknown; items?: unknown; counted?: unknown; shortName?: unknown };
  // Named by count ("5 Static"): the items are then numbers 1 … count of each type.
  const counted = r.counted === true;
  const shortName = typeof r.shortName === "string" ? r.shortName.trim() : "";
  // One task for several deliverables — any selection, of one type or several: items [{ unit, n }].
  let items: Array<{ unit: string; n: number }> | null = null;
  if (r.items !== undefined && r.items !== null) {
    if (!Array.isArray(r.items) || r.items.length === 0) return { status: 400, error: "items must be a list of { unit, n }" };
    if (r.items.length > TASK_TITLE_LIMITS.itemsMax) return { status: 400, error: `A task can cover at most ${TASK_TITLE_LIMITS.itemsMax} deliverables` };
    const seen = new Map<string, { unit: string; n: number }>();
    const order = new Map<string, number>();
    for (const entry of r.items as Array<{ unit?: unknown; n?: unknown }>) {
      const u = typeof entry?.unit === "string" ? entry.unit.trim() : "";
      const n = typeof entry?.n === "number" ? entry.n : Number(entry?.n);
      if (!u || u.length > TASK_TITLE_LIMITS.unitMax) return { status: 400, error: `Scope unit is required (max ${TASK_TITLE_LIMITS.unitMax} characters)` };
      if (!Number.isInteger(n) || n < 1 || n > TASK_TITLE_LIMITS.quantityMax) return { status: 400, error: `Deliverable numbers must be whole numbers from 1 to ${TASK_TITLE_LIMITS.quantityMax}` };
      if (!order.has(u.toLowerCase())) order.set(u.toLowerCase(), order.size);
      seen.set(`${u.toLowerCase()}#${n}`, { unit: u, n });
    }
    // By type (in the order picked), then by number.
    items = [...seen.values()].sort((a, b) => order.get(a.unit.toLowerCase())! - order.get(b.unit.toLowerCase())! || a.n - b.n);
  }
  const unit = items ? items[0]!.unit : typeof r.unit === "string" ? r.unit.trim() : "";
  const quantity = items ? items[0]!.n : typeof r.quantity === "number" ? r.quantity : Number(r.quantity);
  if (!unit || unit.length > TASK_TITLE_LIMITS.unitMax) {
    return { status: 400, error: `Scope unit is required (max ${TASK_TITLE_LIMITS.unitMax} characters)` };
  }
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > TASK_TITLE_LIMITS.quantityMax) {
    return { status: 400, error: `Quantity must be a whole number from 1 to ${TASK_TITLE_LIMITS.quantityMax}` };
  }
  if (!shortName || shortName.length > TASK_TITLE_LIMITS.shortNameMax) {
    return { status: 400, error: `Short name is required (max ${TASK_TITLE_LIMITS.shortNameMax} characters)` };
  }
  if (items && items.length > 1) {
    const parts: ITaskTitleParts = { unit, quantity, items, ...(counted ? { counted: true } : {}), shortName };
    if (composeTaskTitle(parts).length > 200) return { status: 400, error: "The task name gets too long with this selection — pick fewer types, or split it into two tasks" };
    return parts;
  }
  return { unit, quantity, ...(counted ? { counted: true } : {}), shortName };
}

/** `reworkSource` -> "internal" | "external", undefined when absent. */
function parseReworkSource(raw: unknown): ReworkSource | undefined | FieldInvalid {
  if (raw === undefined || raw === null || raw === "") return undefined;
  if (typeof raw !== "string" || !(REWORK_SOURCES as readonly string[]).includes(raw)) {
    return { status: 400, error: 'reworkSource must be "internal" or "external"', field: "reworkSource" };
  }
  return raw as ReworkSource;
}

const REWORK_SOURCE_REQUIRED: FieldInvalid = {
  status: 400,
  error: "Choose whose review asked for this rework: internal or external",
  field: "reworkSource",
};

/** `iteration` -> "new" | "rework", undefined when absent. */
function parseIteration(raw: unknown): TaskIteration | undefined | Invalid {
  if (raw === undefined || raw === null || raw === "") return undefined;
  if (typeof raw !== "string" || !(TASK_ITERATIONS as readonly string[]).includes(raw)) {
    return { status: 400, error: 'iteration must be "new" or "rework"' };
  }
  return raw as TaskIteration;
}

export async function createTaskCore(
  actor: IUser,
  body: CreateTaskBody,
  ip: string | undefined,
  historyExtra: Record<string, unknown> = {},
  options: CreateTaskOptions = {}
): Promise<Invalid | { taskId: mongoose.Types.ObjectId; warnings: string[] }> {
  // Rework: only the original task is needed. Project, assignees, brief and a due
  // date come from it when not given; its files are copied after the task is created.
  let reworkSourceFiles = 0;
  if (body.iteration === "rework" && typeof body.reworkOf === "string" && mongoose.isValidObjectId(body.reworkOf)) {
    const source = await Task.findById(body.reworkOf).select("project assignees assignedBy department subtasks.assignee description dueDate");
    if (source && (await canViewTaskAsync(actor, source))) {
      reworkSourceFiles = await TaskFile.countDocuments({ task: source._id, subtask: null });
      const blank = (v: unknown) => v === undefined || v === null || v === "" || (Array.isArray(v) && v.length === 0);
      body = {
        ...body,
        ...(blank(body.project) && source.project ? { project: source.project.toString() } : {}),
        ...(blank(body.assignees) ? { assignees: source.assignees.map(String) } : {}),
        ...(blank(body.description) && source.description ? { description: source.description } : {}),
        ...(blank(body.dueDate) ? { dueDate: addDays(appToday(), 2).toISOString().slice(0, 10) } : {}),
        ...(reworkSourceFiles > 0 ? { hasAttachments: true } : {}),
      };
    }
  }
  const { description, priority } = body;
  let titleParts = parseTitleParts(body.titleParts);
  if (isInvalid(titleParts)) return titleParts;
  const iteration = parseIteration(body.iteration);
  if (isInvalid(iteration)) return iteration;
  // A rework records whose review asked for it; anything else never carries it.
  const isRework = iteration === "rework" || (body.reworkOf !== undefined && body.reworkOf !== null && body.reworkOf !== "");
  const reworkSource = parseReworkSource(body.reworkSource);
  if (isInvalid(reworkSource)) return reworkSource;
  if (isRework && !reworkSource) return REWORK_SOURCE_REQUIRED;
  let title: unknown = titleParts ? composeTaskTitle(titleParts) : body.title;

  // Project tasks: admins, heads, the project manager and members. Standalone tasks: heads/admins.
  let project: IProject | null = null;
  if (body.project !== undefined && body.project !== null && body.project !== "") {
    const resolved = await resolveTaskProject(actor, body.project);
    if (isInvalid(resolved)) {
      return resolved;
    }
    if (!options.allowClosedProject && isProjectExpired(resolved)) {
      return { status: 400, error: PROJECT_CLOSED_MESSAGE };
    }
    if (!options.allowClosedProject && !isProjectApproved(resolved)) {
      return { status: 400, error: await notApprovedMessage(resolved) };
    }
    // No tasks before scope (new projects; older ones are only flagged).
    if (!options.allowNoScope && projectBlocksTasks(resolved)) {
      return { status: 409, error: NO_SCOPE_MESSAGE };
    }
    project = resolved;
  } else if (actor.role === "employee") {
    return { status: 403, error: "Only heads and admins can create tasks outside a project" };
  }
  let milestone: IMilestone | null = null;
  if (body.milestone !== undefined) {
    const resolved = await resolveMilestone(body.milestone, project);
    if (isInvalid(resolved)) {
      return resolved;
    }
    milestone = resolved;
  }

  // Validate title (rework is named from the original task further down)
  const autoNamed = iteration === "rework" && typeof body.reworkOf === "string" && body.reworkOf !== "";
  if (autoNamed && (typeof title !== "string" || !title.trim())) title = "Rework";
  if (typeof title !== "string" || !title.trim()) {
    return { status: 400, error: "title is required" };
  }
  if (title.trim().length > 200) {
    return { status: 400, error: "title must be 200 characters or fewer" };
  }

  // Description validation
  if (description !== undefined && description !== null && (typeof description !== "string" || description.trim().length > TASK_LIMITS.maxDescription)) {
    return { status: 400, error: `description must be ${TASK_LIMITS.maxDescription} characters or fewer` };
  }

  // Validate priority
  if (priority !== undefined && (typeof priority !== "string" || !TASK_PRIORITIES.includes(priority as TaskPriority))) {
    return { status: 400, error: PRIORITY_ERROR };
  }

  // Validate assignees (legacy `assignedTo` is wrapped into a one-item list)
  const rawAssignees =
    body.assignees !== undefined ? body.assignees : body.assignedTo !== undefined ? [body.assignedTo] : undefined;
  const assignees = await resolveAssignees(actor, rawAssignees, { skipDepartmentCheck: Boolean(project) });
  if (isInvalid(assignees)) {
    return assignees;
  }

  // Validate dates
  const startDate = parseOptionalDate(body.startDate, "startDate");
  if (isInvalid(startDate)) {
    return startDate;
  }
  const dueDate = parseOptionalDate(body.dueDate, "dueDate");
  if (isInvalid(dueDate)) {
    return dueDate;
  }
  if (startDate && dueDate && startDate.getTime() > dueDate.getTime()) {
    return { status: 400, error: "startDate must be on or before dueDate" };
  }

  // Labels / category
  let labels: mongoose.Types.ObjectId[] = [];
  if (body.labels !== undefined) {
    const resolved = await resolveLabels(body.labels);
    if (isInvalid(resolved)) {
      return resolved;
    }
    labels = resolved;
  }
  let category: mongoose.Types.ObjectId | null = null;
  if (body.category !== undefined) {
    const resolved = await resolveCategory(body.category);
    if (isInvalid(resolved)) {
      return resolved;
    }
    category = resolved;
  }

  // Initial subtasks
  const assigneeIds = new Set(assignees.map((u) => u._id.toString()));
  let subtasks: Array<Record<string, unknown>> = [];
  if (body.subtasks !== undefined) {
    const parsed = parseInitialSubtasks(body.subtasks, assigneeIds, actor._id);
    if (isInvalid(parsed)) {
      return parsed;
    }
    subtasks = parsed;
  }

  const estimateMinutes = parseEstimate(body.estimateMinutes);
  if (isInvalid(estimateMinutes)) return estimateMinutes;

  // Rework is a task of its own, linked to the original task (same project).
  let reworkOf: ITask | null = null;
  if (body.reworkOf !== undefined && body.reworkOf !== null && body.reworkOf !== "") {
    if (typeof body.reworkOf !== "string" || isInvalidObjectId(body.reworkOf)) {
      return { status: 400, error: "reworkOf must be a valid task ID" };
    }
    reworkOf = await Task.findById(body.reworkOf);
    if (!reworkOf) return { status: 404, error: "The task being reworked was not found" };
    if (!project || !reworkOf.project || !reworkOf.project.equals(project._id as mongoose.Types.ObjectId)) {
      return { status: 400, error: "The rework must be in the same project as the original task" };
    }
    if (iteration === "rework") {
      // Auto-versioned name: the original's name + R<round> ("Video 1 – Teaser R2").
      const round = (await Task.countDocuments({ reworkOf: reworkOf._id })) + 1;
      const base = reworkOf.titleParts ?? { unit: "Rework", quantity: 1, shortName: reworkOf.title };
      const shortName = `${base.shortName.replace(/\s+R\d+$/, "").slice(0, TASK_TITLE_LIMITS.shortNameMax - 5)} R${round}`;
      // A rework is against the whole task: every deliverable the original covers (nothing ticked yet).
      const covered = deliverablesOf(reworkOf.titleParts);
      titleParts = { unit: base.unit, quantity: base.quantity, ...(covered.length > 1 ? { items: covered } : {}), ...(base.counted ? { counted: true } : {}), shortName };
      title = composeTaskTitle(titleParts);
    }
  }

  // App-created tasks (the task form): every task sits under a project, carries a brief
  // (description or attachment), the iteration and a controlled name. Rework tasks
  // name the original task they rework.
  if (options.enforceRules) {
    if (!project) return { status: 400, error: "Every task must belong to a project (pick one)" };
    const hasDescription = typeof description === "string" && richTextToPlain(description).trim().length > 0;
    // A written brief is required; a brief file or link is optional (a rework gets the
    // original's when left empty).
    if (!hasDescription) {
      return { status: 400, error: "Add the brief: write a description of the work" };
    }
    if (!titleParts) return { status: 400, error: "Task name needs a scope unit, a quantity and a short name" };
    if (!iteration) return { status: 400, error: "Choose the iteration: new work or rework" };
    if (iteration === "rework" && !reworkOf) {
      return { status: 400, error: "Choose the task this rework is for" };
    }
    // Rework also needs a due date (the brief rule is the same as new work).
    if (iteration === "rework") {
      if (body.dueDate === undefined || body.dueDate === null || body.dueDate === "") {
        return { status: 400, error: "Choose the due date for this rework" };
      }
    }
  }

  // Scoped projects: the title parts name a deliverable (Video 3 of 15). Any number of tasks
  // may work on one deliverable; a number beyond the unit's approved total is extra work,
  // flagged and blocked until an admin approves it (once approved, more tasks on it are fine).
  // Reworks don't count.
  // A hard wall: it holds however the task is created (the form, a copy, an import, a meeting …).
  const overScope: ITask["overScope"] = await scopeWall(project, titleParts, iteration);

  // Recurrence
  let recurrence: ITaskRecurrence | null = null;
  if (body.recurrence !== undefined) {
    const parsed = parseRecurrence(body.recurrence, startDate);
    if (isInvalid(parsed)) {
      return parsed;
    }
    recurrence = parsed;
  }

  // Tasks go only to people on the manpower plan (the task form; system-made tasks — pitch steps,
  // imports, meetings — keep their assignees).
  if (options.enforceRules) {
    const offPlan = await offPlanAssignees(project, assignees);
    if (offPlan) return offPlan;
  }
  // Project membership rule (auto-adds non-members when the actor manages the project)
  if (project) {
    const ensured = await ensureProjectMembers(actor, project, assignees, options.sendEmail !== false);
    if (isInvalid(ensured)) {
      return ensured;
    }
  }
  const initialStatus: TaskStatus = options.status ?? "todo";
  if (!TASK_STATUSES.includes(initialStatus)) return { status: 400, error: STATUS_ERROR };
  const shortCode = project ? await nextShortCode(project._id as mongoose.Types.ObjectId) : null;
  const number = await nextTaskNumber();
  const warnings = milestoneWarnings(dueDate, milestone);
  const createdAt = new Date();
  const actual = initialActualDates(initialStatus, createdAt);
  if (options.actual?.start) {
    actual.actualStartAt = options.actual.start;
    actual.actualStartSource = "import";
  }
  if (options.actual?.end) {
    actual.actualEndAt = options.actual.end;
    actual.actualEndSource = "import";
  }

  // Traffic desk: a task created with only traffic managers waits to be routed to the team.
  const trafficManagers = new Set((await getDeliverySettings()).trafficManagers);
  const onlyTraffic = assignees.length > 0 && assignees.every((a) => trafficManagers.has(String(a._id)));
  const task = await Task.create({
    trafficVia: onlyTraffic ? assignees[0]!._id : null,
    assignedAt: onlyTraffic ? null : new Date(),
    title: String(title).trim(),
    description: typeof description === "string" && description.trim() ? sanitizeRichText(description.trim()) : undefined,
    assignees: assignees.map((u) => u._id),
    assignedBy: actor._id,
    department: assignees[0]!.department || project?.departments[0] || null,
    project: project ? project._id : null,
    milestone: milestone ? milestone._id : null,
    shortCode,
    number,
    estimateMinutes: estimateMinutes ?? null,
    iteration: iteration ?? null,
    reworkOf: iteration === "rework" && reworkOf ? reworkOf._id : null,
    reworkSource: iteration === "rework" ? reworkSource ?? null : null,
    ...(titleParts ? { titleParts } : {}),
    category,
    labels,
    priority: (priority as TaskPriority) || "medium",
    startDate: startDate ?? null,
    dueDate: dueDate ?? null,
    position: Date.now(),
    subtasks,
    recurrence,
    status: initialStatus,
    ...(initialStatus === "completed" ? { completedAt: createdAt } : {}),
    ...(initialStatus === "in_review" ? { submittedAt: createdAt } : {}),
    ...actual,
    sourceMeeting: options.sourceMeeting ?? null,
    overScope,
  });
  const taskId = task._id as mongoose.Types.ObjectId;

  // Rework: the original task's files carry over as attachments (own copies).
  // Over the approved scope: leadership is asked to approve the extra.
  // An older project without scope (flagged): the approvers are told, once per project per day.
  if (project && !options.allowNoScope && !historyExtra.importJob && !project.requiresScope && (project.scopeItems ?? []).length === 0) {
    void notifyNoScopeTask(project, actor, String(task.title));
  }
  if (project) notifyOverScope(task, project, actor, "added");

  if (task.reworkOf && reworkSourceFiles > 0) {
    const files = await TaskFile.find({ task: task.reworkOf, subtask: null }).sort({ createdAt: 1 }).limit(TASK_FILE_LIMITS.maxFilesPerTask);
    for (const file of files) {
      try {
        const gridFsId = await copyGridFsFile(file.gridFsId, file.filename, { taskId: taskId.toString(), copiedFrom: file._id.toString() });
        await TaskFile.create({
          task: taskId,
          uploadedBy: file.uploadedBy,
          filename: file.filename,
          mimeType: file.mimeType,
          size: file.size,
          gridFsId,
        });
      } catch (err) {
        console.error("[tasks] rework file copy failed", file._id.toString(), err);
      }
    }
  }

  if (task.reworkOf) {
    recordTaskHistory(task.reworkOf, actor, "rework_added", {
      reworkTask: taskId.toString(),
      title: task.title,
      shortCode: task.shortCode ?? null,
    });
  }

  recordTaskHistory(taskId, actor, options.historyAction ?? "created", {
    assignees: assignees.map((u) => u.name),
    subtasks: subtasks.length,
    ...(initialStatus !== "todo" ? { status: initialStatus } : {}),
    ...historyExtra,
  });

  logActivity({
    action: "task_created",
    actor,
    targetType: "task",
    targetId: taskId,
    targetName: task.title,
    details: { assignees: assignees.map((u) => u.name), priority: task.priority },
    ip,
  });

  // Notify every assignee
  notifyTask({
    recipients: task.assignees,
    actor,
    type: "task_assigned",
    task: emailTask(task),
    title: "New task assigned",
    message: `${actor.name} assigned you a new task: ${task.title}`,
    skipEmail: options.sendEmail === false,
    email: {
      subject: `📋 New Task Assigned: ${task.title}`,
      heading: "New Task Assigned",
      intro: `${actor.name} assigned a new task to you.`,
      quote: richTextToPlain(task.description) || null,
    },
  });

  // Real-time SSE push to assignees, creator and watchers
  pushTaskUpdate(task, "created", { actorId: actor._id.toString() });
  scheduleBriefCheck(taskId);
  scheduleTaskTag(taskId);
  if (project) {
    scheduleProgressRecalc(project._id as mongoose.Types.ObjectId);
    pushProjectUpdate(project, "task-created", { taskId: taskId.toString(), shortCode });
  }

  return { taskId, warnings };
}

/**
 * Head or admin (or a project manager in their project): creates and assigns a task.
 * Heads can only assign to members of their own department.
 */
export async function createTask(req: Request, res: Response): Promise<void> {
  const actor = req.user!;
  const body = { ...((req.body ?? {}) as CreateTaskBody & { guests?: unknown }) };
  // Outside people typed in the form are assigned too (a guest account is made for new ones).
  const { prepareFormGuests, inviteFormGuests } = await import("./taskGuests.js");
  const guests = await prepareFormGuests(body.guests, actor);
  if ("error" in guests) {
    res.status(guests.status).json({ error: guests.error, field: guests.field });
    return;
  }
  delete body.guests;
  if (guests.ids.length) {
    const staff = Array.isArray(body.assignees) ? (body.assignees as unknown[]).map(String) : [];
    body.assignees = [...new Set([...staff, ...guests.ids])];
  }
  const result = await createTaskCore(actor, body, req.ip, {}, { enforceRules: true });
  if (isInvalid(result)) {
    // Nothing half-made: guest accounts made for this form go again.
    if (guests.created.length) await User.deleteMany({ _id: { $in: guests.created.map((u) => u._id) } });
    res.status(result.status).json(invalidJson(result));
    return;
  }
  // Only the task form tells description @mentions (not copies, recurrences or imports).
  const created = await Task.findById(result.taskId);
  if (created) {
    void notifyDescriptionMentions(created, actor).catch((err) => console.error("[tasks] mention notify failed", err));
  }
  const guestInvites = guests.invite.length && created ? await inviteFormGuests(guests.invite, created, actor) : [];
  const detail = await loadTaskDetail(result.taskId, actor);
  res.status(201).json({ ...detail, warnings: result.warnings, ...(guestInvites.length ? { guestInvites } : {}) });
}

/**
 * Any authenticated user: tasks scoped by role.
 * - admin: all; head: created/assigned + their department (any assignee in it);
 * employee: assigned/created. Everyone also sees tasks of projects they manage.
 * Filters: scope (assigned|created|all), status, assignee, department, label, category,
 * priority, due (overdue|today|week), search, plus pagination.
 * `?view=board` returns `{ columns, totals }` grouped by status, ordered by position.
 */
export async function listTasks(req: Request, res: Response): Promise<void> {
  await respondTasks(req, res);
}

/** GET /api/projects/:id/tasks — the task list / board scoped to one project. */
export async function listTasksForProject(req: Request, res: Response, project: IProject): Promise<void> {
  await respondTasks(req, res, project);
}

async function respondTasks(req: Request, res: Response, project?: IProject): Promise<void> {
  const and = await buildListFilter(req, project);
  if (isInvalid(and)) {
    res.status(and.status).json({ error: and.error });
    return;
  }

  if (req.query.view !== "board") {
    await respondWithList(req, res, and, { markAccess: listCompanyWide(req) });
    return;
  }

  const results = await Promise.all(
    TASK_STATUSES.map(async (status) => {
      const filter = { $and: [...and, { status }] };
      const [tasks, total] = await Promise.all([
        Task.find(filter).populate(TASK_POPULATE).sort({ position: 1 }).limit(BOARD_COLUMN_LIMIT).lean<LeanTask[]>(),
        Task.countDocuments(filter),
      ]);
      return { status, tasks, total };
    })
  );

  // One serialization pass (3 count aggregations) for the whole board, not one per column.
  const serialized = await serializeTasks(results.flatMap((r) => r.tasks), req.user);
  if (listCompanyWide(req)) await markRowAccess(req.user!, serialized);
  const columns: Record<string, unknown[]> = {};
  const totals: Record<string, number> = {};
  let offset = 0;
  for (const { status, tasks, total } of results) {
    columns[status] = serialized.slice(offset, offset + tasks.length);
    offset += tasks.length;
    totals[status] = total;
  }
  res.json({ columns, totals, limit: BOARD_COLUMN_LIMIT });
}

/** Any authenticated user: their own assigned tasks, newest first (kept for compatibility). */
export async function myTasks(req: Request, res: Response): Promise<void> {
  const user = req.user!;
  const and: Record<string, unknown>[] = [{ assignees: user._id }];
  const search = searchRegex(req.query.search);
  if (search) and.push({ $or: [{ title: search }, { description: search }] });
  await respondWithList(req, res, and);
}

/** Head or admin: tasks they created, newest first (kept for compatibility). */
export async function createdTasks(req: Request, res: Response): Promise<void> {
  const user = req.user!;
  const and: Record<string, unknown>[] = [{ assignedBy: user._id }];
  const assignee = req.query.assignee;
  if (typeof assignee === "string" && !isInvalidObjectId(assignee)) {
    and.push({ assignees: new mongoose.Types.ObjectId(assignee) });
  }
  const search = searchRegex(req.query.search);
  if (search) and.push({ $or: [{ title: search }, { description: search }] });
  await respondWithList(req, res, and);
}

/**
 * Task detail — populated, with subtasks, the caller's permissions and
 * `access` ("full", or "read" for any other signed-in user: view only).
 */
export async function getTask(req: Request, res: Response): Promise<void> {
  const task = await getReadableTaskOr404(req, res);
  if (!task) return;

  const detail = await loadTaskDetail(task._id as mongoose.Types.ObjectId, req.user!);
  res.json(detail);
}

/** GET /api/tasks/:id/reworks — rework tasks made from this task (its rework history). */
export async function listReworkTasks(req: Request, res: Response): Promise<void> {
  const task = await getReadableTaskOr404(req, res);
  if (!task) return;
  const user = req.user!;
  const reworks = await Task.find({
    reworkOf: task._id,
    ...(isGuestUser(user) ? guestTaskFilter(user._id as mongoose.Types.ObjectId) : {}),
  })
    .select("title shortCode number status priority assignees assignedBy dueDate completedAt createdAt reworkSource")
    .populate([
      { path: "assignees", select: "name email" },
      { path: "assignedBy", select: "name" },
    ])
    .sort({ createdAt: 1 })
    .limit(200)
    .lean();
  res.json({
    tasks: reworks.map((r, index) => ({ ...r, _id: String(r._id), round: index + 1 })),
    total: reworks.length,
  });
}

/** Assignee/creator/admin: changes status (same transition rules as a board move). */
export async function updateStatus(req: Request, res: Response): Promise<void> {
  const task = await getTaskOr404(req, res);
  if (!task) return;

  const { status } = (req.body ?? {}) as UpdateStatusBody;
  if (typeof status !== "string" || !TASK_STATUSES.includes(status as TaskStatus)) {
    res.status(400).json({ error: STATUS_ERROR });
    return;
  }

  await changeStatus(req, res, task, status as TaskStatus, undefined);
}

/**
 * PATCH /tasks/:id/deliverables — `{ unit, n, done }`: tick one deliverable of a task that covers
 * several off (or back on). The people doing the task and whoever manages it; not on a task waiting
 * for a scope decision, and not once it's closed.
 */
export async function tickDeliverable(req: Request, res: Response): Promise<void> {
  const task = await getTaskOr404(req, res);
  if (!task) return;
  const user = req.user!;
  const blocked = overScopeBlock(task);
  if (blocked) {
    res.status(blocked.status).json({ error: blocked.error });
    return;
  }
  const flags = await taskProjectFlags(task, user);
  if (!canManageTask(user, task, flags) && !isAssignee(user, task)) {
    res.status(403).json({ error: "Only the people on the task can tick its deliverables" });
    return;
  }
  if (task.status === "completed" || task.status === "rejected") {
    res.status(400).json({ error: "This task is closed" });
    return;
  }
  const body = (req.body ?? {}) as { unit?: unknown; n?: unknown; done?: unknown };
  const unit = typeof body.unit === "string" ? body.unit.trim().toLowerCase() : "";
  const items = task.titleParts?.items ?? [];
  const item = items.find((d) => d.unit.trim().toLowerCase() === unit && d.n === Number(body.n));
  if (!item || typeof body.done !== "boolean") {
    res.status(400).json({ error: "Send { unit, n, done } for one of the task's deliverables" });
    return;
  }
  if (Boolean(item.done) !== body.done) {
    item.done = body.done;
    item.doneAt = body.done ? new Date() : null;
    item.doneBy = body.done ? (user._id as mongoose.Types.ObjectId) : null;
    task.markModified("titleParts");
    await task.save();
  }
  res.json(await loadTaskDetail(task._id as mongoose.Types.ObjectId, user));
}

/** Board drag: `{ status, position }`. Validates the transition for the caller's role. */
export async function moveTask(req: Request, res: Response): Promise<void> {
  const task = await getTaskOr404(req, res);
  if (!task) return;

  const { status, position } = (req.body ?? {}) as MoveTaskBody;
  if (typeof status !== "string" || !TASK_STATUSES.includes(status as TaskStatus)) {
    res.status(400).json({ error: STATUS_ERROR });
    return;
  }
  if (position !== undefined && (typeof position !== "number" || !Number.isFinite(position))) {
    res.status(400).json({ error: "position must be a finite number" });
    return;
  }

  await changeStatus(req, res, task, status as TaskStatus, position as number | undefined);
}

/**
 * Assignee: submits completed work with notes.
 * Sets status to in_review and notifies the task creator.
 */
export async function submitTask(req: Request, res: Response): Promise<void> {
  const task = await getTaskOr404(req, res);
  if (!task) return;
  const blocked = overScopeBlock(task);
  if (blocked) {
    res.status(blocked.status).json({ error: blocked.error });
    return;
  }

  const user = req.user!;
  if (!isAssignee(user, task)) {
    // Whoever manages the task may also mark it complete on projects without task approval.
    const flags = await taskProjectFlags(task, user);
    if (!(flags.skipReview && canManageTask(user, task, flags))) {
      res.status(403).json({ error: "You can only submit your own tasks" });
      return;
    }
  }

  if (task.status !== "todo" && task.status !== "in_progress" && task.status !== "rejected") {
    res.status(400).json({ error: "Only todo, in_progress, or rejected tasks can be submitted" });
    return;
  }

  const { submissionNotes, finalFileId, finalUrl, finalUrls, parity } = (req.body ?? {}) as SubmitTaskBody;
  if (parity !== undefined && parity !== "on" && parity !== "off") {
    res.status(400).json({ error: "Choose On Pearity or Off Pearity" });
    return;
  }
  if (submissionNotes !== undefined && (typeof submissionNotes !== "string" || submissionNotes.trim().length > 2000)) {
    res.status(400).json({ error: "submissionNotes must be 2000 characters or fewer" });
    return;
  }
  let finalFile: { fileId: mongoose.Types.ObjectId | null; url: string | null; links?: string[]; addedAt: Date } | null = null;
  // Several links: finalUrls; one link: finalUrl (kept for older clients).
  let links: string[] = [];
  if (Array.isArray(finalUrls)) {
    links = [...new Set(finalUrls.map((u) => (typeof u === "string" ? u.trim() : "")).filter(Boolean))];
    if (links.length > MAX_FINAL_LINKS) {
      res.status(400).json({ error: `Add up to ${MAX_FINAL_LINKS} final links` });
      return;
    }
    if (links.some((u) => !/^https?:\/\/\S+$/i.test(u) || u.length > 2000)) {
      res.status(400).json({ error: "Each final link must start with http:// or https://" });
      return;
    }
  } else if (finalUrls !== undefined && finalUrls !== null) {
    res.status(400).json({ error: "finalUrls must be a list of links" });
    return;
  }
  if (finalFileId !== undefined && finalFileId !== null && finalFileId !== "") {
    if (typeof finalFileId !== "string" || isInvalidObjectId(finalFileId)) {
      res.status(400).json({ error: "finalFileId must be a valid file ID" });
      return;
    }
    const exists = await TaskFile.exists({ _id: finalFileId, task: task._id });
    if (!exists) {
      res.status(400).json({ error: "The final file must be uploaded to this task" });
      return;
    }
    finalFile = { fileId: new mongoose.Types.ObjectId(finalFileId), url: null, addedAt: new Date() };
  } else if (finalUrl !== undefined && finalUrl !== null && finalUrl !== "") {
    if (typeof finalUrl !== "string" || !/^https?:\/\/\S+$/i.test(finalUrl.trim()) || finalUrl.trim().length > 2000) {
      res.status(400).json({ error: "The final link must start with http:// or https://" });
      return;
    }
    finalFile = { fileId: null, url: finalUrl.trim(), addedAt: new Date() };
  } else if (links.length > 0) {
    finalFile = { fileId: null, url: links[0]!, links, addedAt: new Date() };
  }
  if (finalFile) task.finalFile = finalFile;
  if (parity !== undefined) task.parity = parity;
  if (submissionNotes !== undefined) {
    task.submissionNotes = typeof submissionNotes === "string" && submissionNotes.trim() ? submissionNotes.trim() : undefined;
  }
  const blocker = await completionBlocker(task);
  if (blocker) {
    res.status(400).json({ error: blocker });
    return;
  }

  const previousStatus = task.status;
  // Projects with requireTaskApproval = false skip the review step.
  const { skipReview } = await taskProjectFlags(task);
  const now = new Date();
  task.status = skipReview ? "completed" : "in_review";
  task.submittedAt = now;
  if (skipReview) {
    task.completedAt = now;
    // Who completed it (shown in the task's Completion box).
    task.reviewedAt = now;
    task.reviewedBy = user._id as mongoose.Types.ObjectId;
  }
  await applyAutoActualDates(task, previousStatus, task.status, now);
  await task.save();
  if (skipReview) void syncActualDatesFromLogs(task._id as mongoose.Types.ObjectId);
  const taskId = task._id as mongoose.Types.ObjectId;
  // Outcome readiness (advice only — never blocks; errors are swallowed inside).
  await recordOutcomeReadiness(taskId);
  scheduleProgressRecalc(task.project ?? null);

  recordTaskHistory(taskId, user, "submitted", {
    from: previousStatus,
    submissionNotes: task.submissionNotes,
    parity: task.parity,
  });

  logActivity({
    action: "task_submitted",
    actor: user,
    targetType: "task",
    targetId: taskId,
    targetName: task.title,
    details: { submissionNotes: task.submissionNotes, parity: task.parity },
    ip: req.ip,
  });

  // Notify the task creator
  notifyTask({
    recipients: [task.assignedBy],
    actor: user,
    type: "task_completed",
    task: emailTask(task),
    title: skipReview ? "Task completed" : "Task submitted for review",
    message: skipReview
      ? `${user.name} completed "${task.title}" (no review required for this project).`
      : `${user.name} has submitted "${task.title}" for your review.`,
    email: {
      subject: skipReview ? `✅ Task Completed: ${task.title}` : `✅ Task Submitted for Review: ${task.title}`,
      heading: skipReview ? "Task Completed" : "Task Submitted for Review",
      intro: skipReview
        ? `${user.name} completed this task. This project does not require task approval.`
        : `${user.name} submitted this task for your review.`,
      quote: task.submissionNotes ?? null,
      quoteAuthor: task.submissionNotes ? user.name : null,
      buttonLabel: skipReview ? "View Task" : "Review Task",
    },
  });

  pushTaskUpdate(task, "submitted", { previousStatus, submittedBy: user.name });

  const detail = await loadTaskDetail(taskId, user);
  res.json(detail);
}

/**
 * Creator or admin: reviews a submitted task.
 * Approves or rejects with optional notes.
 */
export async function reviewTask(req: Request, res: Response): Promise<void> {
  const task = await getTaskOr404(req, res);
  if (!task) return;

  const user = req.user!;
  if (!(await canManageTaskAsync(user, task))) {
    res.status(403).json({ error: "Only the task creator or an admin can review tasks" });
    return;
  }

  if (task.status !== "in_review") {
    res.status(400).json({ error: "Only tasks in review can be reviewed" });
    return;
  }

  const { decision, reviewNotes } = (req.body ?? {}) as ReviewTaskBody;
  if (decision !== "approved" && decision !== "rejected") {
    res.status(400).json({ error: "decision must be approved or rejected" });
    return;
  }
  if (reviewNotes !== undefined && (typeof reviewNotes !== "string" || reviewNotes.trim().length > 2000)) {
    res.status(400).json({ error: "reviewNotes must be 2000 characters or fewer" });
    return;
  }

  const isApproved = decision === "approved";
  const reviewedAt = new Date();
  if (isApproved) {
    task.status = "completed";
    task.completedAt = reviewedAt;
  } else {
    task.status = "rejected";
  }
  await applyAutoActualDates(task, "in_review", task.status, reviewedAt);

  task.reviewNotes = reviewNotes ? (reviewNotes as string).trim() : undefined;
  task.reviewedAt = reviewedAt;
  task.reviewedBy = user._id;
  await task.save();
  const taskId = task._id as mongoose.Types.ObjectId;
  if (isApproved) await recordOutcomeReadiness(taskId);

  recordTaskHistory(taskId, user, "reviewed", { decision, reviewNotes: task.reviewNotes });
  scheduleProgressRecalc(task.project ?? null);

  logActivity({
    action: "task_reviewed",
    actor: user,
    targetType: "task",
    targetId: taskId,
    targetName: task.title,
    details: { decision, reviewNotes: task.reviewNotes },
    ip: req.ip,
  });

  // Notify the assignees
  notifyTask({
    recipients: task.assignees,
    actor: user,
    type: isApproved ? "task_approved" : "task_rejected",
    task: emailTask(task),
    title: isApproved ? "Task approved" : "Task rejected",
    message: `Your task "${task.title}" has been ${decision}.`,
    email: {
      subject: isApproved ? `✅ Task Approved: ${task.title}` : `❌ Task Rejected: ${task.title}`,
      heading: isApproved ? "Task Approved" : "Task Rejected",
      intro: `${user.name} ${decision} your task.`,
      quote: task.reviewNotes ?? null,
      quoteAuthor: task.reviewNotes ? user.name : null,
    },
  });

  pushTaskUpdate(task, "reviewed", { previousStatus: "in_review", decision, reviewedBy: user.name });

  const detail = await loadTaskDetail(taskId, user);
  res.json(detail);
}

/**
 * Creator or admin: edits a task's details (PATCH /:id and the bulk "assign"
 * action share this path). Diffs assignees — newly added ones get
 * `task_assigned` (subtask assignments are kept). Nothing is written when it
 * returns an `Invalid`.
 */
async function applyTaskUpdate(
  user: IUser,
  task: ITask,
  body: UpdateTaskBody,
  ip: string | undefined
): Promise<Invalid | { warnings: string[] }> {
  // The task's managers (creator, admin, project manager) and its assignees edit it.
  if (!isAssignee(user, task) && !(await canManageTaskAsync(user, task))) {
    return { status: 403, error: "Only the task's assignees, its creator or an admin can edit it" };
  }

  const { description, priority } = body;
  /** The description before this edit (set when it changes): only new @mentions are told. */
  let previousDescription: string | null | undefined;
  /** Fields that trigger `task_updated` for the assignees. */
  const notable: string[] = [];
  const changed: string[] = [];

  const titleParts = parseTitleParts(body.titleParts);
  if (isInvalid(titleParts)) return titleParts;
  const title = titleParts ? composeTaskTitle(titleParts) : body.title;
  let deliverableChanged = false;
  if (titleParts) {
    const before = task.titleParts;
    const coveredKey = (parts: ITaskTitleParts | null | undefined) =>
      deliverablesOf(parts)
        .map((d) => `${d.unit.trim().toLowerCase()}#${d.n}`)
        .sort()
        .join("|");
    const sameDeliverables = Boolean(before) && coveredKey(before) === coveredKey(titleParts);
    if (!before || !sameDeliverables || before.unit !== titleParts.unit || before.shortName !== titleParts.shortName || Boolean(before.counted) !== Boolean(titleParts.counted)) {
      // Other deliverables (type or number), not just another short name: the scope wall re-checks it.
      if (!sameDeliverables) deliverableChanged = true;
      // The ones already ticked off stay ticked.
      if (titleParts.items && before?.items?.length) {
        const ticked = new Map(before.items.filter((d) => d.done).map((d) => [`${d.unit.trim().toLowerCase()}#${d.n}`, d]));
        titleParts.items = titleParts.items.map((d) => {
          const was = ticked.get(`${d.unit.trim().toLowerCase()}#${d.n}`);
          return was ? { ...d, done: true, doneAt: was.doneAt ?? null, doneBy: was.doneBy ?? null } : d;
        });
      }
      task.titleParts = titleParts;
      changed.push("titleParts");
    }
  } else if (body.title !== undefined && task.titleParts) {
    return { status: 400, error: "This task's name is controlled: send titleParts { unit, quantity, shortName }" };
  }
  if (body.iteration !== undefined) {
    const iteration = parseIteration(body.iteration);
    if (isInvalid(iteration)) return iteration;
    if (!iteration && task.iteration) return { status: 400, error: "The iteration can't be cleared" };
    if (iteration && iteration !== task.iteration) {
      task.iteration = iteration;
      notable.push("iteration");
    }
  }
  // Rework review source: editable on a rework; a task that isn't a rework drops it.
  if (task.iteration === "rework") {
    if (body.reworkSource !== undefined) {
      const reworkSource = parseReworkSource(body.reworkSource);
      if (isInvalid(reworkSource)) return reworkSource;
      if (!reworkSource && task.reworkSource) return REWORK_SOURCE_REQUIRED;
      if (reworkSource && reworkSource !== task.reworkSource) {
        task.reworkSource = reworkSource;
        changed.push("reworkSource");
      }
    } else if (notable.includes("iteration") && !task.reworkSource) {
      // Turned into a rework by this edit: the source is required as on create.
      return REWORK_SOURCE_REQUIRED;
    }
  } else if (task.reworkSource) {
    task.reworkSource = null;
    changed.push("reworkSource");
  }

  if (title !== undefined) {
    if (typeof title !== "string" || !title.trim()) {
      return { status: 400, error: "title cannot be empty" };
    }
    if (title.trim().length > 200) {
      return { status: 400, error: "title must be 200 characters or fewer" };
    }
    if (task.title !== title.trim()) {
      task.title = title.trim();
      notable.push("title");
    }
  }

  if (description !== undefined) {
    if (description !== null && (typeof description !== "string" || description.trim().length > TASK_LIMITS.maxDescription)) {
      return { status: 400, error: `description must be ${TASK_LIMITS.maxDescription} characters or fewer` };
    }
    const next = typeof description === "string" ? sanitizeRichText(description.trim()) || undefined : undefined;
    if ((task.description ?? undefined) !== next) {
      previousDescription = task.description ?? null;
      task.description = next;
      notable.push("description");
    }
  }

  if (priority !== undefined) {
    if (typeof priority !== "string" || !TASK_PRIORITIES.includes(priority as TaskPriority)) {
      return { status: 400, error: PRIORITY_ERROR };
    }
    if (task.priority !== priority) {
      task.priority = priority as TaskPriority;
      notable.push("priority");
    }
  }

  const startDate = parseOptionalDate(body.startDate, "startDate");
  if (isInvalid(startDate)) {
    return startDate;
  }
  const dueDate = parseOptionalDate(body.dueDate, "dueDate");
  if (isInvalid(dueDate)) {
    return dueDate;
  }
  const nextStart = startDate === undefined ? task.startDate ?? null : startDate;
  const nextDue = dueDate === undefined ? task.dueDate ?? null : dueDate;
  if (nextStart && nextDue && nextStart.getTime() > nextDue.getTime()) {
    return { status: 400, error: "startDate must be on or before dueDate" };
  }
  if (startDate !== undefined && (task.startDate?.getTime() ?? null) !== (startDate?.getTime() ?? null)) {
    task.startDate = startDate;
    notable.push("startDate");
  }
  if (dueDate !== undefined && (task.dueDate?.getTime() ?? null) !== (dueDate?.getTime() ?? null)) {
    // Only the person who created the task, leadership, or a task manager changes its due date.
    if (String(task.assignedBy) !== String(user._id) && !isLeadershipUser(user) && !isTaskManagerUser(user)) {
      const creator = await User.findById(task.assignedBy).select("name").lean();
      return {
        status: 403,
        error: `Only ${creator?.name ?? "the task's creator"} (who created the task), leadership, or a task manager can change its due date`,
      };
    }
    task.dueDateChanges = [...(task.dueDateChanges ?? []), { from: task.dueDate ?? null, to: dueDate, by: user._id, byName: user.name, at: new Date() }];
    task.dueDate = dueDate;
    // A new due date re-arms the reminders
    task.lastReminderSentOn = null;
    notable.push("dueDate");
  }

  const estimateMinutes = parseEstimate(body.estimateMinutes);
  if (isInvalid(estimateMinutes)) return estimateMinutes;
  if (estimateMinutes !== undefined && (task.estimateMinutes ?? null) !== estimateMinutes) {
    task.estimateMinutes = estimateMinutes;
    changed.push("estimateMinutes");
  }

  let actualChanges: ActualDateChange[] = [];
  if (hasActualDates(body)) {
    const applied = await applyManualActualDates(task, body);
    if (isInvalid(applied)) return applied;
    actualChanges = applied;
  }

  if (body.labels !== undefined) {
    const resolved = await resolveLabels(body.labels);
    if (isInvalid(resolved)) {
      return resolved;
    }
    task.labels = resolved;
    changed.push("labels");
  }

  if (body.category !== undefined) {
    const resolved = await resolveCategory(body.category);
    if (isInvalid(resolved)) {
      return resolved;
    }
    task.category = resolved;
    changed.push("category");
  }

  if (body.recurrence !== undefined) {
    const parsed = parseRecurrence(body.recurrence, task.startDate, task.recurrence);
    if (isInvalid(parsed)) {
      return parsed;
    }
    task.recurrence = parsed;
    changed.push("recurrence");
  }

  // Project / milestone (moving to another project assigns a new short code)
  const previousProject = task.project ?? null;
  let projectDoc: IProject | null = null;
  let projectChanged = false;
  const extendedBody = body as UpdateTaskBody & { project?: unknown; milestone?: unknown };
  if (extendedBody.project !== undefined) {
    if (extendedBody.project === null || extendedBody.project === "") {
      if (task.project && task.iteration) {
        return { status: 400, error: "Every task must belong to a project" };
      }
      if (task.project) {
        task.project = null;
        task.milestone = null;
        task.shortCode = null;
        projectChanged = true;
      }
    } else {
      const resolved = await resolveTaskProject(user, extendedBody.project);
      if (isInvalid(resolved)) {
        return resolved;
      }
      projectDoc = resolved;
      if (!task.project || !task.project.equals(resolved._id as mongoose.Types.ObjectId)) {
        if (isProjectExpired(resolved)) {
          return { status: 400, error: "That project closed at the end of its month. Tasks can't be moved into it." };
        }
        if (!isProjectApproved(resolved)) {
          return { status: 400, error: await notApprovedMessage(resolved) };
        }
        if (projectBlocksTasks(resolved)) {
          return { status: 409, error: NO_SCOPE_MESSAGE };
        }
        task.project = resolved._id as mongoose.Types.ObjectId;
        task.milestone = null;
        projectChanged = true;
      }
    }
    if (projectChanged) changed.push("project");
  }
  if (!projectDoc && task.project) projectDoc = await Project.findById(task.project);
  let milestoneDoc: IMilestone | null = null;
  if (extendedBody.milestone !== undefined) {
    const resolved = await resolveMilestone(extendedBody.milestone, projectDoc);
    if (isInvalid(resolved)) {
      return resolved;
    }
    milestoneDoc = resolved;
    task.milestone = resolved ? (resolved._id as mongoose.Types.ObjectId) : null;
    changed.push("milestone");
  } else if (task.milestone) {
    milestoneDoc = await Milestone.findById(task.milestone);
  }

  // Assignees — diff old vs new
  let added: IUser[] = [];
  let removedIds: string[] = [];
  const rawAssignees =
    body.assignees !== undefined ? body.assignees : body.assignedTo !== undefined ? [body.assignedTo] : undefined;
  if (rawAssignees !== undefined) {
    const assignees = await resolveAssignees(user, rawAssignees, { skipDepartmentCheck: Boolean(projectDoc) });
    if (isInvalid(assignees)) {
      return assignees;
    }
    // Newly added people must be on the manpower plan for the project's brand.
    const already = new Set(task.assignees.map((id) => id.toString()));
    const offPlan = await offPlanAssignees(projectDoc, projectChanged ? assignees : assignees.filter((u) => !already.has(u._id.toString())));
    if (offPlan) return offPlan;
    if (projectDoc) {
      const ensured = await ensureProjectMembers(user, projectDoc, assignees);
      if (isInvalid(ensured)) {
        return ensured;
      }
    }
    const before = new Set(task.assignees.map((id) => id.toString()));
    const after = new Set(assignees.map((u) => u._id.toString()));
    added = assignees.filter((u) => !before.has(u._id.toString()));
    removedIds = [...before].filter((id) => !after.has(id));

    task.assignees = assignees.map((u) => u._id);
    // The department is recalculated from the first assignee
    task.department = assignees[0]!.department || null;
    // Subtask assignees stand alone now (they need not be task assignees), so
    // removing someone from the task keeps their subtask assignments.
  }

  // Moving into a project: current assignees must be members too
  if (projectChanged && projectDoc && rawAssignees === undefined) {
    const current = await User.find({ _id: { $in: task.assignees } });
    const offPlan = await offPlanAssignees(projectDoc, current);
    if (offPlan) return offPlan;
    const ensured = await ensureProjectMembers(user, projectDoc, current);
    if (isInvalid(ensured)) {
      return ensured;
    }
  }
  if (projectChanged && projectDoc) {
    task.shortCode = await nextShortCode(projectDoc._id as mongoose.Types.ObjectId);
  }

  // The scope wall holds on edits too: another deliverable number / unit, another project or a
  // rework turned into new work is checked again (a decision already made on it stands otherwise).
  let wallRaised: Pick<IProject, "name"> | null = null;
  if (deliverableChanged || projectChanged || notable.includes("iteration")) {
    const scoped = task.project ? await Project.findById(task.project).select("name scopeItems") : null;
    const over = await scopeWall(scoped, task.titleParts, task.iteration, task._id as mongoose.Types.ObjectId);
    if (over) {
      task.overScope = over;
      task.markModified("overScope");
      wallRaised = scoped;
    } else if (task.overScope) {
      // Back within the scope (or on an approved deliverable): nothing to decide any more.
      task.overScope = null;
      task.markModified("overScope");
    }
  }

  await task.save();
  if (wallRaised) notifyOverScope(task, wallRaised, user, "changed");
  if (notable.includes("description") || notable.includes("title") || changed.includes("titleParts")) {
    scheduleBriefCheck(task._id as mongoose.Types.ObjectId);
  }
  if (projectChanged || changed.includes("titleParts")) scheduleTaskTag(task._id as mongoose.Types.ObjectId);
  const taskId = task._id as mongoose.Types.ObjectId;
  const warnings = milestoneWarnings(task.dueDate, milestoneDoc);
  if (projectChanged) {
    scheduleProgressRecalc(previousProject);
    // Time logged on the task follows it to the new project
    await TimeLog.updateMany({ task: taskId }, { $set: { project: task.project ?? null } });
  }
  scheduleProgressRecalc(task.project ?? null);

  if (notable.length > 0 || changed.length > 0) {
    recordTaskHistory(taskId, user, "updated", { fields: [...notable, ...changed] });
  }
  if (actualChanges.length > 0) {
    recordTaskHistory(taskId, user, "actual_dates_updated", { changes: actualChanges });
    changed.push("actualDates");
  }
  if ((added.length > 0 || removedIds.length > 0) && !task.assignedAt) {
    // Routed on: the first time someone other than a traffic manager is on the task.
    const trafficManagers = new Set((await getDeliverySettings()).trafficManagers);
    if (task.assignees.some((a) => !trafficManagers.has(String(a)))) {
      await Task.updateOne({ _id: task._id, assignedAt: null }, { $set: { assignedAt: new Date() } });
    }
  }
  if (added.length > 0 || removedIds.length > 0) {
    const removedUsers = await User.find({ _id: { $in: removedIds } }).select("name").lean();
    recordTaskHistory(taskId, user, "assignees_changed", {
      added: added.map((u) => u.name),
      removed: removedUsers.map((u) => u.name),
    });
  }

  logActivity({
    action: "task_updated",
    actor: user,
    targetType: "task",
    targetId: taskId,
    targetName: task.title,
    details: {
      fields: [...notable, ...changed],
      assigneesAdded: added.length,
      assigneesRemoved: removedIds.length,
    },
    ip,
  });

  // Newly added assignees get task_assigned…
  if (added.length > 0) {
    notifyTask({
      recipients: added.map((u) => u._id),
      actor: user,
      type: "task_assigned",
      task: emailTask(task),
      title: "New task assigned",
      message: `${user.name} assigned you to the task: ${task.title}`,
      email: {
        subject: `📋 New Task Assigned: ${task.title}`,
        heading: "New Task Assigned",
        intro: `${user.name} added you to this task.`,
        quote: richTextToPlain(task.description) || null,
      },
    });
  }

  // …everyone else hears about notable edits
  if (notable.length > 0) {
    const addedSet = new Set(added.map((u) => u._id.toString()));
    notifyTask({
      recipients: task.assignees.filter((id) => !addedSet.has(id.toString())),
      actor: user,
      type: "task_updated",
      task: emailTask(task),
      title: "Task updated",
      message: `${user.name} updated "${task.title}" (${notable.join(", ")}).`,
      email: {
        subject: `✏️ Task Updated: ${task.title}`,
        heading: "Task Updated",
        intro: `${user.name} updated this task: ${notable.join(", ")}.`,
      },
    });
  }

  if (previousDescription !== undefined) {
    void notifyDescriptionMentions(task, user, previousDescription).catch((err) => console.error("[tasks] mention notify failed", err));
  }

  // Removed assignees also get the SSE event so their lists drop the task
  pushTaskUpdate(task, "updated", { fields: [...notable, ...changed] }, removedIds);

  return { warnings };
}

/**
 * PATCH with only `actualStartAt` / `actualEndAt`: the task's managers (incl.
 * the head of its department) and its assignees. Writes `actual_dates_updated`.
 */
async function applyActualDatesUpdate(
  user: IUser,
  task: ITask,
  body: UpdateTaskBody,
  ip: string | undefined
): Promise<Invalid | { warnings: string[] }> {
  const flags = await taskProjectFlags(task, user);
  if (!canManageSubtasks(user, task, flags) && !isAssignee(user, task)) {
    return { status: 403, error: "Only the task's managers and assignees can edit its actual dates" };
  }
  const changes = await applyManualActualDates(task, body);
  if (isInvalid(changes)) return changes;
  if (changes.length === 0) return { warnings: [] };
  await task.save();
  const taskId = task._id as mongoose.Types.ObjectId;
  recordTaskHistory(taskId, user, "actual_dates_updated", { changes });
  logActivity({
    action: "task_updated",
    actor: user,
    targetType: "task",
    targetId: taskId,
    targetName: task.title,
    details: { fields: ["actualDates"] },
    ip,
  });
  pushTaskUpdate(task, "updated", { fields: ["actualDates"] });
  return { warnings: [] };
}

const ACTUAL_DATE_KEYS = new Set(["actualStartAt", "actualEndAt"]);

/** Creator or admin: edits a task's details (see `applyTaskUpdate`); actual dates alone also assignees. */
export async function updateTask(req: Request, res: Response): Promise<void> {
  const task = await getTaskOr404(req, res);
  if (!task) return;
  const user = req.user!;
  const body = (req.body ?? {}) as UpdateTaskBody;
  const keys = Object.keys(body);
  const actualOnly = keys.length > 0 && keys.every((key) => ACTUAL_DATE_KEYS.has(key));
  if (isGuestUser(user) && !actualOnly) {
    res.status(403).json({ error: "Guests can't change the task's details" });
    return;
  }
  const result = actualOnly
    ? await applyActualDatesUpdate(user, task, body, req.ip)
    : await applyTaskUpdate(user, task, body, req.ip);
  if (isInvalid(result)) {
    res.status(result.status).json(invalidJson(result));
    return;
  }
  const detail = await loadTaskDetail(task._id as mongoose.Types.ObjectId, user);
  res.json({ ...detail, warnings: result.warnings });
}

/** Creator or admin: sends a manual reminder to the assignees (once per hour per task). */
export async function remindTask(req: Request, res: Response): Promise<void> {
  const task = await getTaskOr404(req, res);
  if (!task) return;

  const user = req.user!;
  if (!(await canManageTaskAsync(user, task))) {
    res.status(403).json({ error: "Only the task creator or an admin can send reminders" });
    return;
  }
  if (task.status === "completed") {
    res.status(400).json({ error: "Completed tasks don't need reminders" });
    return;
  }

  const now = Date.now();
  const last = task.lastManualReminderAt?.getTime() ?? 0;
  if (now - last < MANUAL_REMINDER_COOLDOWN_MS) {
    const retryAfterSeconds = Math.ceil((MANUAL_REMINDER_COOLDOWN_MS - (now - last)) / 1000);
    res.setHeader("Retry-After", String(retryAfterSeconds));
    res.status(429).json({
      error: `A reminder was already sent recently. Try again in ${Math.ceil(retryAfterSeconds / 60)} minute(s).`,
    });
    return;
  }

  // Claim the slot atomically so double-clicks don't send twice
  const claimed = await Task.findOneAndUpdate(
    { _id: task._id, lastManualReminderAt: task.lastManualReminderAt ?? null },
    { $set: { lastManualReminderAt: new Date(now) } }
  );
  if (!claimed) {
    res.status(429).json({ error: "A reminder was already sent recently." });
    return;
  }
  const taskId = task._id as mongoose.Types.ObjectId;

  notifyTask({
    recipients: task.assignees,
    actor: user,
    type: "task_reminder",
    task: emailTask(task),
    title: "Task reminder",
    message: `${user.name} sent a reminder about "${task.title}".`,
    email: {
      subject: `🔔 Reminder: ${task.title}`,
      heading: "Task Reminder",
      intro: `${user.name} sent you a reminder about this task.`,
    },
  });

  recordTaskHistory(taskId, user, "reminder_sent", { kind: "manual" });
  pushTaskUpdate(task, "reminded");

  res.json({ success: true, remindedAt: new Date(now).toISOString() });
}

/**
 * Creator or admin: deletes a task with its comments, files (GridFS), history,
 * notifications and pins (DELETE /:id and the bulk "delete" action).
 */
export interface TaskDeleteOptions {
  /** Move the task's time logs (incl. a running timer) to this task first. */
  moveTimeTo?: string | null;
  /** Keep the time on the project with no task (imports only). */
  keepTimeOnProject?: boolean;
}

export async function applyTaskDelete(
  user: IUser,
  task: ITask,
  ip: string | undefined,
  options: TaskDeleteOptions = {}
): Promise<Invalid | null> {
  if (!(await canManageTaskAsync(user, task))) {
    return { status: 403, error: "Only the task creator or an admin can delete tasks" };
  }

  const taskId = task._id as mongoose.Types.ObjectId;
  // Logged time must not silently drop off the task: it moves to another task
  // (e.g. the duplicate being kept), or the delete is refused.
  const timeEntries = await TimeLog.countDocuments({ task: taskId });
  let timeTarget: ITask | null = null;
  if (timeEntries > 0 && !options.keepTimeOnProject) {
    const targetId = options.moveTimeTo;
    if (!targetId) {
      return {
        status: 409,
        error: `This task has ${timeEntries} time ${timeEntries === 1 ? "entry" : "entries"}. Choose a task to move the time to before deleting it.`,
      };
    }
    if (!mongoose.isValidObjectId(targetId) || taskId.equals(targetId)) {
      return { status: 400, error: "Choose another task to move the time to" };
    }
    timeTarget = await Task.findById(targetId);
    if (!timeTarget) return { status: 404, error: "The task to move the time to wasn't found" };
    // Only onto a task you can open, in the same project (a task without a
    // project → another task without one; admins may still pick any task there).
    if (!(await canViewTaskAsync(user, timeTarget))) {
      return { status: 403, error: "You don't have access to the task you chose to move the time to" };
    }
    if (task.project && !(timeTarget.project && timeTarget.project.equals(task.project))) {
      return { status: 400, error: "Move the time to a task in the same project" };
    }
    if (!task.project && timeTarget.project && user.role !== "admin") {
      return { status: 400, error: "Move the time to another task without a project" };
    }
    if (timeTarget.project && (await archivedProjectIds()).some((id) => id.equals(timeTarget!.project!))) {
      return { status: 400, error: "That task's project is archived" };
    }
  }
  if (timeTarget) {
    const targetId = timeTarget._id as mongoose.Types.ObjectId;
    await TimeLog.updateMany({ task: taskId }, { $set: { task: targetId, project: timeTarget.project ?? null } });
    recordTaskHistory(targetId, user, "updated", {
      fields: [`time logs (${timeEntries} moved from deleted task "${task.title.slice(0, 80)}")`],
    });
    void syncActualDatesFromLogs(targetId);
  }

  const files = await TaskFile.find({ task: taskId }).select("gridFsId");

  await Task.findByIdAndDelete(taskId);
  await Promise.all([
    // Historical time stays (on the project); draft timesheets drop the task row
    TimeLog.updateMany({ task: taskId }, { $set: { task: null } }),
    WeeklyTimesheet.updateMany(
      { "entries.task": taskId, status: { $in: ["draft", "rejected"] } },
      { $pull: { entries: { task: taskId } } }
    ),
    TaskComment.deleteMany({ task: taskId }),
    TaskNote.deleteMany({ task: taskId }),
    TaskFile.deleteMany({ task: taskId }),
    TaskHistory.deleteMany({ task: taskId }),
    User.updateMany({ pinnedTasks: taskId }, { $pull: { pinnedTasks: taskId } }),
    Notification.deleteMany({
      $or: [{ task: taskId }, { link: `/tasks?task=${taskId.toString()}` }],
    }),
    ...files.map((f) => deleteFromGridFs(f.gridFsId)),
  ]);

  logActivity({
    action: "task_deleted",
    actor: user,
    targetType: "task",
    targetId: taskId,
    targetName: task.title,
    details: {
      files: files.length,
      ...(timeTarget ? { timeEntriesMovedTo: timeTarget.title, timeEntries } : timeEntries ? { timeEntriesKeptOnProject: timeEntries } : {}),
    },
    ip,
  });

  if (timeTarget) pushTaskUpdate(timeTarget, "updated");
  pushTaskUpdate(task, "deleted");
  scheduleProgressRecalc(task.project ?? null);
  return null;
}

/** Creator or admin: deletes a task (see `applyTaskDelete`). */
export async function deleteTask(req: Request, res: Response): Promise<void> {
  const task = await getTaskOr404(req, res);
  if (!task) return;
  const moveTimeTo = typeof req.query.moveTimeTo === "string" ? req.query.moveTimeTo : null;
  const result = await applyTaskDelete(req.user!, task, req.ip, { moveTimeTo });
  if (result) {
    res.status(result.status).json({ error: result.error });
    return;
  }
  res.json({ success: true });
}

/** GET /api/tasks/:id/logged-time — who logged how much (shown before deleting). */
export async function loggedTimeSummary(req: Request, res: Response): Promise<void> {
  const task = await getReadableTaskOr404(req, res);
  if (!task) return;
  const rows = await TimeLog.aggregate<{ _id: mongoose.Types.ObjectId; minutes: number; entries: number; running: number }>([
    { $match: { task: task._id } },
    {
      $group: {
        _id: "$user",
        minutes: { $sum: { $ifNull: ["$durationMinutes", 0] } },
        entries: { $sum: 1 },
        running: { $sum: { $cond: [{ $eq: [{ $ifNull: ["$endTime", null] }, null] }, 1, 0] } },
      },
    },
  ]);
  const names = new Map(
    (await User.find({ _id: { $in: rows.map((r) => r._id) } }).select("name").lean()).map((u) => [u._id.toString(), u.name])
  );
  res.json({
    entries: rows.reduce((n, r) => n + r.entries, 0),
    minutes: rows.reduce((n, r) => n + r.minutes, 0),
    running: rows.reduce((n, r) => n + r.running, 0),
    people: rows
      .map((r) => ({ name: names.get(r._id.toString()) ?? "Unknown", minutes: r.minutes, entries: r.entries, running: r.running > 0 }))
      .sort((a, b) => b.minutes - a.minutes),
  });
}

/** Any signed-in user: history timeline, newest first (read-only viewers: no note rows). */
export async function listHistory(req: Request, res: Response): Promise<void> {
  const task = await getReadableTaskOr404(req, res);
  if (!task) return;

  const { limit, offset } = parsePagination(req);
  const filter: Record<string, unknown> = { task: task._id };
  // Team-note rows carry note titles, and notes stay with the task's own viewers.
  const readOnly = !(await canViewTaskAsync(req.user!, task));
  if (readOnly) {
    filter.action = { $nin: ["note_added", "note_updated", "note_removed"] };
  }

  let query = TaskHistory.find(filter).populate("actor", "name email").sort({ createdAt: -1 });
  if (limit !== null) {
    query = query.skip(offset).limit(limit);
  }

  const [history, total] = await Promise.all([query, TaskHistory.countDocuments(filter)]);
  const guest = isGuestUser(req.user);
  const json: Record<string, unknown>[] = history.map((h) => ({ ...h.toJSON() }));
  const rows = guest ? withoutPeopleEmails(json) : json;
  // The source meeting may be private (as in loadTaskDetail): read-only viewers
  // and guests get "created the task from a meeting" without its id / title.
  if (readOnly || guest) {
    for (const row of rows) {
      if (row.action !== "created_from_meeting" || !row.details || typeof row.details !== "object") continue;
      const details = { ...(row.details as Record<string, unknown>) };
      delete details.meeting;
      delete details.meetingTitle;
      delete details.segmentIdx;
      row.details = details;
    }
  }
  res.json({ history: rows, total, limit, offset });
}

/**
 * Any signed-in user: every user (task assignee pickers, the Tasks "Employee"
 * filter). Supports ?search= and pagination.
 */
export async function assignableUsers(req: Request, res: Response): Promise<void> {
  const user = req.user!;
  const { limit, offset } = parsePagination(req);
  const search = searchRegex(req.query.search);

  // Everyone can pick from the whole company (project tasks add the assignee to the project).
  // Outside guests are not part of it (they are invited per task).
  void user;
  const filter: Record<string, unknown> = { ...STAFF_FILTER };
  if (search) {
    filter.$or = [{ name: search }, { email: search }];
  }

  let query = User.find(filter).select("name email role department designation").populate("department", "name").sort({ name: 1 });
  if (limit !== null) {
    query = query.skip(offset).limit(limit);
  }

  const [users, total] = await Promise.all([query, User.countDocuments(filter)]);
  res.json({ users: users.map((u) => u.toJSON()), total, limit, offset });
}

/** Anyone who can view the task: users who can be @mentioned (everyone who can view it). */
export async function mentionableUsers(req: Request, res: Response): Promise<void> {
  const task = await getViewableTaskOr404(req, res);
  if (!task) return;

  const onTask = {
    _id: {
      $in: [
        ...task.assignees,
        task.assignedBy,
        // Subtask assignees can view the task too.
        ...task.subtasks.flatMap((sub) => (sub.assignee ? [sub.assignee] : [])),
      ],
    },
  };
  // Guests: the people on the task, names only.
  if (isGuestUser(req.user)) {
    const people = await User.find(onTask).select("name").sort({ name: 1 }).lean();
    res.json({
      users: people.map((u) => ({ _id: u._id, name: u.name })),
      total: people.length,
      limit: null,
      offset: 0,
    });
    return;
  }

  const or: Record<string, unknown>[] = [onTask, { role: "admin" }];
  const departments = await taskDepartmentIds(task);
  if (departments.length > 0) or.push({ role: "head", department: { $in: departments } });

  const users = await User.find({ $or: or }).select("name email role").sort({ name: 1 });
  res.json({ users: users.map((u) => u.toJSON()), total: users.length, limit: null, offset: 0 });
}

// ---------------------------------------------------------------------------
// Tables: approvals, calendar, export, bulk, duplicate, pins
// ---------------------------------------------------------------------------

/** GET /api/tasks/approvals/count — `{ count, isReviewer }` for the "Waiting approval" badge. */
export async function approvalsCount(req: Request, res: Response): Promise<void> {
  const user = req.user!;
  const and: Record<string, unknown>[] = [await approvalsFilter(user)];
  const archived = await archivedProjectIds();
  if (archived.length > 0) and.push({ project: { $nin: archived } });
  const [count, reviewer] = await Promise.all([Task.countDocuments({ $and: and }), isReviewer(user)]);
  res.json({ count, isReviewer: reviewer });
}

const CALENDAR_LIMIT = 500;
const CALENDAR_MAX_DAYS = 100;

/**
 * GET /api/tasks/calendar?from=YYYY-MM-DD&to=YYYY-MM-DD (+ every list filter).
 * Tasks with a due date whose start→due span overlaps the range (just the due
 * date when there's no start date). Lean rows, capped at 500.
 */
export async function calendarTasks(req: Request, res: Response): Promise<void> {
  const from = queryDate(req.query.from, "from");
  const to = queryDate(req.query.to, "to");
  if (isInvalid(from) || isInvalid(to) || !from || !to) {
    res.status(400).json({ error: "from and to are required (YYYY-MM-DD)" });
    return;
  }
  if (from.getTime() > to.getTime()) {
    res.status(400).json({ error: "from must be on or before to" });
    return;
  }
  if (to.getTime() - from.getTime() > CALENDAR_MAX_DAYS * 86_400_000) {
    res.status(400).json({ error: `The calendar range can be at most ${CALENDAR_MAX_DAYS} days` });
    return;
  }

  const and = await buildListFilter(req, undefined, { calendar: true });
  if (isInvalid(and)) {
    res.status(and.status).json({ error: and.error });
    return;
  }
  const statusError = applyStatusFilter(req, and);
  if (statusError) {
    res.status(statusError.status).json({ error: statusError.error });
    return;
  }
  and.push(
    { dueDate: { $ne: null, $gte: from } },
    { $or: [{ dueDate: { $lte: to } }, { startDate: { $ne: null, $lte: to } }] }
  );
  const filter = { $and: and };

  const [rows, total] = await Promise.all([
    Task.find(filter)
      .select("title shortCode number status priority startDate dueDate completedAt project assignees")
      .populate([
        { path: "project", select: "name code" },
        { path: "assignees", select: "name" },
      ])
      .sort({ dueDate: 1, _id: 1 })
      .limit(CALENDAR_LIMIT)
      .lean(),
    Task.countDocuments(filter),
  ]);
  res.json({
    tasks: rows.map((t) => ({
      _id: t._id,
      title: t.title,
      shortCode: t.shortCode ?? null,
      number: t.number ?? null,
      status: t.status,
      priority: t.priority,
      startDate: t.startDate ?? null,
      dueDate: t.dueDate ?? null,
      completedAt: t.completedAt ?? null,
      project: t.project ?? null,
      assignees: t.assignees,
    })),
    total,
    limit: CALENDAR_LIMIT,
    truncated: total > rows.length,
  });
}

/** "PEAR-12" or "#12" (or "" for un-migrated tasks). */
function taskCode(task: Pick<ITask, "shortCode" | "number">): string {
  return task.shortCode || (task.number ? `#${task.number}` : "");
}

type ExportRow = Omit<ITask, "project" | "assignees" | "labels" | "category" | "milestone" | "assignedBy"> & {
  project?: { name?: string; brand?: { name?: string; organisation?: string } | null } | null;
  assignees: Array<{ name?: string }>;
  labels: Array<{ name?: string }>;
  category?: { name?: string } | null;
  milestone?: { title?: string } | null;
  assignedBy?: { name?: string } | null;
};

/**
 * GET /api/tasks/export — CSV of the current list filters + sort, or of
 * `?ids=a,b,c` (still limited to tasks the caller can open, plus — with
 * `?assignee=` — that person's listed tasks). UTF-8 BOM, capped at 5000 rows
 * (`X-Export-Truncated: true` when capped).
 */
export async function exportTasks(req: Request, res: Response): Promise<void> {
  const user = req.user!;
  const sort = parseTaskSort(req);
  if (isInvalid(sort)) {
    res.status(sort.status).json({ error: sort.error });
    return;
  }

  let and: Record<string, unknown>[];
  const ids = parseIdList(req.query.ids);
  if (ids) {
    if (ids.length === 0 || ids.some((id) => isInvalidObjectId(id))) {
      res.status(400).json({ error: "ids must be a comma-separated list of task IDs" });
      return;
    }
    if (ids.length > EXPORT_ROW_LIMIT) {
      res.status(400).json({ error: `At most ${EXPORT_ROW_LIMIT} ids can be exported` });
      return;
    }
    const byIds = { _id: { $in: ids.map((id) => new mongoose.Types.ObjectId(id)) } };
    const assignee = listAssigneeId(req);
    if (assignee) {
      // "Export selected" from the Employee filter: also that person's tasks
      // company-wide, as listed (archived projects' tasks stay out).
      and = [
        byIds,
        {
          $or: [
            await extendedVisibilityFilter(user),
            { assignees: new mongoose.Types.ObjectId(assignee), project: { $nin: await archivedProjectIds() } },
          ],
        },
      ];
    } else and = [await extendedVisibilityFilter(user), byIds];
  } else {
    const built = await buildListFilter(req);
    if (isInvalid(built)) {
      res.status(built.status).json({ error: built.error });
      return;
    }
    const statusError = applyStatusFilter(req, built);
    if (statusError) {
      res.status(statusError.status).json({ error: statusError.error });
      return;
    }
    and = built;
  }

  const filter = { $and: and };
  const [pageIds, total] = await Promise.all([
    sortedTaskIds(filter, sort, EXPORT_ROW_LIMIT, 0),
    Task.countDocuments(filter),
  ]);
  const docs = await Task.find({ _id: { $in: pageIds } })
    .populate([
      { path: "project", select: "name code brand", populate: { path: "brand", select: "name organisation" } },
      { path: "assignees", select: "name" },
      { path: "labels", select: "name" },
      { path: "category", select: "name" },
      { path: "milestone", select: "title" },
      { path: "assignedBy", select: "name" },
    ])
    .lean<ExportRow[]>();
  const byId = new Map(docs.map((d) => [String(d._id), d]));
  const logged = await loggedMinutesByTask(pageIds);

  const headers = [
    "Code",
    "Task",
    "Organisation",
    "Brand",
    "Project",
    "Milestone",
    "Status",
    "Priority",
    "Review",
    "Assigned to",
    "Labels",
    "Category",
    "Start date",
    "Due date",
    "Completed on",
    "Actual start",
    "Actual end",
    "Start variance (days)",
    "Finish variance (days)",
    "Estimated hours",
    "Hours logged",
    "Created by",
    "Created on",
  ];
  const rows = pageIds.flatMap((id) => {
    const t = byId.get(id.toString());
    if (!t) return [];
    return [
      [
        taskCode(t),
        t.title,
        t.project?.brand?.organisation ?? "",
        t.project?.brand?.name ?? "",
        t.project?.name ?? "",
        t.milestone?.title ?? "",
        STATUS_LABELS[t.status],
        t.priority,
        t.reworkSource === "internal" ? "Internal" : t.reworkSource === "external" ? "External" : "",
        t.assignees.map((a) => a.name ?? "").filter(Boolean).join("; "),
        t.labels.map((l) => l.name ?? "").filter(Boolean).join("; "),
        t.category?.name ?? "",
        csvDate(t.startDate),
        csvDate(t.dueDate),
        t.completedAt ? appDateKey(t.completedAt) : "",
        csvDateTime(t.actualStartAt),
        csvDateTime(t.actualEndAt),
        varianceDays(t.actualStartAt, t.startDate) ?? "",
        varianceDays(t.actualEndAt, t.dueDate) ?? "",
        csvHours(t.estimateMinutes ?? null),
        csvHours(logged.get(id.toString()) ?? 0),
        t.assignedBy?.name ?? "",
        appDateKey(t.createdAt),
      ],
    ];
  });

  await sendSheet(res, "tasks", headers, rows, { rows: rows.length, total });
}

const BULK_LIMIT = 200;
const BULK_ACTIONS = ["status", "assign", "delete"] as const;
type BulkAction = (typeof BULK_ACTIONS)[number];

/**
 * POST /api/tasks/bulk — `{ ids (≤200), action: "status" | "assign" | "delete",
 * status?, assignees? }`. Every task goes through the exact single-item code
 * path (permission, transition rules, history, notifications, SSE); failures are
 * skipped with the reason the single endpoint would have returned.
 */
export async function bulkTasks(req: Request, res: Response): Promise<void> {
  const user = req.user!;
  const body = (req.body ?? {}) as { ids?: unknown; action?: unknown; status?: unknown; assignees?: unknown };

  if (!Array.isArray(body.ids) || body.ids.length === 0 || body.ids.some((id) => typeof id !== "string" || isInvalidObjectId(id))) {
    res.status(400).json({ error: "ids must be a non-empty array of task IDs" });
    return;
  }
  const ids = [...new Set(body.ids as string[])];
  if (ids.length > BULK_LIMIT) {
    res.status(400).json({ error: `At most ${BULK_LIMIT} tasks can be updated at once` });
    return;
  }
  if (typeof body.action !== "string" || !BULK_ACTIONS.includes(body.action as BulkAction)) {
    res.status(400).json({ error: `action must be one of: ${BULK_ACTIONS.join(", ")}` });
    return;
  }
  const action = body.action as BulkAction;
  if (action === "status" && (typeof body.status !== "string" || !TASK_STATUSES.includes(body.status as TaskStatus))) {
    res.status(400).json({ error: STATUS_ERROR });
    return;
  }
  if (action === "assign") {
    if (user.role === "employee") {
      res.status(403).json({ error: "Only heads and admins can reassign tasks in bulk" });
      return;
    }
    if (!Array.isArray(body.assignees) || body.assignees.length === 0) {
      res.status(400).json({ error: "assignees must be a non-empty array of user IDs" });
      return;
    }
  }

  const tasks = await Task.find({ _id: { $in: ids } });
  const byId = new Map(tasks.map((t) => [t._id.toString(), t]));
  const archivedIds = new Set(
    (
      await Project.find({ _id: { $in: tasks.flatMap((t) => (t.project ? [t.project] : [])) }, archivedAt: { $ne: null } })
        .select("_id")
        .lean()
    ).map((p) => p._id.toString())
  );

  const updatedIds: string[] = [];
  const skipped: Array<{ id: string; reason: string }> = [];
  // Sequential on purpose: same ordering/side effects as N single requests.
  for (const id of ids) {
    const task = byId.get(id);
    if (!task) {
      skipped.push({ id, reason: "Task not found" });
      continue;
    }
    if (task.project && archivedIds.has(task.project.toString())) {
      skipped.push({ id, reason: "This task belongs to an archived project and is read-only" });
      continue;
    }
    try {
      let result: Invalid | null = null;
      if (action === "status") {
        if (task.status === body.status) {
          skipped.push({ id, reason: `Already ${STATUS_LABELS[task.status]}` });
          continue;
        }
        const applied = await applyStatusChange(user, task, body.status as TaskStatus, undefined, req.ip);
        if (isInvalid(applied)) result = applied;
      } else if (action === "assign") {
        const applied = await applyTaskUpdate(user, task, { assignees: body.assignees }, req.ip);
        if (isInvalid(applied)) result = applied;
      } else {
        result = await applyTaskDelete(user, task, req.ip);
      }
      if (result) skipped.push({ id, reason: result.error });
      else updatedIds.push(id);
    } catch (err) {
      console.error("[tasks] bulk item failed", id, err);
      skipped.push({ id, reason: "Unexpected error" });
    }
  }

  // Each item already wrote its own activity/history rows via the shared path.
  res.json({ updated: updatedIds.length, updatedIds, skipped });
}

/**
 * POST /api/tasks/:id/duplicate — copies title (+ " (copy)"), description,
 * assignees, labels, category, priority, project, milestone, dates, estimate and
 * subtasks (not done). Not copied: comments, files, notes, history, recurrence.
 * Goes through `createTaskCore` (new number/short code, `task_assigned`).
 */
export async function duplicateTask(req: Request, res: Response): Promise<void> {
  const source = await getViewableTaskOr404(req, res);
  if (!source) return;
  const actor = req.user!;

  // Drop references that no longer exist so the copy doesn't fail on them.
  const [users, labels, category, milestone] = await Promise.all([
    User.find({ _id: { $in: source.assignees } }).select("_id").lean(),
    TaskLabel.find({ _id: { $in: source.labels } }).select("_id").lean(),
    source.category ? TaskCategory.exists({ _id: source.category }) : null,
    source.milestone && source.project ? Milestone.exists({ _id: source.milestone, project: source.project }) : null,
  ]);
  const assigneeIds = new Set(users.map((u) => u._id.toString()));
  const dateKey = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10) : null);
  const suffix = " (copy)";
  const title = `${source.title.slice(0, 200 - suffix.length)}${suffix}`;

  const body: CreateTaskBody = {
    project: source.project ? source.project.toString() : undefined,
    milestone: milestone ? source.milestone!.toString() : undefined,
    title,
    description: source.description ?? undefined,
    assignees: users.map((u) => u._id.toString()),
    labels: labels.map((l) => l._id.toString()),
    category: category ? source.category!.toString() : undefined,
    priority: source.priority,
    startDate: dateKey(source.startDate),
    dueDate: dateKey(source.dueDate),
    estimateMinutes: source.estimateMinutes ?? null,
    subtasks: source.subtasks.map((s) => ({
      title: s.title,
      description: s.description ?? "",
      assignee: s.assignee && assigneeIds.has(s.assignee.toString()) ? s.assignee.toString() : null,
      dueDate: dateKey(s.dueDate),
    })),
  };

  const result = await createTaskCore(actor, body, req.ip, { duplicatedFrom: source._id.toString() });
  if (isInvalid(result)) {
    res.status(result.status).json({ error: result.error });
    return;
  }
  const detail = await loadTaskDetail(result.taskId, actor);
  res.status(201).json({ ...detail, warnings: result.warnings });
}

/** Loads `:id` for pinning: view access only (pins work on archived projects' tasks too). */
async function getPinnableTask(req: Request, res: Response): Promise<ITask | undefined> {
  const id = req.params.id;
  if (typeof id !== "string" || isInvalidObjectId(id)) {
    res.status(404).json({ error: "Task not found" });
    return undefined;
  }
  const task = await Task.findById(id);
  if (!task) {
    res.status(404).json({ error: "Task not found" });
    return undefined;
  }
  if (!(await canViewTaskAsync(req.user!, task))) {
    res.status(403).json({ error: "You don't have access to this task" });
    return undefined;
  }
  return task;
}

const MAX_PINNED_TASKS = 500;

/** PUT /api/tasks/:id/pin. */
export async function pinTask(req: Request, res: Response): Promise<void> {
  const task = await getPinnableTask(req, res);
  if (!task) return;
  const user = req.user!;
  const already = (user.pinnedTasks ?? []).some((id) => id.equals(task._id as mongoose.Types.ObjectId));
  if (!already && (user.pinnedTasks ?? []).length >= MAX_PINNED_TASKS) {
    res.status(400).json({ error: `You can pin at most ${MAX_PINNED_TASKS} tasks` });
    return;
  }
  await User.updateOne({ _id: user._id }, { $addToSet: { pinnedTasks: task._id } });
  res.json({ pinned: true });
}

/** DELETE /api/tasks/:id/pin (works even if the task is gone or no longer visible). */
export async function unpinTask(req: Request, res: Response): Promise<void> {
  const id = req.params.id;
  if (typeof id !== "string" || isInvalidObjectId(id)) {
    res.status(404).json({ error: "Task not found" });
    return;
  }
  await User.updateOne({ _id: req.user!._id }, { $pull: { pinnedTasks: new mongoose.Types.ObjectId(id) } });
  res.json({ pinned: false });
}

// ---------------------------------------------------------------------------
// Over-scope tasks: leadership approves or rejects the extra.
// ---------------------------------------------------------------------------

/** GET /api/tasks/over-scope — leadership: tasks waiting for a scope decision. */
export async function overScopeTasks(req: Request, res: Response): Promise<void> {
  if (!isLeadershipUser(req.user!) || !SCOPE_NEEDS_APPROVAL) {
    res.json({ tasks: [] });
    return;
  }
  const tasks = await Task.find({ "overScope.status": "pending" })
    .sort({ createdAt: 1 })
    .limit(200)
    .populate("project", "name code")
    .populate("assignedBy", "name")
    .populate("assignees", "name")
    .select("title shortCode titleParts project assignedBy assignees overScope createdAt")
    .lean();
  res.json({ tasks });
}

/** POST /api/tasks/:id/scope-approval — leadership; `{ decision: "approve" | "reject", reason? }`. */
export async function decideOverScope(req: Request, res: Response): Promise<void> {
  const user = req.user!;
  if (!isLeadershipUser(user)) {
    res.status(403).json({ error: "Only leadership can approve work beyond the scope" });
    return;
  }
  const task = await getTaskOr404(req, res);
  if (!task) return;
  const body = (req.body ?? {}) as { decision?: unknown; reason?: unknown };
  if (body.decision !== "approve" && body.decision !== "reject") {
    res.status(400).json({ error: 'decision must be "approve" or "reject"' });
    return;
  }
  if (task.overScope?.status !== "pending") {
    res.status(409).json({ error: "This task isn't waiting for a scope decision" });
    return;
  }
  const approve = body.decision === "approve";
  const reason = typeof body.reason === "string" ? body.reason.trim().slice(0, 500) : "";
  task.overScope = {
    ...task.overScope,
    status: approve ? "approved" : "rejected",
    decidedBy: user._id as mongoose.Types.ObjectId,
    decidedAt: new Date(),
    reason,
  };
  task.markModified("overScope");
  await task.save();
  recordTaskHistory(task._id as mongoose.Types.ObjectId, user, "updated", {
    fields: [approve ? `extra ${task.overScope.unit} approved beyond the scope` : `extra ${task.overScope.unit} not approved${reason ? `: ${reason}` : ""}`],
  });
  notifyUsers({
    recipients: [task.assignedBy, ...task.assignees].filter(Boolean) as mongoose.Types.ObjectId[],
    actor: user,
    type: "task_over_scope",
    title: approve ? "Extra work approved" : "Extra work not approved",
    message: `${user.name} ${approve ? "approved" : "didn't approve"} "${task.title}" beyond the scope${reason ? `: ${reason}` : "."}`,
    link: taskLink(task._id as mongoose.Types.ObjectId),
    email: {
      subject: approve ? `Extra work approved: ${task.title}` : `Extra work not approved: ${task.title}`,
      heading: approve ? "Extra Work Approved" : "Extra Work Not Approved",
      intro: `${user.name} ${approve ? "approved" : "didn't approve"} this task beyond the project's scope.`,
      cardTitle: task.title,
      rows: reason ? [["Reason", reason]] : [],
      buttonLabel: "Open task",
    },
  });
  pushTaskUpdate(task, "updated");
  res.json({ overScope: task.overScope });
}
