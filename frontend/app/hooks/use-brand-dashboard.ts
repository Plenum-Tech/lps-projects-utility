import type { PriceBuilderRead } from "@/types";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { brandKeys } from "@/hooks/use-brands";
import { deliveryKeys } from "@/hooks/use-delivery";
import { manpowerKeys } from "@/hooks/use-manpower";
import { projectKeys } from "@/hooks/use-projects";
import { useToast } from "@/hooks/use-toast";
import { api, getErrorMessage } from "@/lib/api";
import { downloadFromApi } from "@/lib/download";
import type { Brand, BrandDetailResponse, BrandMovePreview, BrandMoveResult, BrandOverviewResponse, PitchesResponse, PitchRow, PitchStepKey, StatedTotal } from "@/types";

// Brands section (/brands): overview + allocation, the brand page, split, leads, documents.

export const brandDashboardKeys = {
  overview: (month: string) => ["brands", "overview", month] as const,
  detail: (id: string, month: string) => ["brands", "detail", id, month] as const,
  pitches: (quarter: string) => ["brands", "pitches", quarter] as const,
};

const MONTH = /^\d{4}-\d{2}$/;

/** Every brand with its checks, plan lines, team and current projects (one call). */
export function useBrandOverview(month: string) {
  return useQuery({
    queryKey: brandDashboardKeys.overview(month),
    queryFn: async () => (await api.get<BrandOverviewResponse>("/brands/overview", { params: { month } })).data,
    enabled: MONTH.test(month),
    placeholderData: keepPreviousData,
    staleTime: 30_000,
  });
}

/** Brands → Pitches: the quarter's pitch projects with their automatic status. */
export function usePitches(quarter: string) {
  return useQuery({
    queryKey: brandDashboardKeys.pitches(quarter),
    queryFn: async () => (await api.get<PitchesResponse>("/brands/pitches", { params: { quarter } })).data,
    enabled: /^\d{4}-Q[1-4]$/.test(quarter),
    placeholderData: keepPreviousData,
    staleTime: 30_000,
  });
}

/** The Pitch plan (.xlsx) for a quarter. */
export function usePitchesExport() {
  const toast = useToast();
  return useMutation({
    mutationFn: async (quarter: string) =>
      downloadFromApi("/brands/pitches/export", { quarter }, `Pitch_plan_${quarter.slice(5)}_${quarter.slice(0, 4)}.xlsx`),
    onSuccess: () => toast.success("Excel downloaded"),
    onError: (error: unknown) => toast.error(getErrorMessage(error)),
  });
}

/** A Pitch plan edit failed: the message, and the task to open when a task rule refused it. */
export class PitchEditError extends Error {
  constructor(
    message: string,
    readonly taskId: string | null = null,
  ) {
    super(message);
  }
}

export type PitchEdit =
  | { kind: "step"; row: PitchRow; step: PitchStepKey; date: string | null; held: boolean }
  | { kind: "revenue"; row: PitchRow; revenue: number | null; tbc: boolean }
  | { kind: "leads"; row: PitchRow; leads: string[] }
  | { kind: "deadline"; row: PitchRow; deadline: string | null };

type PitchPatchResult = { row: PitchRow | null; message?: string };

/**
 * In-place edits of the Pitch plan. Task changes go through the task API (its rules
 * apply: e.g. closing a task asks for time, a link and an outcome note); the
 * project side (pitch dates, revenue, manager, end date) through PATCH /brands/pitches/:id.
 */
