import { describe, expect, it } from "vitest";
import type { Config } from "../packages/domain/src";
import {
  classroomCapacity,
  assignmentCoverage,
  distributeWholePeriods,
  durationBalance,
  offeringProjection,
  reviewWorkloadConfig,
  teacherCapacity,
  teacherLoads,
  workloadConfigSchema,
  type TeacherProfile,
  type WorkloadOffering,
} from "../packages/domain/src/workload";

const classroomId = "00000000-0000-4000-8000-000000000001";
const boardId = "00000000-0000-4000-8000-000000000002";
const gradeId = "00000000-0000-4000-8000-000000000003";
const subjectId = "00000000-0000-4000-8000-000000000004";
const slots = Array.from({ length: 7 }, (_, index) => ({
  id: `00000000-0000-4000-8000-${String(index + 10).padStart(12, "0")}`,
  name: `Period ${index + 1}`,
  kind: "period" as const,
  start: 480 + index * 40,
  end: 520 + index * 40,
}));
const structure: Config = { boards: [{
  id: boardId, name: "CBSE", nonWorkingDays: [0, 6], sections: [],
  grades: [{ id: gradeId, name: "Grade 5", active: true, sectionId: null, classrooms: [{ id: classroomId, name: "5A", active: true }] }],
  schedules: [{ id: "00000000-0000-4000-8000-000000000099", name: "Standard", arrival: 480, dispersal: 760, target: { scope: "board", ids: [] }, rule: { type: "default", weekdays: [], intervalWeeks: 1 }, slots }],
  events: [],
}] };
const offering: WorkloadOffering = {
  id: "00000000-0000-4000-8000-000000000005", classroomId, subjectId, subjectName: "Mathematics", subjectCode: "MATH",
  classification: "COMPULSORY", electivePool: "", sequentialElective: false, requiredAnnualMinutes: 280,
  demands: [{ duration: 40, count: 7 }],
  exceptionalWeeks: [],
};

describe("workload subject capacity", () => {
  it("computes 35 × 40 minutes as a 1,400-minute standard week", () => {
    const capacity = classroomCapacity(structure, classroomId, "2026-01-05", "2026-01-11");
    expect(capacity.standard.counts["40"]).toBe(35);
    expect(capacity.standard.minutes).toBe(1400);
    expect(capacity.standard.pattern?.["1"]).toEqual([40, 40, 40, 40, 40, 40, 40]);
  });
  it("balances every duration independently and keeps negative remaining demand", () => {
    expect(durationBalance([{ ...offering, demands: [{ duration: 40, count: 36 }, { duration: 30, count: 2 }] }], { counts: { "40": 35 }, minutes: 1400 })).toEqual([
      { duration: 30, capacity: 0, allocated: 2, remaining: -2 },
      { duration: 40, capacity: 35, allocated: 36, remaining: -1 },
    ]);
  });
  it("projects calendar-aware annual minutes and avoids division by zero", () => {
    const capacity = classroomCapacity(structure, classroomId, "2026-01-05", "2026-01-11");
    expect(offeringProjection(offering, capacity)).toMatchObject({ projectedMinutes: 280, difference: 0, fulfilment: 100, estimated: true, issues: [] });
    expect(offeringProjection({ ...offering, exceptionalWeeks: [{ weekStart: "2026-01-05", demands: [{ duration: 40, count: 5 }] }] }, capacity).projectedMinutes).toBe(200);
    expect(offeringProjection({ ...offering, demands: [{ duration: 55, count: 2 }] }, capacity).issues[0]).toMatch(/No standard/);
  });
  it("rejects duplicate classroom-subject offerings", () => {
    expect(() => workloadConfigSchema.parse({ offerings: [offering, { ...offering, id: "00000000-0000-4000-8000-000000000006" }], teacherProfiles: [], teacherDefaults: [] })).toThrow(/only once/);
  });
});

describe("teacher registry capacity mathematics", () => {
  const profile: TeacherProfile = {
    teacherId: "00000000-0000-4000-8000-000000000010", employment: "FULL_TIME",
    availability: [1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, windows: [{ start: 480, end: 900 }] })),
    contractedMinutes: 42 * 60, teachingLimitMinutes: 28 * 60, reserveMinutes: 4 * 60,
    protectedBreaks: [], inheritance: { defaultId: null, overridden: true }, reserveReleases: [],
    eligibility: { mandatory: false, subjectIds: [], boardIds: [], gradeIds: [] },
  };
  it("matches the 42h / 28h teaching / 6h duties / 4h reserve example", () => {
    const result = teacherCapacity(profile, 28 * 60, 6 * 60);
    expect(result.physicalMinutes).toBe(42 * 60);
    expect(result.contractOccupancy).toBeCloseTo(80.952, 2);
    expect(result.totalTimeOccupancy).toBeCloseTo(90.476, 2);
    expect(result.remainingUsableMinutes).toBe(4 * 60);
  });
  it("unions overlapping physical windows and subtracts protected overlap once", () => {
    const result = teacherCapacity({ ...profile, availability: [{ weekday: 1, windows: [{ start: 480, end: 720 }, { start: 600, end: 840 }] }], protectedBreaks: [{ weekday: 1, windows: [{ start: 700, end: 760 }] }], reserveMinutes: 0 });
    expect(result.physicalMinutes).toBe(360);
    expect(result.protectedMinutes).toBe(60);
    expect(result.usableMinutes).toBe(300);
  });
  it("reports N/A occupancy for zero contract and audits reserve release in the snapshot", () => {
    const result = teacherCapacity({ ...profile, contractedMinutes: 0, reserveReleases: [{ minutes: 60, reason: "Approved examination coverage" }] });
    expect(result.contractOccupancy).toBeNull();
    expect(result.releasedReserve).toBe(60);
    expect(result.retainedReserve).toBe(180);
  });
});

