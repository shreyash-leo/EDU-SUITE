# Workload Management phases 1–5 implementation report

Date: 2 December 2026

## Delivered scope

Phases 1–5 of the six-phase Workload Management specification are implemented inside the existing organization portal. Phase 6 remains the dedicated comprehensive final testing, validation and delivery phase.

### Phase 1 — foundation and Structure integration

- Added Workload Management immediately after Structure Management in organization navigation.
- Added one workload workspace per school academic year, versioned revisions, draft and approved pointers, immutable source Structure revision identity, sequence, optimistic lock, timestamps and audit events.
- New planning requires an active organization, active school and published Structure revision. Existing authorization derives the organization from the session; request bodies cannot choose a tenant.
- The workspace follows the existing selected-school and operational-year behavior and exposes Subject Allocation, Teacher Allocation and Review & Approval tabs.
- Stale Structure dependencies are shown without silently rewriting the workload snapshot.
- Workload teachers are resources and never create `User` rows or consume user/classroom licences.

### Phase 2 — subject allocation

- Added a persisted school subject catalogue with required name, optional code, permanent UUID, active state and explicit duplicate confirmation.
- Added explicit classroom-subject offerings with compulsory/elective classification, elective pool/pathway, sequential-pool flag, annual required minutes and duration-specific weekly period demand.
- Section and grade shortcuts expand to active classroom IDs; checkboxes support individual and custom groups. Each member receives an independent offering copy.
- Compatibility uses the modal effective standard week's ordered day-by-day period-duration pattern. Clock start times are not part of the signature. Each classroom retains its own calendar exceptions.
- Capacity excludes routine/break slots. Annual capacity scans the effective Structure calendar. Projection scales each duration's demand by effective weekly capacity and is labelled as an estimate.
- Target validation checks each duration independently, explicitly reports unused activity, blocks over-allocation or missing duration capacity, and treats parallel elective pools as a maximum lower bound unless marked sequential.
- There is no automatic period allocation or redistribution.

### Phase 3 — teacher registry and capacity

- Added organization-scoped teachers with unique organization employee IDs, name, designation, qualification, email, active state and multi-school/board associations.
- Added year/revision-specific teacher snapshots separate from master identity. Deactivation preserves workload history.
- Added full-time and visiting employment arrangements; shared deployment is derived from multiple associations.
- Added school and board defaults, explicit inherited/overridden state, weekday availability windows, contracted minutes, teaching limit, protected breaks, flexible reserve, reserve-release facts and subject/board/grade eligibility fields.
- Physical capacity unions overlapping availability windows. Protected break intersections are subtracted once, then retained flexible reserve is subtracted. Contracted minutes and teaching limit remain independent.
- Capacity returns signed remaining minutes and null occupancy when contract minutes are zero.

### Phase 4 — teacher workload allocation

- Added duration-specific assignments linked directly to saved classroom/subject demand. A duration has one current assignment that may be replaced without rewriting the subject offering.
- Supports single-teacher, whole-period split and simultaneous co-teaching modes. Deterministic split assistance distributes seven periods across three teachers as 3/2/2; users remain responsible for the saved distribution.
- Coverage counts co-teaching demand once while charging every participant's full teaching minutes. Split coverage is the sum of whole periods.
- Subject-demand changes preserve prior assignments. Demand snapshots and reconciliation blockers prevent silent redistribution.
- Added stable-ID non-teaching duties with organization, school or board scope.
- Live loads combine teaching and duties with contracted time, unioned physical availability, protected breaks, retained reserve and explicit reserve releases.
- Eligibility is advisory or mandatory. Advisory mismatches are warnings; mandatory mismatches block approval.
- Shared-teacher review aggregates only approved revisions in overlapping academic-year date ranges plus the proposed draft. The current workspace and historical/alternative revisions are excluded, preventing double counting.
- Missing coverage, team-teaching mismatch, duration mismatch, physical overload and unresolved reconciliation are server-recomputed blockers. No timetable is generated.

### Phase 5 — review, approval and integration

