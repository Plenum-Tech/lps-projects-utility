/**
 * Roles of the manpower plan (the columns of the planning sheet). The project
 * team step uses the same roles plus "others".
 */
export const MANPOWER_ROLES = [
  { key: "programLead", label: "Program Lead" },
  { key: "pm", label: "SPM / PM" },
  { key: "programExecution", label: "Program Execution" },
  { key: "socialMedia", label: "Social Media Manager / Creator" },
  { key: "videographer", label: "Videographer" },
  { key: "juniorVideo", label: "Junior Video" },
  { key: "editor", label: "Editor" },
  { key: "creativeLead", label: "Creative Lead" },
  { key: "englishCopy", label: "English Copy" },
  { key: "arabicCopy", label: "Arabic Copy" },
  { key: "artDirector", label: "Art Director" },
  { key: "designer", label: "Designer" },
  { key: "animator", label: "Animator" },
  { key: "producer", label: "Production Lead" },
  // Community Management team (the keys of the first two are the earlier "CM Lead" / "Community Manager" columns).
  { key: "cmLead", label: "Community Management Lead" },
  { key: "communityManager", label: "Community Management Manager" },
  { key: "cmExecutive", label: "Community Management Executive" },
] as const;

export type ManpowerRole = (typeof MANPOWER_ROLES)[number]["key"];

/**
 * Roles that take one person only on a plan line (owner, 1 Dec 2026): Program Lead, Creative
 * Lead and Production Lead. Checked when a cell is changed; lines that already had several
 * people stay as they are until someone edits that cell.
 */
export const SINGLE_PERSON_ROLES: readonly string[] = ["programLead", "creativeLead", "producer"];

type PlanRowLike = { key: string; name: string; cells: Array<{ role: string; users: unknown[] }> };

/**
 * The first changed cell that puts more than one person in a one-person role, as a message;
 * null = fine. A cell left exactly as it was in `before` (same line, same people) is allowed.
 */
export function singleRoleProblem(before: PlanRowLike[], rows: PlanRowLike[]): string | null {
  const peopleKey = (users: unknown[]) => users.map(String).sort().join(",");
  const was = new Map<string, string>();
  for (const r of before) for (const c of r.cells) was.set(`${r.key}|${c.role}`, peopleKey(c.users));
  for (const r of rows) {
    for (const c of r.cells) {
      if (!SINGLE_PERSON_ROLES.includes(c.role) || new Set(c.users.map(String)).size <= 1) continue;
      if (was.get(`${r.key}|${c.role}`) === peopleKey(c.users)) continue;
      const label = MANPOWER_ROLES.find((role) => role.key === c.role)?.label ?? c.role;
      return `${r.name}: ${label} takes one person only — pick one person for it.`;
    }
  }
  return null;
}
export const MANPOWER_ROLE_KEYS: readonly string[] = MANPOWER_ROLES.map((r) => r.key);

/**
 * Job title (Manage Users) must match the plan role. A blank title matches nothing.
 * Patterns follow the planning-sheet headers, plus the usual title words for that role.
 */
const ROLE_TITLE: Record<string, RegExp[]> = {
  programLead: [/program\s*lead/i],
  pm: [/\b(?:spm|pm)\b/i, /project\s+manager/i, /program\s+manager/i],
  programExecution: [/program\s*execution/i, /program\s*executive/i],
  socialMedia: [/social\s*media/i],
  videographer: [/videograph/i],
  juniorVideo: [/junior\s*video/i],
  editor: [/\beditors?\b/i],
  creativeLead: [/creative\s*lead/i],
  englishCopy: [/english\s*copy/i, /copy\s*writer/i, /copywriter/i],
  arabicCopy: [/arabic\s*copy/i],
  artDirector: [/art\s*director/i],
  designer: [/design/i],
  animator: [/animat/i],
  producer: [/produc/i],
  cmLead: [/(?:cm|community(?:\s+management)?)\s*lead/i],
  communityManager: [/(?:cm|community(?:\s+management)?)\s*manager/i, /community\s*manager/i],
  cmExecutive: [/(?:cm|community(?:\s+management)?)\s*executive/i],
};

export function designationFitsRole(role: string, designation: string | null | undefined): boolean {
  const title = (designation ?? "").trim();
  if (!title) return false;
  return (ROLE_TITLE[role] ?? []).some((pattern) => pattern.test(title));
}

/**
 * Changed cells whose person does not have a job title for that role — a warning only,
 * nothing is refused (owner, 24 Dec 2026: job titles do not use the plan's role names).
 * Only people newly put on a cell are listed; those already there in `before` are not.
 */
export function roleTitleWarnings(
  before: PlanRowLike[],
  rows: PlanRowLike[],
  titleOf: (userId: string) => string,
  nameOf: (userId: string) => string,
  max = 20
): string[] {
  const out: string[] = [];

  const was = new Map<string, Set<string>>();
  for (const r of before) for (const c of r.cells) was.set(`${r.key}|${c.role}`, new Set(c.users.map(String)));
  for (const r of rows) {
    for (const c of r.cells) {
      const already = was.get(`${r.key}|${c.role}`);
      const label = MANPOWER_ROLES.find((role) => role.key === c.role)?.label ?? c.role;
      for (const id of c.users.map(String)) {
        if (already?.has(id)) continue;
        const title = titleOf(id).trim();
        if (designationFitsRole(c.role, title)) continue;
        const who = nameOf(id);
        if (out.length >= max) return out;
        out.push(title ? `${r.name}: ${who} is ${title}, placed as ${label}.` : `${r.name}: ${who} has no job title, placed as ${label}.`);
      }
    }
  }
  return out;
}

/** The first of `roleTitleWarnings`, or null. */
export function roleTitleProblem(
  before: PlanRowLike[],
  rows: PlanRowLike[],
  titleOf: (userId: string) => string,
  nameOf: (userId: string) => string
): string | null {
  return roleTitleWarnings(before, rows, titleOf, nameOf, 1)[0] ?? null;
}

/** Project team roles: the plan roles plus "others" (people without a plan role). */
export const TEAM_ROLE_KEYS: readonly string[] = [...MANPOWER_ROLE_KEYS, "others"];

export const MANPOWER_LIMITS = {
  maxRows: 300,
  nameMax: 120,
  noteMax: 300,
  placeholderMax: 60,
  maxPlaceholdersPerCell: 6,
  maxUsersPerCell: 20,
  versionNoteMax: 300,
  defaultMaxProjectsPerPerson: 6,
  maxProjectsPerPersonMax: 100,
} as const;
