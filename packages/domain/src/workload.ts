import { z } from "zod";
import { resolve, type Config } from "./index";

const uuid = z.string().uuid();
export const periodDemandSchema = z.object({
  duration: z.number().int().min(1).max(600),
  count: z.number().int().min(0).max(500),
});
export const workloadOfferingSchema = z.object({
  id: uuid,
  classroomId: uuid,
  subjectId: uuid,
  subjectName: z.string().trim().min(1).max(150),
  subjectCode: z.string().trim().max(40).default(""),
  classification: z.enum(["COMPULSORY", "ELECTIVE"]).default("COMPULSORY"),
  electivePool: z.string().trim().max(100).default(""),
  sequentialElective: z.boolean().default(false),
  requiredAnnualMinutes: z.number().int().min(0).max(1000000).default(0),
  demands: z.array(periodDemandSchema).max(30).refine(
    (rows) => new Set(rows.map((row) => row.duration)).size === rows.length,
    "Each period duration can appear only once",
  ),
  exceptionalWeeks: z.array(z.object({
    weekStart: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    demands: z.array(periodDemandSchema).max(30),
  })).max(100).default([]),
});
const windowSchema = z.object({
  start: z.number().int().min(0).max(1439),
  end: z.number().int().min(1).max(1440),
}).refine((row) => row.end > row.start, "Availability must end after it starts");
const dayWindowsSchema = z.array(z.object({
  weekday: z.number().int().min(0).max(6),
  windows: z.array(windowSchema).max(12),
})).max(7);
export const teacherDefaultSchema = z.object({
  id: uuid,
  scope: z.enum(["SCHOOL", "BOARD"]),
  boardId: uuid.nullable().default(null),
  availability: dayWindowsSchema,
  contractedMinutes: z.number().int().min(0).max(100000),
  teachingLimitMinutes: z.number().int().min(0).max(100000),
  reserveMinutes: z.number().int().min(0).max(100000),
  protectedBreaks: dayWindowsSchema,
});
export const teacherProfileSchema = z.object({
  teacherId: uuid,
  employment: z.enum(["FULL_TIME", "VISITING"]),
  availability: dayWindowsSchema,
  contractedMinutes: z.number().int().min(0).max(100000),
  teachingLimitMinutes: z.number().int().min(0).max(100000),
  reserveMinutes: z.number().int().min(0).max(100000),
  protectedBreaks: dayWindowsSchema,
  inheritance: z.object({ defaultId: uuid.nullable().default(null), overridden: z.boolean().default(true) }).default({ defaultId: null, overridden: true }),
  reserveReleases: z.array(z.object({ minutes: z.number().int().positive(), reason: z.string().trim().min(5).max(500) })).max(100).default([]),
  eligibility: z.object({
    mandatory: z.boolean().default(false),
    subjectIds: z.array(uuid).default([]),
    boardIds: z.array(uuid).default([]),
    gradeIds: z.array(uuid).default([]),
  }).default({ mandatory: false, subjectIds: [], boardIds: [], gradeIds: [] }),
});
export const assignmentParticipantSchema = z.object({
  teacherId: uuid,
  periods: z.number().int().min(1).max(500),
});
export const teachingAssignmentSchema = z.object({
  id: uuid,
  offeringId: uuid,
  duration: z.number().int().min(1).max(600),
  mode: z.enum(["SINGLE", "SPLIT", "CO_TEACH"]),
  participants: z.array(assignmentParticipantSchema).min(1).max(20),
  demandSnapshot: z.number().int().min(0).max(500),
  reconciliationNote: z.string().trim().max(500).default(""),
}).superRefine((assignment, context) => {
  if (new Set(assignment.participants.map((row) => row.teacherId)).size !== assignment.participants.length)
    context.addIssue({ code: "custom", message: "A teacher can appear only once in an assignment" });
  if (assignment.mode === "SINGLE" && assignment.participants.length !== 1)
    context.addIssue({ code: "custom", message: "A single-teacher assignment requires exactly one teacher" });
  if (assignment.mode !== "SINGLE" && assignment.participants.length < 2)
    context.addIssue({ code: "custom", message: "Split and co-teaching assignments require at least two teachers" });
});
export const workloadDutySchema = z.object({
  id: uuid,
  teacherId: uuid,
  title: z.string().trim().min(1).max(150),
  weeklyMinutes: z.number().int().min(1).max(10000),
  scope: z.enum(["ORGANIZATION", "SCHOOL", "BOARD"]),
  boardId: uuid.nullable().default(null),
});
export const warningAcknowledgementSchema = z.object({
  issueKey: z.string().min(1).max(500),
  factsHash: z.string().min(1).max(200),
  actorId: uuid,
  reason: z.string().trim().min(5).max(1000),
  acknowledgedAt: z.string().datetime(),
});
export const workloadReconciliationSchema = z.object({
  id: uuid,
  entityType: z.enum(["OFFERING", "ASSIGNMENT"]),
  entityId: uuid,
  reason: z.string().trim().min(1).max(500),
});
export const workloadConfigSchema = z.object({
  offerings: z.array(workloadOfferingSchema).max(10000),
  teacherProfiles: z.array(teacherProfileSchema).max(5000),
  teacherDefaults: z.array(teacherDefaultSchema).max(100).default([]),
  assignments: z.array(teachingAssignmentSchema).max(50000).default([]),
  duties: z.array(workloadDutySchema).max(10000).default([]),
  warningAcknowledgements: z.array(warningAcknowledgementSchema).max(10000).default([]),
  reconciliation: z.array(workloadReconciliationSchema).max(10000).default([]),
}).superRefine((config, context) => {
  const keys = config.offerings.map((row) => `${row.classroomId}:${row.subjectId}`);
  if (new Set(keys).size !== keys.length) context.addIssue({ code: "custom", message: "A subject can be offered only once per classroom" });
  if (new Set(config.teacherProfiles.map((row) => row.teacherId)).size !== config.teacherProfiles.length) context.addIssue({ code: "custom", message: "A teacher profile can appear only once in a workload revision" });
  const assignmentKeys = config.assignments.map((row) => `${row.offeringId}:${row.duration}`);
  if (new Set(assignmentKeys).size !== assignmentKeys.length) context.addIssue({ code: "custom", message: "A duration can have only one teaching assignment per offering" });
  if (config.assignments.some((row) => row.participants.some((participant) => !config.teacherProfiles.some((profile) => profile.teacherId === participant.teacherId)))) context.addIssue({ code: "custom", message: "Every assigned teacher requires a workload profile" });
  if (config.duties.some((row) => !config.teacherProfiles.some((profile) => profile.teacherId === row.teacherId))) context.addIssue({ code: "custom", message: "Every duty requires a teacher workload profile" });
});
export type WorkloadConfig = z.infer<typeof workloadConfigSchema>;
export type WorkloadOffering = z.infer<typeof workloadOfferingSchema>;
export type TeacherProfile = z.infer<typeof teacherProfileSchema>;
export type TeachingAssignment = z.infer<typeof teachingAssignmentSchema>;
export type WorkloadDuty = z.infer<typeof workloadDutySchema>;
export const emptyWorkloadConfig = (): WorkloadConfig => ({ offerings: [], teacherProfiles: [], teacherDefaults: [], assignments: [], duties: [], warningAcknowledgements: [], reconciliation: [] });

