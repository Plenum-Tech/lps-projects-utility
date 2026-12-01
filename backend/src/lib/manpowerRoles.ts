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
