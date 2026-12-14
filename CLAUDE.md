# LPS Projects Utility — working notes for Claude Code

Live at https://app.lps-me.com. Repo: github.com/Plenum-Tech/lps-projects-utility (branch `main`).
Stack: Express 5 + Bun + Mongoose (Azure Cosmos vCore Mongo) in `backend/`; React Router + TanStack Query + shadcn + Tailwind in `frontend/`.

## Working rules (from the owner, Bala)

- **Test locally first.** Finish non-trivial changes, run them against a local copy of the data, and ask "deploy?" — deploy only when told. Small urgent bug fixes can ship directly.
- **Production data is read-only** unless the owner explicitly asks for a change. Read prod only when asked.
- **Never commit local test data**: mockup `*.html`, `local-test-logins.txt`, `overdue-email-sample.html`, `backend/src/scripts/_tmp_*` stay local.
- **Never print secrets**: Mongo URI, SMTP password, OpenAI key, cookies, passwords.
- Push to `origin` = Plenum-Tech/lps-projects-utility, branch `main` (`git push origin HEAD:main`). Never the old BensonRaro repo.
- The owner's terminal is PowerShell; when giving commands to run, write them for PowerShell.

## Product decisions

- **New projects need no approval** (Settings → Projects "Project approval required" stays off). Brand changes, manpower plan versions, and scope / team edits to existing projects by non-leadership do need approval (leadership = Aasim, Rania, Bala).
- **Brands**: only brand creators (Nazeer, env `BRAND_CREATOR_EMAILS`) and leadership create brands. Different scope = different brand. A brand may have several leads and an organisation (ENOC › Zoom).
- **Month migration** (Brands → "Migrate to next month"): brand creators / leadership pick brands; plan lines + projects are copied month by month (up to 12 months), approved at once.
- **Scope = deliverables**: a scope row "15 Video" is Video 1 of 15 … 15 of 15. Tasks pick a deliverable (title "Video 3 – Copy"); several tasks can share one. Scope used = deliverables with tasks. The task form takes a type and a count ("5 Static + 2 Video – Design" = Static 1–5 and Video 1–2), so scope used for a type is the largest count on one task; "Others" is never counted against the scope.
- **Tasks beyond the scope need no approval** (owner, 27 Nov 2026): they are saved and worked on as usual and only show in the Scope Creep report (`SCOPE_NEEDS_APPROVAL` in `backend/src/models/Task.ts` brings the wall back). Changing the scope itself on a brand / project still needs leadership approval.
- **Tasks only to people on the manpower plan** (on live since 30 Nov 2026, owner's go-ahead): a task goes only to people on the brand's plan line, the brand's lines or its organisation's lines; anyone else needs a manpower plan change (leadership approval) first. The container app setting `ASSIGN_ON_PLAN_ONLY=true` turns it on; removing it turns it off. Not checked: outside guests, tasks without a project / brand, system-made tasks. One exception (owner, 30 Nov 2026): the brand creators (Nazeer, `BRAND_CREATOR_EMAILS`) can be given any task without being on a plan.
- **Hours are estimated per brand, not per task** (owner, 30 Nov 2026): A brand has one figure of estimated hours per month, entered on the brand's page by Nazeer, the traffic managers and leadership; all time logged on the brand counts against it (Brands list, brand page, Timesheet → Performance "By brand"). Readiness has no estimate part (assignee and due date are 20 each).
- **Planned vs actual hours** (leadership meeting, 4 Dec 2026): planned hours come from the price builder agreement. A project has planned hours (`Project.hoursAllocated`, taken from the brand's hours per month when the project is created; set on the project page by Nazeer, the traffic managers and leadership); a project without its own figure is compared with its brand's. The task form has the estimate box again (optional) and a task shows hours left / over. Going over never blocks anyone — it is only reported: Reports → Planned vs Actual Hours (leadership; projects and people, by deliverable type and person) and a "Brands over their planned hours" section in Scope Creep. Cost of the hours over = hours over × the average rate per hour of the time logged (`User.hourlyRate`; rates per role to come from Vivek — blank until entered). Code: `backend/src/lib/hoursUsage.ts`.
- **Price builder import** (owner, 4 Dec 2026): on a brand's page, "Import price builder" reads the brand's price builder workbook (.xlsx: a sheet starting with "Item" and "Number of Hours", roles in row 2, rates per hour in row 3, one line per item — sample: "Fitness First Price Builder.xlsx", sheet "RC 123"), shows the agreed hours by role and item, and saves the chosen figure as the brand's estimated hours per month (same people as entering it by hand). The average agreed rate per hour is kept on the brand and prices the hours over plan while people have no rate of their own. Code: `backend/src/lib/priceBuilder.ts`; the file is not stored. Cost is person by person: a person's own rate, else the brand's agreed average rate (marked * in the report). The report is also a Timesheet tab ("Planned vs actual", `/timesheet/hours`); a task with an estimate shows Planned · Spent · left / −over at its top; the project's Hours panel adds up the task estimates against the planned hours.
- **Price builder per project** (owner, 7 Dec 2026): the project's Hours panel has "Import price builder" too (same workbook layout, same people); it sets the project's planned hours and keeps the hours by role and the average agreed rate on the project (`Project.priceBuilder`), which prices time before the brand's rate. The rates are not sent to the browser with the project.
- **Rates per hour import** (owner, 7 Dec 2026): Manage Users → "Import rates" reads a workbook (.xlsx with a "Rate" column and an "Email" and / or "Name" column, one line per person), shows who was matched and the lines not used, and saves `User.hourlyRate` on Save. Admin only; the file is not stored. Code: `backend/src/lib/rateSheet.ts`, `importUserRates` in `backend/src/controllers/users.ts`.
- **Program Lead, Creative Lead and Production Lead take one person only** on a manpower plan line (owner, 1 Dec 2026; `SINGLE_PERSON_ROLES` in `backend/src/lib/manpowerRoles.ts`). Checked when a cell is changed (plan page, Brands views, new-brand flow, Excel import); lines that already had several people stay until that cell is edited. Other roles still take several people.
- **Every project needs planned hours — flagged, never blocked** (owner, 14 Dec 2026): a running project (not a pitch, not closed / completed / archived) with no planned hours of its own and none on its brand shows a red "No planned hours" mark on the Projects list, the project header and its Hours panel (`plannedHoursMissing` / `brandPlannedHours` in `serializeProjects`, `backend/src/lib/projectAccess.ts`).
- **The manpower plan carries over by itself** (owner, 14 Dec 2026): the current month and the next one get their plan as a copy of the month before's latest approved version, as it is, approved at once — made when the month is first opened (Brands, a brand's page, the Manpower plan) and by the monthly job on the 1st. The copy follows newer approved versions of the month before until the month itself is changed by hand (every version still has `carriedFrom`). Code: `backend/src/lib/planCarry.ts`. A brand missing from a month that has a plan: "Copy team from <month>" on the brand's page (leadership and Nazeer, applied at once; `copyBrandPlan`).
- Projects close at the end of their month (no new tasks); open tasks can still be closed. Archive makes a project read-only.
- Insights is leadership only.

## Local development

- Backend `bun run dev` on :5063, frontend `VITE_API_URL=http://127.0.0.1:5063/api bun run dev --host 127.0.0.1 --port 5183`.
- `backend/.env` and `frontend/.env` are not in git — copy them from the old machine (see `.env.example`).
- Typecheck: backend `./node_modules/.bin/tsc --noEmit -p .` (ignore `_tmp_*` errors), frontend `bun run typecheck`.
- A local copy of prod data lives in a local DB (`ems_prod_copy`); its task number counter may lag behind copied tasks — bump `counters.task` to the max task number if creates fail with "Duplicate value".

## Deploy (Azure)

Container app `lps-projects-utility`, resource group `lps-projects-utility-rg`, registry `plenumwebsiteacr`, container `app`.

1. Commit, then build from a short path (long paths break `az acr build`):
   `git archive HEAD | tar -x -C C:/Users/<you>/b<sha>` and from there
   `az acr build --registry plenumwebsiteacr --image lps-projects-utility:<sha> --image lps-projects-utility:latest --platform linux/amd64 --build-arg APP_VERSION=<sha> --source-acr-auth-id "[caller]" --no-logs .`
2. `az containerapp update -n lps-projects-utility -g lps-projects-utility-rg --container-name app --image plenumwebsiteacr.azurecr.io/lps-projects-utility:<sha>`
3. Poll `https://app.lps-me.com/api/health` until `version` is the new sha; the previous sha's image is the rollback.
4. `git push origin HEAD:main`, delete the build folder.

- Login: `az login --tenant 99514d22-1ecb-4443-8cf7-e07476d0006c --use-device-code` (MFA re-logins are common).
- Scripts against prod: Mongo URI from `az containerapp secret show -n lps-projects-utility -g lps-projects-utility-rg --secret-name mongo-uri --query value -o tsv` (never print it); the Cosmos cluster `lps-pu-mongo` firewall rule `import-workstation` must match the machine's current public IP.
- Logs: Log Analytics workspace `bdd85747-1804-4f41-a713-596cae7d0960`, tables `ContainerAppConsoleLogs_CL` / `ContainerAppSystemLogs_CL` (request logs are JSON: ip, url, status, ua — no user).
- Custom domain app.lps-me.com: CORS_ORIGIN must list every origin used (comma-separated).