describe("teacher allocation and approval mathematics", () => {
  const teacherA = "00000000-0000-4000-8000-000000000010";
  const teacherB = "00000000-0000-4000-8000-000000000011";
  const teacherC = "00000000-0000-4000-8000-000000000012";
  const profile = (teacherId: string): TeacherProfile => ({ teacherId, employment: "FULL_TIME", availability: [1, 2, 3, 4, 5].map((weekday) => ({ weekday, windows: [{ start: 480, end: 960 }] })), contractedMinutes: 2400, teachingLimitMinutes: 1800, reserveMinutes: 0, protectedBreaks: [], inheritance: { defaultId: null, overridden: true }, reserveReleases: [], eligibility: { mandatory: false, subjectIds: [], boardIds: [], gradeIds: [] } });
  it("distributes seven indivisible periods as 3/2/2", () => {
    expect(distributeWholePeriods(7, [teacherA, teacherB, teacherC]).map((row) => row.periods)).toEqual([3, 2, 2]);
  });
  it("counts co-teaching demand once while charging every participant", () => {
    const assignment = { id: "00000000-0000-4000-8000-000000000020", offeringId: offering.id, duration: 40, mode: "CO_TEACH" as const, demandSnapshot: 7, reconciliationNote: "", participants: [{ teacherId: teacherA, periods: 7 }, { teacherId: teacherB, periods: 7 }] };
    expect(assignmentCoverage(assignment)).toBe(7);
    const config = workloadConfigSchema.parse({ offerings: [offering], teacherProfiles: [profile(teacherA), profile(teacherB)], assignments: [assignment], duties: [], teacherDefaults: [] });
    expect(teacherLoads(config).map((row) => row.teachingMinutes)).toEqual([280, 280]);
    expect(reviewWorkloadConfig(config).filter((row) => row.code.includes("COVERAGE") || row.code.includes("TEAM_TEACHING"))).toEqual([]);
  });
  it("preserves and blocks mismatched assignments after subject demand changes", () => {
    const config = workloadConfigSchema.parse({ offerings: [{ ...offering, demands: [{ duration: 40, count: 8 }] }], teacherProfiles: [profile(teacherA), profile(teacherB), profile(teacherC)], teacherDefaults: [], assignments: [{ id: "00000000-0000-4000-8000-000000000021", offeringId: offering.id, duration: 40, mode: "SPLIT", demandSnapshot: 7, reconciliationNote: "", participants: distributeWholePeriods(7, [teacherA, teacherB, teacherC]) }], duties: [] });
    expect(reviewWorkloadConfig(config).find((row) => row.code === "TEACHER_COVERAGE_MISMATCH")?.severity).toBe("BLOCKER");
  });
  it("requires exact duration coverage and detects missing teachers", () => {
    const config = workloadConfigSchema.parse({ offerings: [offering], teacherProfiles: [profile(teacherA)], teacherDefaults: [] });
    expect(reviewWorkloadConfig(config).find((row) => row.code === "TEACHER_COVERAGE_MISSING")?.factsHash).toContain("40");
  });
  it("validates combined shared-teacher commitments against one physical capacity", () => {
    const shared = profile(teacherA), localTeaching = 1400, approvedOtherSchoolTeaching = 1100;
    const combined = teacherCapacity(shared, localTeaching + approvedOtherSchoolTeaching, 0);
    expect(combined.physicalCapacityExceeded).toBe(true);
    expect(combined.remainingUsableMinutes).toBe(-100);
  });
  it("changes warning facts when eligibility changes so acknowledgements become stale", () => {
    const assignment = { id: "00000000-0000-4000-8000-000000000022", offeringId: offering.id, duration: 40, mode: "SINGLE" as const, demandSnapshot: 7, reconciliationNote: "", participants: [{ teacherId: teacherA, periods: 7 }] };
    const advisory = { ...profile(teacherA), eligibility: { mandatory: false, subjectIds: ["00000000-0000-4000-8000-000000000099"], boardIds: [], gradeIds: [] } };
    const first = workloadConfigSchema.parse({ offerings: [offering], teacherProfiles: [advisory], teacherDefaults: [], assignments: [assignment] });
    const firstIssue = reviewWorkloadConfig(first).find((row) => row.code === "TEACHER_ELIGIBILITY_MISMATCH")!;
    const changed = workloadConfigSchema.parse({ ...first, teacherProfiles: [{ ...advisory, eligibility: { ...advisory.eligibility, boardIds: [boardId] } }] });
    expect(reviewWorkloadConfig(changed).find((row) => row.code === "TEACHER_ELIGIBILITY_MISMATCH")?.factsHash).not.toBe(firstIssue.factsHash);
  });
});