type Capacity = { counts: Record<string, number>; minutes: number; pattern?: Record<string, number[]> };
const addDuration = (target: Capacity, duration: number) => {
  target.counts[String(duration)] = (target.counts[String(duration)] || 0) + 1;
  target.minutes += duration;
};
const date = (value: Date) => value.toISOString().slice(0, 10);

/** Exact annual capacity plus the modal effective week used as the standard-week contract. */
export function classroomCapacity(config: Config, classroomId: string, start: string, end: string) {
  const board = config.boards.find((candidate) => candidate.grades.some((grade) => grade.classrooms.some((room) => room.id === classroomId)));
  if (!board) throw Error("Classroom is unavailable in the published structure");
  const annual: Capacity = { counts: {}, minutes: 0 };
  const weeks = new Map<string, Capacity>();
  for (let cursor = new Date(`${start}T00:00:00Z`), finish = new Date(`${end}T00:00:00Z`); cursor <= finish; cursor = new Date(cursor.getTime() + 86400000)) {
    const value = date(cursor), result = resolve(board, classroomId, value, config);
    if (result.status !== "working" || !result.schedule) continue;
    const monday = new Date(cursor.getTime() - ((cursor.getUTCDay() + 6) % 7) * 86400000);
    const week = weeks.get(date(monday)) || { counts: {}, minutes: 0, pattern: {} };
    const periods = result.schedule.slots.filter((item) => item.kind === "period").sort((a, b) => a.start - b.start);
    week.pattern![String(cursor.getUTCDay())] = periods.map((slot) => slot.end - slot.start);
    for (const slot of periods) {
      const duration = slot.end - slot.start;
      addDuration(annual, duration);
      addDuration(week, duration);
    }
    weeks.set(date(monday), week);
  }
  const signatures = new Map<string, { capacity: Capacity; occurrences: number }>();
  for (const capacity of weeks.values()) {
    const signature = JSON.stringify(capacity.pattern || {});
    const existing = signatures.get(signature);
    signatures.set(signature, { capacity, occurrences: (existing?.occurrences || 0) + 1 });
  }
  const standard = [...signatures.values()].sort((a, b) => b.occurrences - a.occurrences || b.capacity.minutes - a.capacity.minutes)[0]?.capacity || { counts: {}, minutes: 0 };
  return { standard, annual, weeks: [...weeks.entries()].map(([week, capacity]) => ({ week, ...capacity })) };
}