export function usePitchEdit(quarter: string) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const patch = async (row: PitchRow, body: object) => (await api.patch<PitchPatchResult>(`/brands/pitches/${row.id}`, body)).data;
  const task = async (taskId: string, path: string, body: object) => {
    try {
      await api.patch(`/tasks/${taskId}${path}`, body);
    } catch (error) {
      throw new PitchEditError(getErrorMessage(error), taskId);
    }
  };
  return useMutation({
    mutationFn: async (edit: PitchEdit): Promise<string[]> => {
      const messages: string[] = [];
      const { row } = edit;
      if (edit.kind === "step") {
        let step = row.steps.find((s) => s.key === edit.step);
        if (edit.date !== (step?.due ?? null)) {
          if (step?.taskId) await task(step.taskId, "", { dueDate: edit.date });
          const result = await patch(row, { step: edit.step, date: edit.date });
          if (result.message) messages.push(result.message);
          step = result.row?.steps.find((s) => s.key === edit.step) ?? step;
        }
        if (step?.taskId && edit.held !== step.done) {
          await task(step.taskId, "/status", { status: edit.held ? "completed" : "in_progress" });
        } else if (edit.held && !step?.taskId) {
          throw new PitchEditError("Add the date first: it creates the task to mark as held.");
        }
      } else if (edit.kind === "revenue") {
        await patch(row, { revenue: edit.revenue, revenueTbc: edit.tbc });
      } else if (edit.kind === "leads") {
        const result = await patch(row, { leads: edit.leads });
        if (result.message) messages.push(result.message);
        for (const s of row.steps) {
          const same = s.assignees.length === edit.leads.length && edit.leads.every((id) => s.assignees.includes(id));
          if (s.taskId && !same) await task(s.taskId, "", { assignees: edit.leads });
        }
      } else {
        const result = await patch(row, { deadline: edit.deadline });
        if (result.message) messages.push(result.message);
      }
      return messages;
    },
    onSuccess: (messages) => {
      if (messages.length) messages.forEach((m) => toast.success(m));
      else toast.success("Pitch updated");
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: brandDashboardKeys.pitches(quarter) });
      void queryClient.invalidateQueries({ queryKey: projectKeys.all });
    },
  });
}

export type PitchOutcomeInput =
  | { outcome: "held"; notes: string; link?: string; file?: File | null; minutes?: number }
  | { outcome: "not_held"; notes: string }
  | { outcome: "rescheduled"; date: string; notes?: string }
  | { outcome: "reopen" };

/**
 * A pitch step's outcome (POST /brands/pitches/:id/steps/:step/outcome). A file (minutes, deck)
 * is uploaded to the step task first, then recorded as its final file.
 */
export function usePitchOutcome(quarter: string) {
  const queryClient = useQueryClient();
  const toast = useToast();
  return useMutation({
    mutationFn: async ({ row, step, input }: { row: PitchRow; step: PitchStepKey; input: PitchOutcomeInput }) => {
      const { file, ...body } = input as PitchOutcomeInput & { file?: File | null };
      let fileId: string | undefined;
      if (file) {
        const taskId = row.steps.find((s) => s.key === step)?.taskId;
        if (!taskId) throw new Error("Add the date first: it creates the step's task.");
        const form = new FormData();
        form.append("files", file);
        const { data } = await api.post<{ files: Array<{ _id: string }> }>(`/tasks/${taskId}/files`, form, {
          headers: { "Content-Type": "multipart/form-data" },
          timeout: 300_000,
        });
        fileId = data.files[0]?._id;
      }
      return (await api.post<PitchPatchResult>(`/brands/pitches/${row.id}/steps/${step}/outcome`, { ...body, ...(fileId ? { fileId } : {}) })).data;
    },
    onSuccess: (data) => toast.success(data.message ?? "Pitch updated"),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: brandDashboardKeys.pitches(quarter) });
      void queryClient.invalidateQueries({ queryKey: projectKeys.all });
      void queryClient.invalidateQueries({ queryKey: ["tasks"] });
      void queryClient.invalidateQueries({ queryKey: ["timelogs"] });
    },
  });
}

/** The brand page: brand, team, utilisation, projects and documents for a month. */
export function useBrandDetail(id: string, month: string) {
  return useQuery({
    queryKey: brandDashboardKeys.detail(id, month),
    queryFn: async () => (await api.get<BrandDetailResponse>(`/brands/${id}/detail`, { params: { month } })).data,
    enabled: Boolean(id) && MONTH.test(month),
    placeholderData: keepPreviousData,
    retry: (count, error) => (error as { response?: { status?: number } })?.response?.status !== 404 && count < 2,
  });
}

