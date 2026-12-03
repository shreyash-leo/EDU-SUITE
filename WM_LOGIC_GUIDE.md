# Workload Management phases 1–5 logic guide

## DATA — ownership and revisions

The hierarchy is Organization → School → Academic Year → Workload Workspace → Workload Revision. A draft records the exact immutable published Structure revision it consumes. Stable logical classroom, board and grade IDs are stored in workload facts; physical Structure database row IDs are not used.

Subjects belong to one school. Teachers belong to the organization and can be associated with several schools and board IDs. A teacher is not an application user. Workload revision JSON snapshots offerings, defaults, profiles, teaching assignments, duties, acknowledgements and reconciliation facts so later master-record changes cannot rewrite history.

## UIIS — subject allocation

1. Select a school and academic year with a published Structure revision.
2. Select a board and then a section, grade, custom classroom group or individual classroom.
3. The system expands the target to unique active classroom IDs.
4. Group compatibility compares the ordered instructional-period duration sequence for each weekday in the effective standard week. Different bell clock starts are allowed; different duration/count patterns are rejected.
5. Select or create a school subject, enter duration-specific counts and an annual requirement, then copy explicit independent offerings to selected classrooms.
6. Save Draft permits incomplete demand. Done validates selected targets and reports missing, excessive and explicitly unallocated periods.

Removing a group does not remove member offerings because persisted facts are independent classroom records.

## MATH — classroom demand

For duration `d`:

```text
capacity C(d) = instructional slots of duration d in the standard week
allocated A(d) = explicit demanded periods of duration d
remaining R(d) = C(d) - A(d)
available minutes = sum(d × C(d))
allocated minutes = sum(d × A(d))
```

Routines and protected breaks are excluded because only Structure slots with `kind = period` count. Five working days with seven 40-minute periods gives `35 × 40 = 1,400` available minutes.

Annual capacity is the exact sum of effective instructional slot minutes for every academic-year date. Projected subject demand is an estimate: each week and duration scales standard demand by `effective capacity / standard capacity`. A missing standard capacity produces a manual-allocation issue instead of division by zero.

For electives, parallel offerings in one pool use the largest individual duration demand as the classroom lower bound. Pools explicitly marked sequential are summed. Enrollment and final parallel feasibility are pending Master Timetable.

## OPLC — teacher capacity

Employment is full-time or visiting. Deployment is derived separately: one association is single deployment; multiple school/board associations are shared deployment.

```text
P = union of valid physical availability windows
B = union of protected breaks intersecting P
F = retained flexible reserve after confirmed releases
U = P - B - F
W = teaching minutes + duty minutes
remaining usable = U - W
contract occupancy = W / contracted minutes
total time occupancy = (W + B + F) / contracted minutes
```

Overlapping windows are unioned before counting. Flexible reserve release records minutes and reason; it never changes protected breaks. A zero contract returns N/A occupancy. Remaining usable time stays signed.

Example: 42 contracted/physical hours, 28 teaching hours, six duty hours and four retained reserve hours gives 80.95% contract occupancy, 90.48% total-time occupancy and four usable hours remaining.

## TALC — teaching allocation and coverage

An assignment key is `(offeringId, duration)`, so Subject Allocation demand remains authoritative and one duration cannot mask another.

```text
single coverage = assigned teacher periods
split coverage = sum(participant whole periods)
co-teaching coverage = maximum participant periods
participant teaching minutes = participant periods × duration
```

Every co-teacher covers the complete demand. Two teachers co-teaching seven 40-minute periods cover seven classroom periods while each receives 280 teaching minutes. Whole-period split assistance uses quotient/remainder distribution (`7 / 3 → 3, 2, 2`) and remains editable.

Each assignment stores its demand snapshot. If demand changes, the assignment is preserved and `TEACHER_COVERAGE_MISMATCH` requires manual reconciliation; there is no automatic redistribution.

Shared-teacher review selects approved pointers from other schools with overlapping academic-year dates, aggregates those commitments with the proposal, excludes the current workspace, and ignores historical/superseded alternatives. Exact simultaneous conflicts remain a downstream timetable check.

## RAIX — review, approval and integration

Issues carry a stable key, fact hash, code, severity, entity reference, explanation, suggestion and destination tab. Warning acknowledgement stores actor, timestamp and reason against the current fact hash. Changed facts invalidate that acknowledgement.

Approval is atomic under organization and academic-year locks. It requires the exact draft/lock, the current published Structure source, active organization/school/subscription, zero blockers and acknowledgement of every current warning. Approval records actor/time/issues, clears the draft pointer and makes the snapshot immutable.

Structure changes preserve approved workload history. Controlled rebase creates a replacement revision and retains incompatible records as explicit reconciliation facts. Selective copy-forward removes acknowledgements, reserve releases and date-specific exceptional weeks so revalidation is mandatory.

Master Timetable contract v1 contains published Structure dates/schedules, subject demand, assignments, teacher availability/capacity, duties, shared commitments, electives and protected breaks. It explicitly declares that timetable feasibility and publication are not evaluated.

## Security and concurrency

The authenticated organization ID is authoritative. Every school/year lookup rechecks the existing tenant boundary. Workload writes use revision ID plus lock counter. Teacher changes acquire the organization row lock so later shared-teacher allocation phases can use the same lock order.

## Phase boundary

Phases 1–5 provide approved workload facts and a downstream exchange contract. They do not place lessons into clock slots, run Subject Combinator, prove cross-campus simultaneous feasibility, generate a Master Timetable or publish one. Phase 6 remains the comprehensive final verification and delivery phase.