export function offeringProjection(offering: WorkloadOffering, capacity: ReturnType<typeof classroomCapacity>) {
  let projectedMinutes = 0;
  const issues: string[] = [];
  for (const week of capacity.weeks) {
    const exceptional = offering.exceptionalWeeks.find((row) => row.weekStart === week.week);
    for (const demand of exceptional?.demands || offering.demands) {
      const standard = capacity.standard.counts[String(demand.duration)] || 0;
      const effective = week.counts[String(demand.duration)] || 0;
      if (exceptional) {
        if (demand.count > effective) issues.push(`${week.week}: ${demand.duration}-minute exceptional demand exceeds effective capacity by ${demand.count - effective}`);
        projectedMinutes += demand.duration * demand.count;
      } else if (!standard && demand.count) issues.push(`No standard ${demand.duration}-minute capacity is available`);
      else projectedMinutes += demand.duration * demand.count * (standard ? effective / standard : 0);
    }
  }
  const difference = projectedMinutes - offering.requiredAnnualMinutes;
  return {
    projectedMinutes,
    difference,
    fulfilment: offering.requiredAnnualMinutes > 0 ? projectedMinutes / offering.requiredAnnualMinutes * 100 : null,
    estimated: true,
    issues,
  };
}

export function durationBalance(offerings: WorkloadOffering[], capacity: Capacity) {
  const allocated: Record<string, number> = {};
  for (const offering of offerings) for (const demand of offering.demands) allocated[String(demand.duration)] = (allocated[String(demand.duration)] || 0) + demand.count;
  const durations = new Set([...Object.keys(capacity.counts), ...Object.keys(allocated)]);
  return [...durations].map((duration) => ({
    duration: Number(duration),
    capacity: capacity.counts[duration] || 0,
    allocated: allocated[duration] || 0,
    remaining: (capacity.counts[duration] || 0) - (allocated[duration] || 0),
  })).sort((a, b) => a.duration - b.duration);
}