- Added structured server-recomputed issues with stable keys, fact hashes, severity, entity references, explanation, suggestion and direct workflow-tab navigation.
- Warning acknowledgements store actor, timestamp, reason and the current fact hash. Changed facts automatically invalidate an old acknowledgement.
- Atomic approval reacquires the organization and academic-year locks, validates the exact draft/lock/source Structure revision, tenant, active organization/school, active subscription, shared commitments, zero blockers and acknowledgement of every current warning.
- Approved revisions are immutable snapshots with approval actor/time and the complete issue set stored at approval.
- A changed published Structure does not rewrite an approved workload. Controlled rebase creates a replacement draft, preserves the prior revision, retains incompatible offerings/assignments as reconciliation records and requires revalidation.
- Added selective same-school academic-year copy-forward for subject demand, teacher profiles/associations, assignments and duties. Exceptional weeks, reserve releases and warning acknowledgements are not carried forward.
- Added read-only `plan-edu-suite.master-timetable-input` contract version 1 with Structure output, offerings, teacher profiles, availability, protected breaks, assignments, duties, shared commitments, electives and scheduling constraints. It explicitly reports that timetable feasibility and publication are not evaluated.

## Schema and migration

Migration `202612020001_workload_phases_1_3` creates the workload workspace, revision, subject and teacher tables. Additive migration `202612020002_workload_phases_4_5` adds nullable approval actor and approval-issue snapshot fields to workload revisions.

Draft configuration JSON is validated by the shared Zod workload schema and contains offerings, teacher defaults/profiles, assignments, duties, warning acknowledgements and reconciliation facts. No existing table, credential, publication pointer, entitlement, subscription or client record is reset.

## API surface

- `GET /workload/years/:yearId`
- `POST /workload/years/:yearId/draft`
- `PUT /workload/years/:yearId/config`
- `GET /workload/years/:yearId/capacity?classroomId=...`
- `POST /workload/years/:yearId/validate-targets`
- `POST /workload/years/:yearId/teacher-capacity`
- `GET /workload/years/:yearId/review`
- `POST /workload/years/:yearId/acknowledge-warning`
- `POST /workload/years/:yearId/approve`
- `POST /workload/years/:yearId/rebase-preview`
- `POST /workload/years/:yearId/rebase`
- `POST /workload/years/:yearId/copy-forward`
- `GET /workload/years/:yearId/timetable-contract`
- `GET|POST /institutions/:institutionId/workload-subjects`
- `PUT /institutions/:institutionId/workload-subjects/:subjectId`
- `GET|POST /workload/teachers`
- `PUT /workload/teachers/:teacherId`

All routes use the existing authenticated API controller, Origin/CSRF protection and service tenant guards.

## Verification record

| Check | Result |
| --- | --- |
| Baseline before implementation | 233 passed, 7 skipped |
| Prisma Client generation | Passed |
| Prisma schema validation | Passed |
| API and web TypeScript | Passed |
| Unit/domain/rendering suite | 247 passed, 9 database-gated tests skipped |
| API and Next.js production build | Passed |
| PostgreSQL connectivity on port 55432 | Passed; Docker PostgreSQL healthy |
| Additive migrations in isolated schema | Passed; all 8 migrations applied and disposable schema removed |
| Isolated PostgreSQL integration | 9 passed, including approval immutability, export and Structure dependency replacement |
| Authenticated browser baseline | 15 passed before phase 4–5 extension |
| Authenticated browser acceptance | 16 passed in an isolated migrated database, including the Phase 4–5 workload scenario |
| Existing Structure Management regression | Passed in the 247-test unit suite, 9-test database suite and 16-test browser suite |

The skipped database suite includes a real phase 1–3 lifecycle scenario covering published Structure dependency, workspace creation, subject and teacher persistence, stale-lock rejection, tenant isolation, capacity projection and unchanged licensing.

## Known boundaries

- Exceptional-week manual allocations are persisted per offering, editable from the offering row and validated against that week's effective duration capacity.
- Teacher defaults start from the documented 42-hour example. The schema/API support multiple windows; the phase-3 UI edits one daily window and one protected-break window per selected day.
- Master Timetable generation, Subject Combinator, simultaneous slot feasibility and timetable publication are intentionally not implemented.
- Phase 6 remains responsible for broader final acceptance, performance/security validation and delivery packaging.

## Files changed

- `prisma/schema.prisma`
- `prisma/migrations/202612020001_workload_phases_1_3/migration.sql`
- `packages/domain/src/workload.ts`
- `apps/api/src/service.ts`
- `apps/api/src/main.ts`
- `apps/web/features/workload/workspace.tsx`
- `apps/web/features/client/portal.tsx`
- `apps/web/app/page.tsx`
- `apps/web/app/style.css`
- `packages/domain/src/portal.ts`
- `tests/workload-management.test.ts`
- `tests/client-portal.test.ts`
- `tests/integration.test.ts`
- `API.md`
- `ARCHITECTURE.md`
- `WM_LOGIC_GUIDE.md`