function useInvalidateAll() {
  const queryClient = useQueryClient();
  return () => {
    void queryClient.invalidateQueries({ queryKey: brandKeys.all });
    void queryClient.invalidateQueries({ queryKey: projectKeys.all });
    void queryClient.invalidateQueries({ queryKey: manpowerKeys.all });
    void queryClient.invalidateQueries({ queryKey: deliveryKeys.all });
  };
}

/** Leads / organisation (creators and leadership; applied at once) or scope (leadership; others → approval). */
export function usePatchBrand() {
  const invalidate = useInvalidateAll();
  const toast = useToast();
  return useMutation({
    mutationFn: async ({ id, ...body }: { id: string; leads?: string[]; organisation?: string; scopeItems?: unknown[]; scopeText?: string; scopeTotal?: StatedTotal | null; monthlyRetainer?: boolean; scopeSource?: "upload" | "edit"; agreement?: unknown }) =>
      (await api.patch<{ brand: Brand; changed: string[]; pendingApproval?: string }>(`/brands/${id}`, body)).data,
    onSuccess: (data) => {
      invalidate();
      toast.success(data.pendingApproval ?? (data.changed.length ? "Brand updated" : "No changes"));
    },
    onError: (error) => toast.error(getErrorMessage(error)),
  });
}

/** A brand's estimated hours per month (Nazeer, traffic managers, leadership; applied at once). null clears it. */
export function useSetBrandHours() {
  const invalidate = useInvalidateAll();
  const toast = useToast();
  return useMutation({
    mutationFn: async ({ id, hours }: { id: string; hours: number | null }) =>
      (await api.patch<{ estimatedHours: number | null }>(`/brands/${id}/estimated-hours`, { hours })).data,
    onSuccess: (data) => {
      invalidate();
      toast.success(data.estimatedHours === null ? "Estimated hours cleared" : `Estimated hours set to ${data.estimatedHours} h per month`);
    },
    onError: (error) => toast.error(getErrorMessage(error)),
  });
}

/**
 * The brand's price builder workbook: without `apply` the server answers what it read (nothing
 * saved); with `apply` the agreed hours (or `hours`) become the brand's estimated hours per month.
 */
export function usePriceBuilderImport() {
  const invalidate = useInvalidateAll();
  const toast = useToast();
  return useMutation({
    mutationFn: async ({ id, file, apply, hours }: { id: string; file: File; apply?: boolean; hours?: number }) => {
      const form = new FormData();
      form.append("file", file);
      if (apply) form.append("apply", "1");
      if (apply && hours !== undefined) form.append("hours", String(hours));
      return (await api.post<PriceBuilderRead>(`/brands/${id}/price-builder`, form, { headers: { "Content-Type": "multipart/form-data" }, timeout: 120_000 })).data;
    },
    onSuccess: (data) => {
      if (!data.applied) return;
      invalidate();
      toast.success(`Estimated hours set to ${data.estimatedHours} h per month from the price builder`);
    },
    onError: (error) => toast.error(getErrorMessage(error)),
  });
}

export interface BrandSplitResult {
  brand: Brand;
  pendingApproval?: string;
  moved?: number;
  plans?: Array<{ month: string; version: number; pendingApproval?: string }>;
  notes?: string[];
}

/** Split: a new brand gets the ticked projects (and their plan lines). */
export function useSplitBrand() {
  const invalidate = useInvalidateAll();
  return useMutation({
    mutationFn: async ({ id, ...body }: { id: string; name: string; projectIds: string[]; organisation?: string }) =>
      (await api.post<BrandSplitResult>(`/brands/${id}/split`, body)).data,
    onSuccess: () => invalidate(),
  });
}