function unionMinutes(windows: { start: number; end: number }[]) {
  const sorted = [...windows].sort((a, b) => a.start - b.start || a.end - b.end);
  let total = 0, start = -1, end = -1;
  for (const window of sorted) {
    if (window.start > end) { if (end > start) total += end - start; start = window.start; end = window.end; }
    else end = Math.max(end, window.end);
  }
  return total + (end > start ? end - start : 0);
}
function overlapMinutes(a: { start: number; end: number }[], b: { start: number; end: number }[]) {
  const intersections: { start: number; end: number }[] = [];
  for (const left of a) for (const right of b) {
    const start = Math.max(left.start, right.start), end = Math.min(left.end, right.end);
    if (end > start) intersections.push({ start, end });
  }
  return unionMinutes(intersections);
}
export function teacherCapacity(profile: TeacherProfile, teachingMinutes = 0, dutyMinutes = 0) {
  const physical = profile.availability.reduce((sum, day) => sum + unionMinutes(day.windows), 0);
  const protectedMinutes = profile.protectedBreaks.reduce((sum, day) => {
    const availability = profile.availability.find((candidate) => candidate.weekday === day.weekday)?.windows || [];
    return sum + overlapMinutes(day.windows, availability);
  }, 0);
  const released = Math.min(profile.reserveMinutes, profile.reserveReleases.reduce((sum, row) => sum + row.minutes, 0));
  const retainedReserve = profile.reserveMinutes - released;
  const usable = Math.max(0, physical - protectedMinutes - retainedReserve);
  const workload = teachingMinutes + dutyMinutes;
  const contractOccupancy = profile.contractedMinutes ? workload / profile.contractedMinutes * 100 : null;
  const totalTimeOccupancy = profile.contractedMinutes ? (workload + protectedMinutes + retainedReserve) / profile.contractedMinutes * 100 : null;
  const issues: { severity: "error" | "warning"; code: string; message: string }[] = [];
  if (workload > usable) issues.push({ severity: "error", code: "PHYSICAL_CAPACITY_EXCEEDED", message: `Workload exceeds usable physical capacity by ${workload - usable} minutes.` });
  if (teachingMinutes > profile.teachingLimitMinutes) issues.push({ severity: "warning", code: "TEACHING_LIMIT_EXCEEDED", message: `Teaching exceeds the configured limit by ${teachingMinutes - profile.teachingLimitMinutes} minutes.` });
  if (totalTimeOccupancy !== null && totalTimeOccupancy > 95) issues.push({ severity: "warning", code: "HIGH_TOTAL_OCCUPANCY", message: `Total time occupancy is ${totalTimeOccupancy.toFixed(2)}%.` });
  if (contractOccupancy !== null && contractOccupancy > 100) issues.push({ severity: "warning", code: "CONTRACT_EXCEEDED", message: `Workload exceeds contracted minutes by ${workload - profile.contractedMinutes} minutes.` });
  return {
    physicalMinutes: physical,
    protectedMinutes,
    retainedReserve,
    releasedReserve: released,
    usableMinutes: usable,
    workloadMinutes: workload,
    remainingUsableMinutes: usable - workload,
    contractOccupancy,
    totalTimeOccupancy,
    teachingLimitExceeded: teachingMinutes > profile.teachingLimitMinutes,
    physicalCapacityExceeded: workload > usable,
    issues,
  };
}

export type WorkloadIssue = {
  key: string;
  factsHash: string;
  code: string;
  severity: "BLOCKER" | "WARNING" | "INFO";
  entityType: "WORKSPACE" | "CLASSROOM" | "OFFERING" | "TEACHER" | "ASSIGNMENT";
  entityId: string;
  message: string;
  suggestion: string;
  link: { tab: "Subject Allocation" | "Teacher Allocation" | "Review & Approval"; entityId?: string };
};

/** Deterministic whole-period split; 7 periods across 3 teachers becomes 3/2/2. */
export function distributeWholePeriods(periods: number, teacherIds: string[]) {
  if (!Number.isInteger(periods) || periods < 1 || !teacherIds.length) return [];
  const base = Math.floor(periods / teacherIds.length), extra = periods % teacherIds.length;
  return teacherIds.map((teacherId, index) => ({ teacherId, periods: base + (index < extra ? 1 : 0) })).filter((row) => row.periods > 0);
}

export function assignmentCoverage(assignment: TeachingAssignment) {
  if (assignment.mode === "CO_TEACH") return Math.max(0, ...assignment.participants.map((row) => row.periods));
  return assignment.participants.reduce((sum, row) => sum + row.periods, 0);
}

