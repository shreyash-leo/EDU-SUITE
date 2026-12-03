import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";

const origin = new URL(process.env.E2E_WEB_URL || "http://localhost:3000").origin;
async function call(page: Page, path: string, method = "GET", data?: unknown) {
  const me = await page.request.get("/api/auth/me"), csrf = me.ok() ? (await me.json()).csrf : "";
  const response = await page.request.fetch("/api" + path, { method, data, headers: { Origin: origin, "x-csrf-token": csrf } });
  expect(response.ok(), `${method} ${path}: ${await response.text()}`).toBeTruthy();
  return response.json();
}
async function login(page: Page, email: string, password: string, portal: "Super Admin" | "Organization") {
  await page.goto("/"); await page.getByRole("button", { name: portal, exact: true }).click();
  await page.getByLabel("Email address").fill(email); await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in to workspace" }).click();
}

test("organization can inspect teaching assignments and run the phase 5 review", async ({ page }) => {
  test.skip(!process.env.E2E_ADMIN_EMAIL || !process.env.E2E_ADMIN_PASSWORD, "Disposable administrator credentials are required");
  await login(page, process.env.E2E_ADMIN_EMAIL!, process.env.E2E_ADMIN_PASSWORD!, "Super Admin");
  await expect(page.getByRole("heading", { name: "Dashboard", exact: true })).toBeVisible();
  const suffix = randomUUID().slice(0, 8), org = await call(page, "/organizations", "POST", { name: "WM Browser " + suffix, legalName: "WM Browser Trust", email: `wm-browser-${suffix}@example.com`, contactName: "Administrator", phone: "9999999999", address: "Test Road", city: "Pune", state: "Maharashtra", postalCode: "411001" });
  const school = await call(page, "/institutions", "POST", { organizationId: org.id, name: "WM School " + suffix, registration: "WM" + suffix, boards: ["CBSE"], logo: "https://example.com/workload.png", officer: "Officer", phone: "9999999999", email: `wm-school-${suffix}@example.com` });
  await call(page, "/subscriptions", "POST", { organizationId: org.id, reference: "WM-BROWSER-" + suffix, amount: 1000, startsAt: new Date(Date.now() - 86400000).toISOString(), endsAt: new Date(Date.now() + 370 * 86400000).toISOString(), status: "ACTIVE", agreementStatus: "SIGNED", paymentStatus: "PAID", classroomLimit: 3, userLimit: 1 });
  for (let step = 1; step <= 5; step++) await call(page, `/organizations/${org.id}/onboarding`, "POST", { step });
  const credentials = await call(page, `/organizations/${org.id}/activate`, "POST", {}); await call(page, "/auth/logout", "POST", {});
  await login(page, credentials.email, credentials.temporaryPassword, "Organization");
  await page.getByLabel("Temporary / current password", { exact: true }).fill(credentials.temporaryPassword);
  await page.getByLabel("New password", { exact: true }).fill("WorkloadBrowserPassword!2026");
  await page.getByRole("button", { name: "Set password & continue" }).click();
  await expect(page.getByRole("heading", { name: org.name, exact: true })).toBeVisible();
  const year = await call(page, `/institutions/${school.id}/years`, "POST", { label: "2026–27", start: "2026-04-01", end: "2027-03-31" });
  let structure = await call(page, `/years/${year.id}/config`), board = structure.config.boards[0], classroomId = randomUUID(), gradeId = randomUUID();
  board.grades = [{ id: gradeId, name: "Grade 1", active: true, sectionId: null, classrooms: [{ id: classroomId, name: "1A", active: true }] }];
  board.schedules = [{ id: randomUUID(), name: "Standard", arrival: 480, dispersal: 520, target: { scope: "school", ids: [] }, rule: { type: "default", weekdays: [], intervalWeeks: 1 }, slots: [{ id: randomUUID(), name: "P1", kind: "period", start: 480, end: 520 }] }];
  await call(page, `/years/${year.id}/config`, "PUT", { revisionId: structure.revision.id, lock: structure.revision.lock, config: structure.config });
  structure = await call(page, `/years/${year.id}/config`); await call(page, `/years/${year.id}/publish`, "POST", { revisionId: structure.revision.id, lock: structure.revision.lock, summary: "Workload browser source" });
  const subject = await call(page, `/institutions/${school.id}/workload-subjects`, "POST", { name: "Science", code: "SCI", active: true });
  const teacher = await call(page, "/workload/teachers", "POST", { employeeId: "WM-" + suffix, name: "Browser Teacher", designation: "Teacher", qualification: "B.Ed", email: "", active: true, associations: [{ institutionId: school.id, boardIds: [board.id], campusLabel: school.name }] });
  const draft = await call(page, `/workload/years/${year.id}/draft`, "POST", {}), offeringId = randomUUID();
  await call(page, `/workload/years/${year.id}/config`, "PUT", { revisionId: draft.id, lock: 0, config: { offerings: [{ id: offeringId, classroomId, subjectId: subject.id, subjectName: "Science", subjectCode: "SCI", classification: "COMPULSORY", electivePool: "", sequentialElective: false, requiredAnnualMinutes: 0, demands: [{ duration: 40, count: 6 }], exceptionalWeeks: [] }], teacherDefaults: [], teacherProfiles: [{ teacherId: teacher.id, employment: "FULL_TIME", availability: [1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, windows: [{ start: 480, end: 600 }] })), contractedMinutes: 720, teachingLimitMinutes: 720, reserveMinutes: 0, protectedBreaks: [], inheritance: { defaultId: null, overridden: true }, reserveReleases: [], eligibility: { mandatory: false, subjectIds: [], boardIds: [], gradeIds: [] } }], assignments: [{ id: randomUUID(), offeringId, duration: 40, mode: "SINGLE", participants: [{ teacherId: teacher.id, periods: 6 }], demandSnapshot: 6, reconciliationNote: "" }], duties: [], warningAcknowledgements: [], reconciliation: [] } });
  await page.reload(); await page.getByRole("navigation").getByRole("button", { name: "Workload Management", exact: true }).click();
  await page.getByRole("button", { name: "Open workload", exact: true }).click();
  await expect(page.getByRole("heading", { name: `${school.name} workload` })).toBeVisible();
  await page.getByRole("button", { name: "Teacher Allocation", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Classroom and subject teaching assignments" })).toBeVisible();
  await expect(page.getByRole("row").filter({ hasText: "Science" })).toContainText("Browser Teacher: 6");
  await page.getByRole("button", { name: "Review & Approval", exact: true }).click(); await page.getByRole("button", { name: "Run complete review" }).click();
  await expect(page.getByText("ANNUAL_HOURS_EXCESS", { exact: true })).toBeVisible();
  await expect(page.getByText("Blockers:").locator(".." )).toContainText("0");
});