/** Rename a brand (admins only, applied at once). Structured project names follow by default; plan lines always. */
export function useRenameBrand() {
  const invalidate = useInvalidateAll();
  const toast = useToast();
  return useMutation({
    mutationFn: async ({ id, ...body }: { id: string; name: string; shortName?: string; renameProjects: boolean }) =>
      (await api.post<{ brand: Brand; projectsRenamed?: number; skipped?: string[] }>(`/brands/${id}/rename`, body)).data,
    onSuccess: (data) => {
      invalidate();
      toast.success(`Renamed to ${data.brand.name}${data.projectsRenamed ? ` — ${data.projectsRenamed} project name${data.projectsRenamed === 1 ? "" : "s"} updated` : ""}.`);
      if (data.skipped?.length) toast.error(`Not renamed: ${data.skipped.join("; ")}`);
    },
  });
}

/** A won pitch becomes a brand: only the pitch mark goes. */
export function useConvertPitchToBrand() {
  const invalidate = useInvalidateAll();
  const toast = useToast();
  return useMutation({
    mutationFn: async (id: string) => (await api.post<{ brand: Brand }>(`/brands/${id}/convert-to-brand`)).data,
    onSuccess: (data) => {
      invalidate();
      toast.success(`${data.brand.name} is now a brand.`);
    },
    onError: (error) => toast.error(getErrorMessage(error)),
  });
}

/** Copy the brand's manpower plan lines from one month into another, as they are. */
export function useCopyBrandPlan() {
  const invalidate = useInvalidateAll();
  const toast = useToast();
  return useMutation({
    mutationFn: async (vars: { id: string; from: string; to: string }) =>
      (await api.post<{ brand: string; from: string; to: string; version: number; lines: number; pendingApproval: boolean }>(`/brands/${vars.id}/copy-plan`, { from: vars.from, to: vars.to })).data,
    onSuccess: (data) => {
      invalidate();
      toast.success(data.pendingApproval ? `${data.brand}: team copied and waiting for leadership approval.` : `${data.brand}: team copied into the plan.`);
    },
    onError: (error) => toast.error(getErrorMessage(error)),
  });
}

/** What moving the ticked projects to another brand would do (no changes). */
export function useMovePreview(id: string, projectIds: string[], targetBrandId: string | null) {
  return useQuery({
    queryKey: ["brands", "move-preview", id, targetBrandId, [...projectIds].sort().join(",")],
    queryFn: async () => (await api.post<BrandMovePreview>(`/brands/${id}/move-projects/preview`, { projectIds, targetBrandId })).data,
    enabled: Boolean(targetBrandId) && projectIds.length > 0,
    staleTime: 0,
    retry: false,
  });
}

/** Move projects to another brand (leadership at once; creators / project managers → approval). */
export function useMoveProjects() {
  const invalidate = useInvalidateAll();
  return useMutation({
    mutationFn: async ({ id, ...body }: { id: string; projectIds: string[]; targetBrandId: string }) =>
      (await api.post<BrandMoveResult>(`/brands/${id}/move-projects`, body)).data,
    onSuccess: () => invalidate(),
  });
}

/** Attach scope documents to the brand. */
export function useUploadBrandFiles() {
  const invalidate = useInvalidateAll();
  return useMutation({
    mutationFn: async ({ id, files }: { id: string; files: File[] }) => {
      const body = new FormData();
      for (const file of files) body.append("files", file);
      return (await api.post(`/brands/${id}/files`, body, { headers: { "Content-Type": "multipart/form-data" }, timeout: 120_000 })).data;
    },
    onSuccess: () => invalidate(),
  });
}

export function useDeleteBrandFile() {
  const invalidate = useInvalidateAll();
  const toast = useToast();
  return useMutation({
    mutationFn: async ({ id, fileId }: { id: string; fileId: string }) => (await api.delete(`/brands/${id}/files/${fileId}`)).data,
    onSuccess: () => {
      invalidate();
      toast.success("Document removed");
    },
    onError: (error) => toast.error(getErrorMessage(error)),
  });
}