export function teacherLoads(config: WorkloadConfig) {
  const teaching = new Map<string, number>(), duties = new Map<string, number>();
  for (const assignment of config.assignments) for (const participant of assignment.participants)
    teaching.set(participant.teacherId, (teaching.get(participant.teacherId) || 0) + participant.periods * assignment.duration);
  for (const duty of config.duties) duties.set(duty.teacherId, (duties.get(duty.teacherId) || 0) + duty.weeklyMinutes);
  return config.teacherProfiles.map((profile) => {
    const teachingMinutes = teaching.get(profile.teacherId) || 0, dutyMinutes = duties.get(profile.teacherId) || 0;
    return { teacherId: profile.teacherId, teachingMinutes, dutyMinutes, ...teacherCapacity(profile, teachingMinutes, dutyMinutes) };
  });
}

const issueHash = (parts: unknown[]) => parts.map((part) => typeof part === "string" ? part : JSON.stringify(part)).join("|");
function issue(code: string, severity: WorkloadIssue["severity"], entityType: WorkloadIssue["entityType"], entityId: string, message: string, suggestion: string, tab: WorkloadIssue["link"]["tab"], facts: unknown[] = []): WorkloadIssue {
  const key = `${code}:${entityType}:${entityId}`;
  return { key, factsHash: issueHash([key, ...facts]), code, severity, entityType, entityId, message, suggestion, link: { tab, entityId } };
}

/** Local, deterministic checks. Server review adds shared-school and contract-state checks. */
export function reviewWorkloadConfig(config: WorkloadConfig, options: {
  validClassroomIds?: Set<string>;
  offeringContext?: Record<string, { boardId?: string; gradeId?: string }>;
  annualDifferences?: Record<string, number>;
  exceptionalGapOfferingIds?: Set<string>;
} = {}) {
  const issues: WorkloadIssue[] = [];
  const assignments = new Map(config.assignments.map((row) => [`${row.offeringId}:${row.duration}`, row]));
  for (const offering of config.offerings) {
    if (options.validClassroomIds && !options.validClassroomIds.has(offering.classroomId))
      issues.push(issue("STRUCTURE_CLASSROOM_INCOMPATIBLE", "BLOCKER", "OFFERING", offering.id, `${offering.subjectName} references a classroom that is unavailable in the source Structure revision.`, "Rebase the draft and reconcile this offering.", "Subject Allocation", [offering.classroomId]));
    for (const demand of offering.demands) {
      const assignment = assignments.get(`${offering.id}:${demand.duration}`);
      if (!assignment)
        issues.push(issue("TEACHER_COVERAGE_MISSING", "BLOCKER", "OFFERING", offering.id, `${offering.subjectName} has ${demand.count} × ${demand.duration}-minute periods without a teacher assignment.`, "Assign one or more eligible teachers for this duration.", "Teacher Allocation", [demand.duration, demand.count]));
      else {
        const coverage = assignmentCoverage(assignment);
        if (coverage !== demand.count || assignment.demandSnapshot !== demand.count)
          issues.push(issue("TEACHER_COVERAGE_MISMATCH", "BLOCKER", "ASSIGNMENT", assignment.id, `${offering.subjectName} requires ${demand.count} × ${demand.duration}-minute periods but the saved assignment covers ${coverage}.`, "Manually reconcile the whole-period distribution; assignments are never redistributed automatically.", "Teacher Allocation", [demand.count, assignment.demandSnapshot, assignment.participants]));
        if (assignment.mode === "CO_TEACH" && assignment.participants.some((row) => row.periods !== demand.count))
          issues.push(issue("TEAM_TEACHING_INCOMPLETE", "BLOCKER", "ASSIGNMENT", assignment.id, "Every co-teacher must cover the complete demand for simultaneous teaching.", "Set each co-teacher's whole-period count to the subject demand.", "Teacher Allocation", [demand.count, assignment.participants]));
        const context = options.offeringContext?.[offering.id] || {};
        for (const participant of assignment.participants) {
          const profile = config.teacherProfiles.find((row) => row.teacherId === participant.teacherId);
          if (!profile) continue;
          const eligible = (!profile.eligibility.subjectIds.length || profile.eligibility.subjectIds.includes(offering.subjectId))
            && (!profile.eligibility.boardIds.length || !context.boardId || profile.eligibility.boardIds.includes(context.boardId))
            && (!profile.eligibility.gradeIds.length || !context.gradeId || profile.eligibility.gradeIds.includes(context.gradeId));
          if (!eligible) issues.push(issue("TEACHER_ELIGIBILITY_MISMATCH", profile.eligibility.mandatory ? "BLOCKER" : "WARNING", "ASSIGNMENT", assignment.id, `An assigned teacher does not match the configured eligibility for ${offering.subjectName}.`, profile.eligibility.mandatory ? "Choose an eligible teacher or update the mandatory eligibility profile." : "Confirm the assignment or update the advisory eligibility profile.", "Teacher Allocation", [participant.teacherId, profile.eligibility, offering.subjectId, context]));
        }
      }
    }
    for (const exceptional of offering.exceptionalWeeks) for (const demand of exceptional.demands) {
      const assignment = assignments.get(`${offering.id}:${demand.duration}`), coverage = assignment ? assignmentCoverage(assignment) : 0;
      if (coverage !== demand.count) issues.push(issue("EXCEPTIONAL_WEEK_TEACHER_GAP", "BLOCKER", "OFFERING", offering.id, `${offering.subjectName} has ${demand.count} × ${demand.duration}-minute periods in week ${exceptional.weekStart}, but the retained teacher assignment covers ${coverage}.`, "Manually reconcile the exceptional-week teacher coverage.", "Teacher Allocation", [exceptional.weekStart, demand.duration, demand.count, coverage]));
    }
    const annual = options.annualDifferences?.[offering.id];
    if (annual !== undefined && annual !== 0) issues.push(issue(annual < 0 ? "ANNUAL_HOURS_SHORTAGE" : "ANNUAL_HOURS_EXCESS", "WARNING", "OFFERING", offering.id, `${offering.subjectName} has an annual instructional ${annual < 0 ? "shortage" : "excess"} of ${Math.abs(annual / 60).toFixed(1)} hours.`, "Review the subject demand or explicitly acknowledge the annual variance.", "Subject Allocation", [annual]));
    if (options.exceptionalGapOfferingIds?.has(offering.id)) issues.push(issue("EXCEPTIONAL_WEEK_GAP", "BLOCKER", "OFFERING", offering.id, `${offering.subjectName} has an exceptional-week demand that cannot be covered by the effective Structure capacity.`, "Correct the exceptional week or its source Structure schedule.", "Subject Allocation", [offering.exceptionalWeeks]));
  }
  for (const assignment of config.assignments) {
    const offering = config.offerings.find((row) => row.id === assignment.offeringId);
    if (!offering?.demands.some((row) => row.duration === assignment.duration))
      issues.push(issue("ORPHANED_ASSIGNMENT", "BLOCKER", "ASSIGNMENT", assignment.id, "This assignment no longer matches a subject duration requirement.", "Remove or manually reconcile the preserved assignment.", "Teacher Allocation", [assignment.offeringId, assignment.duration]));
  }
  for (const load of teacherLoads(config)) {
    for (const capacityIssue of load.issues) issues.push(issue(capacityIssue.code, capacityIssue.severity === "error" ? "BLOCKER" : "WARNING", "TEACHER", load.teacherId, capacityIssue.message, "Review teaching, duties, availability, protected breaks, or explicitly confirmed reserve release.", "Teacher Allocation", [load.teachingMinutes, load.dutyMinutes, load.usableMinutes, load.retainedReserve]));
  }
  for (const row of config.reconciliation) issues.push(issue("MANUAL_RECONCILIATION_REQUIRED", "BLOCKER", row.entityType === "OFFERING" ? "OFFERING" : "ASSIGNMENT", row.entityId, row.reason, "Open the affected record and resolve the preserved incompatibility.", row.entityType === "OFFERING" ? "Subject Allocation" : "Teacher Allocation", [row.reason]));
  if (!config.offerings.length) issues.push(issue("SUBJECT_ALLOCATION_EMPTY", "BLOCKER", "WORKSPACE", "workspace", "No classroom subject demand has been allocated.", "Complete Subject Allocation before approval.", "Subject Allocation"));
  return issues.sort((a, b) => ({ BLOCKER: 0, WARNING: 1, INFO: 2 }[a.severity] - { BLOCKER: 0, WARNING: 1, INFO: 2 }[b.severity]) || a.code.localeCompare(b.code) || a.entityId.localeCompare(b.entityId));
}
