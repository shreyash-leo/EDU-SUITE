"use client";
import { useEffect, useMemo, useState } from "react";
import { ArrowLeft, BookOpen, Plus, Save, Search, Users } from "lucide-react";
import { api, label, type RecordData } from "../../lib/api";
import { useNavigationGuard } from "../../lib/navigation";
import { Badge, Button, Empty, PageHead } from "../../components/ui";
import { operationalYear } from "../../../../packages/domain/src/portal";
import { distributeWholePeriods, durationBalance, teacherCapacity, teacherLoads, type TeacherProfile, type WorkloadConfig } from "../../../../packages/domain/src/workload";

const weekdays = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const minutes = (value: string) => { const [hour, minute] = value.split(":").map(Number); return hour * 60 + minute; };
const defaultProfile = (teacherId: string, defaultId: string | null = null): TeacherProfile => ({
  teacherId,
  employment: "FULL_TIME",
  availability: [1, 2, 3, 4, 5].map((weekday) => ({ weekday, windows: [{ start: 480, end: 960 }] })),
  contractedMinutes: 2520,
  teachingLimitMinutes: 1680,
  reserveMinutes: 240,
  protectedBreaks: [1, 2, 3, 4, 5].map((weekday) => ({ weekday, windows: [{ start: 780, end: 810 }] })),
  inheritance: { defaultId, overridden: !defaultId },
  reserveReleases: [],
  eligibility: { mandatory: false, subjectIds: [], boardIds: [], gradeIds: [] },
});

export function WorkloadWorkspace({ institution, initialYear, onBack, notify }: {
  institution: RecordData;
  initialYear?: string;
  onBack: () => void;
  notify: (message: string) => void;
}) {
  const [years, setYears] = useState<RecordData[]>([]), [yearId, setYearId] = useState(initialYear || "");
  const [data, setData] = useState<RecordData | null>(null), [loading, setLoading] = useState(true), [error, setError] = useState("");
  const [tab, setTab] = useState("Subject Allocation"), [config, setConfig] = useState<WorkloadConfig>({ offerings: [], teacherProfiles: [], teacherDefaults: [], assignments: [], duties: [], warningAcknowledgements: [], reconciliation: [] });
  const [lock, setLock] = useState(0), [dirty, setDirty] = useState(false), [saving, setSaving] = useState(false);
  const [boardId, setBoardId] = useState(""), [selectedRooms, setSelectedRooms] = useState<string[]>([]), [capacity, setCapacity] = useState<Record<string, RecordData>>({});
  const [subjectId, setSubjectId] = useState(""), [subjectName, setSubjectName] = useState(""), [subjectCode, setSubjectCode] = useState("");
  const [duration, setDuration] = useState(40), [periods, setPeriods] = useState(0), [requiredHours, setRequiredHours] = useState(0), [classification, setClassification] = useState("COMPULSORY");
  const [electivePool, setElectivePool] = useState(""), [sequentialElective, setSequentialElective] = useState(false);
  const [teacherSearch, setTeacherSearch] = useState(""), [teacherName, setTeacherName] = useState(""), [employeeId, setEmployeeId] = useState(""), [designation, setDesignation] = useState(""), [qualification, setQualification] = useState(""), [teacherEmail, setTeacherEmail] = useState("");
  const [selectedTeacher, setSelectedTeacher] = useState("");
  const [targetIssues, setTargetIssues] = useState<RecordData[]>([]);
  const [assignmentKey, setAssignmentKey] = useState(""), [assignmentMode, setAssignmentMode] = useState<"SINGLE" | "SPLIT" | "CO_TEACH">("SINGLE"), [assignmentTeachers, setAssignmentTeachers] = useState<string[]>([]);
  const [dutyTitle, setDutyTitle] = useState(""), [dutyMinutes, setDutyMinutes] = useState(0), [dutyScope, setDutyScope] = useState<"ORGANIZATION" | "SCHOOL" | "BOARD">("SCHOOL");
  const [review, setReview] = useState<RecordData | null>(null), [ackReasons, setAckReasons] = useState<Record<string, string>>({}), [reviewing, setReviewing] = useState(false);
  const [copySourceYearId, setCopySourceYearId] = useState("");

  async function load(target = yearId) {
    if (!target) return;
    setLoading(true); setError("");
    try {
      const result = await api(`/workload/years/${target}`);
      setData(result); setConfig({ teacherDefaults: [], assignments: [], duties: [], warningAcknowledgements: [], reconciliation: [], ...result.config }); setLock(result.revision?.lock || 0); setDirty(false); setReview(null);
      const firstBoard = result.boards?.[0]?.id || ""; setBoardId((current) => result.boards?.some((row: RecordData) => row.id === current) ? current : firstBoard);
    } catch (failure) { setError((failure as Error).message); }
    finally { setLoading(false); }
  }
  useEffect(() => { void api(`/institutions/${institution.id}/years`).then((rows) => { setYears(rows); const selected = operationalYear(rows, initialYear)?.id || rows[0]?.id || ""; setYearId(selected); if (selected) void load(selected); else setLoading(false); }).catch((failure) => { setError(failure.message); setLoading(false); }); }, [institution.id]);
  useEffect(() => { if (yearId && data?.year?.id !== yearId) void load(yearId); }, [yearId]);
  const board = data?.boards?.find((row: RecordData) => row.id === boardId);
  const rooms = useMemo(() => (board?.grades || []).flatMap((grade: RecordData) => grade.classrooms.map((room: RecordData) => ({ ...room, gradeName: grade.name, sectionId: grade.sectionId }))), [board]);
  const selected = rooms.filter((room: RecordData) => selectedRooms.includes(room.id));
  const teacher = data?.teachers?.find((row: RecordData) => row.id === selectedTeacher);
  const profile = config.teacherProfiles.find((row) => row.teacherId === selectedTeacher);
  const update = (next: WorkloadConfig) => { if (data?.readOnly) return; setConfig(next); setDirty(true); };
  async function loadRevision(revisionId?: string) {
    setLoading(true); setError("");
    try { const result = await api(`/workload/years/${yearId}${revisionId ? `?revisionId=${revisionId}` : ""}`); setData(result); setConfig({ teacherDefaults: [], assignments: [], duties: [], warningAcknowledgements: [], reconciliation: [], ...result.config }); setLock(result.revision?.lock || 0); setDirty(false); }
    catch (failure) { setError((failure as Error).message); }
    finally { setLoading(false); }
  }
  async function save() {
    if (!data?.revision || !dirty) return;
    setSaving(true); setError("");
    try { if (data.readOnly) throw Error("Historical workload revisions are read-only"); const result = await api(`/workload/years/${yearId}/config`, "PUT", { revisionId: data.revision.id, lock, config }); setLock(result.lock); setDirty(false); notify("Workload draft saved."); }
    catch (failure) { setError((failure as Error).message); }
    finally { setSaving(false); }
  }
  useNavigationGuard({ label: "Workload Management draft", isDirty: () => dirty, save, discard: () => setDirty(false) });
  async function start() { try { await api(`/workload/years/${yearId}/draft`, "POST", {}); await load(); notify("Workload draft created from the published Structure revision."); } catch (failure) { setError((failure as Error).message); } }
  async function inspectCapacity(ids = selectedRooms) {
    try {
      const rows = await Promise.all(ids.map(async (id) => [id, await api(`/workload/years/${yearId}/capacity?classroomId=${id}`)] as const));
      const result = Object.fromEntries(rows); setCapacity((current) => ({ ...current, ...result }));
      const signatures = new Set(rows.map(([, row]) => JSON.stringify(row.capacity.standard.pattern || {})));
      if (signatures.size > 1) throw Error("Selected classrooms have incompatible ordered duration/count patterns. Allocate them separately.");
      return result;
    } catch (failure) { setError((failure as Error).message); return null; }
  }
  async function addSubject() {
    if (!subjectName.trim()) return setError("Enter a subject name");
    try {
      let record: RecordData;
      try { record = await api(`/institutions/${institution.id}/workload-subjects`, "POST", { name: subjectName, code: subjectCode, active: true }); }
      catch (failure) {
        if (!(failure as Error).message.includes("Confirm duplicate") || !window.confirm("A similar subject exists. Create a deliberate duplicate anyway?")) throw failure;
        record = await api(`/institutions/${institution.id}/workload-subjects`, "POST", { name: subjectName, code: subjectCode, active: true, confirmDuplicate: true });
      }
      await load(); setSubjectId(record.id); setSubjectName(""); setSubjectCode(""); notify("Subject added to the school catalogue.");
    } catch (failure) { setError((failure as Error).message); }
  }
  async function editSubject(record: RecordData) {
    const name = window.prompt("Subject name", record.name); if (!name) return;
    const code = window.prompt("Optional subject code", record.code || ""); if (code === null) return;
    try { await api(`/institutions/${institution.id}/workload-subjects/${record.id}`, "PUT", { name, code, active: record.active }); await load(); notify("Subject updated; existing workload snapshots retain their saved subject facts."); }
    catch (failure) { setError((failure as Error).message); }
  }
  function resetTargets() {
    const impacted = config.offerings.filter((row) => selectedRooms.includes(row.classroomId));
    if (!impacted.length) return;
    if (!window.confirm(`Reset ${impacted.length} explicit offering${impacted.length === 1 ? "" : "s"} for the selected classrooms? Teacher references in later phases would require reconciliation.`)) return;
    update({ ...config, offerings: config.offerings.filter((row) => !selectedRooms.includes(row.classroomId)) });
  }
  function editOffering(row: WorkloadConfig["offerings"][number]) {
    const first = row.demands[0] || { duration: 40, count: 0 };
    const nextDuration = Number(window.prompt("Period duration in minutes", String(first.duration))); if (!Number.isInteger(nextDuration) || nextDuration <= 0) return;
    const nextCount = Number(window.prompt("Periods per standard week", String(first.count))); if (!Number.isInteger(nextCount) || nextCount < 0) return;
    const annualHours = Number(window.prompt("Required annual hours", String(row.requiredAnnualMinutes / 60))); if (!Number.isFinite(annualHours) || annualHours < 0) return;
    update({ ...config, offerings: config.offerings.map((candidate) => candidate.id === row.id ? { ...candidate, demands: [{ duration: nextDuration, count: nextCount }], requiredAnnualMinutes: Math.round(annualHours * 60) } : candidate) });
  }
  function addExceptionalWeek(row: WorkloadConfig["offerings"][number]) {
    const weekStart = window.prompt("Monday week start (YYYY-MM-DD)"); if (!weekStart || !/^\d{4}-\d{2}-\d{2}$/.test(weekStart)) return;
    const nextDuration = Number(window.prompt("Exceptional period duration", String(row.demands[0]?.duration || 40))); if (!Number.isInteger(nextDuration) || nextDuration <= 0) return;
    const count = Number(window.prompt("Exceptional period count", "0")); if (!Number.isInteger(count) || count < 0) return;
    const exception = { weekStart, demands: [{ duration: nextDuration, count }] };
    update({ ...config, offerings: config.offerings.map((candidate) => candidate.id === row.id ? { ...candidate, exceptionalWeeks: [...candidate.exceptionalWeeks.filter((item) => item.weekStart !== weekStart), exception] } : candidate) });
  }
  async function allocate() {
    if (!data?.revision || !subjectId || !selectedRooms.length) return setError("Select a subject and at least one classroom");
    if (!await inspectCapacity()) return;
    const subject = data.subjects.find((row: RecordData) => row.id === subjectId);
    const incoming = selectedRooms.map((classroomId) => ({ id: crypto.randomUUID(), classroomId, subjectId, subjectName: subject.name, subjectCode: subject.code, classification: classification as "COMPULSORY" | "ELECTIVE", electivePool: classification === "ELECTIVE" ? electivePool : "", sequentialElective: classification === "ELECTIVE" && sequentialElective, requiredAnnualMinutes: Math.round(requiredHours * 60), demands: [{ duration, count: periods }], exceptionalWeeks: [] }));
    const conflicts = config.offerings.filter((row) => selectedRooms.includes(row.classroomId) && row.subjectId === subjectId);
    if (conflicts.length && !window.confirm(`Overwrite ${conflicts.length} existing classroom allocation${conflicts.length === 1 ? "" : "s"}?`)) return;
    update({ ...config, offerings: [...config.offerings.filter((row) => !conflicts.some((old) => old.id === row.id)), ...incoming] });
    notify(`Allocation copied independently to ${incoming.length} classroom${incoming.length === 1 ? "" : "s"}.`);
  }
  async function validateTargets() {
    if (!selectedRooms.length) return setError("Select at least one classroom to validate");
    try { const result = await api(`/workload/years/${yearId}/validate-targets`, "POST", { config, classroomIds: selectedRooms }); setTargetIssues(result.issues); if (result.ok) notify("Selected classroom demand is complete for every period duration."); }
    catch (failure) { setError((failure as Error).message); }
  }
  async function addTeacher() {
    if (!teacherName.trim() || !employeeId.trim()) return setError("Teacher name and employee ID are required");
    try {
      const record = await api("/workload/teachers", "POST", { employeeId, name: teacherName, designation, qualification, email: teacherEmail, active: true, associations: [{ institutionId: institution.id, boardIds: boardId ? [boardId] : [], campusLabel: institution.name }] });
      await load(); setSelectedTeacher(record.id); setTeacherName(""); setEmployeeId(""); setDesignation(""); setQualification(""); setTeacherEmail(""); notify("Teacher added to the organization registry.");
    } catch (failure) { setError((failure as Error).message); }
  }
  async function linkTeacher(record: RecordData) {
    const associations = record.associations.map((row: RecordData) => ({ institutionId: row.institutionId, boardIds: row.boardIds, campusLabel: row.campusLabel }));
    const existing = associations.find((row: RecordData) => row.institutionId === institution.id);
    if (existing) existing.boardIds = [...new Set([...existing.boardIds, ...(boardId ? [boardId] : [])])];
    else associations.push({ institutionId: institution.id, boardIds: boardId ? [boardId] : [], campusLabel: institution.name });
    try { await api(`/workload/teachers/${record.id}`, "PUT", { employeeId: record.employeeId, name: record.name, designation: record.designation, qualification: record.qualification, email: record.email, active: record.active, associations }); await load(); notify("Teacher linked to this school and board."); }
    catch (failure) { setError((failure as Error).message); }
  }
  async function setTeacherActive(record: RecordData, active: boolean) {
    const associations = record.associations.map((row: RecordData) => ({ institutionId: row.institutionId, boardIds: row.boardIds, campusLabel: row.campusLabel }));
    try { await api(`/workload/teachers/${record.id}`, "PUT", { employeeId: record.employeeId, name: record.name, designation: record.designation, qualification: record.qualification, email: record.email, active, associations }); await load(); notify(active ? "Teacher reactivated." : "Teacher deactivated; historical workload snapshots were preserved."); }
    catch (failure) { setError((failure as Error).message); }
  }
  function ensureProfile() {
    if (!selectedTeacher || profile) return;
    const inheritedDefault = config.teacherDefaults.find((row) => row.scope === "BOARD" && row.boardId === boardId) || config.teacherDefaults.find((row) => row.scope === "SCHOOL");
    const next = inheritedDefault ? { ...defaultProfile(selectedTeacher, inheritedDefault.id), availability: inheritedDefault.availability, contractedMinutes: inheritedDefault.contractedMinutes, teachingLimitMinutes: inheritedDefault.teachingLimitMinutes, reserveMinutes: inheritedDefault.reserveMinutes, protectedBreaks: inheritedDefault.protectedBreaks, inheritance: { defaultId: inheritedDefault.id, overridden: false } } : defaultProfile(selectedTeacher);
    update({ ...config, teacherProfiles: [...config.teacherProfiles, next] });
  }
  function createDefault(scope: "SCHOOL" | "BOARD") {
    const existing = config.teacherDefaults.find((row) => row.scope === scope && (scope === "SCHOOL" || row.boardId === boardId));
    const base = defaultProfile(crypto.randomUUID());
    const hours = (title: string, value: number) => { const answer = window.prompt(title, String(value / 60)); return answer === null ? value : Math.max(0, Math.round(Number(answer) * 60)); };
    const source = existing || base;
    const sourceWindow = source.availability[0]?.windows[0] || { start: 480, end: 960 };
    const arrival = window.prompt("Default arrival (HH:MM)", `${String(Math.floor(sourceWindow.start / 60)).padStart(2, "0")}:${String(sourceWindow.start % 60).padStart(2, "0")}`);
    const departure = window.prompt("Default departure (HH:MM)", `${String(Math.floor(sourceWindow.end / 60)).padStart(2, "0")}:${String(sourceWindow.end % 60).padStart(2, "0")}`);
    const start = arrival ? minutes(arrival) : sourceWindow.start, end = departure ? minutes(departure) : sourceWindow.end;
    if (end <= start) return setError("Default departure must be after arrival");
    const next = { id: existing?.id || crypto.randomUUID(), scope, boardId: scope === "BOARD" ? boardId : null, availability: source.availability.map((day) => ({ ...day, windows: [{ start, end }] })), contractedMinutes: hours("Contracted hours per week", source.contractedMinutes), teachingLimitMinutes: hours("Teaching-limit hours per week", source.teachingLimitMinutes), reserveMinutes: hours("Flexible-reserve hours per week", source.reserveMinutes), protectedBreaks: source.protectedBreaks };
    update({ ...config, teacherDefaults: [...config.teacherDefaults.filter((row) => row.id !== existing?.id), next] });
    notify(existing ? `${label(scope)} teacher defaults updated.` : `${label(scope)} teacher defaults created.`);
  }
  function saveAssignment() {
    const [offeringId, durationText] = assignmentKey.split(":"), demand = config.offerings.find((row) => row.id === offeringId)?.demands.find((row) => row.duration === Number(durationText));
    if (!demand) return setError("Select a current subject demand");
    const requiredTeachers = assignmentMode === "SINGLE" ? 1 : 2;
    if (assignmentTeachers.length < requiredTeachers) return setError(`${label(assignmentMode)} requires at least ${requiredTeachers} teacher${requiredTeachers === 1 ? "" : "s"}`);
    const selectedIds = assignmentMode === "SINGLE" ? assignmentTeachers.slice(0, 1) : assignmentTeachers;
    const participants = assignmentMode === "CO_TEACH" ? selectedIds.map((teacherId) => ({ teacherId, periods: demand.count })) : distributeWholePeriods(demand.count, selectedIds);
    if (participants.length !== selectedIds.length) return setError("Whole-period split cannot allocate zero periods to a selected teacher");
    const existing = config.assignments.find((row) => row.offeringId === offeringId && row.duration === demand.duration);
    const next = { id: existing?.id || crypto.randomUUID(), offeringId, duration: demand.duration, mode: assignmentMode, participants, demandSnapshot: demand.count, reconciliationNote: "" };
    update({ ...config, assignments: [...config.assignments.filter((row) => row.id !== existing?.id), next] });
    notify(existing ? "Teacher assignment replaced in the draft." : "Teacher assignment added to the draft.");
  }
  function addDuty() {
    if (!selectedTeacher || !config.teacherProfiles.some((row) => row.teacherId === selectedTeacher)) return setError("Select a teacher with a workload profile");
    if (!dutyTitle.trim() || dutyMinutes < 1) return setError("Enter a duty title and weekly minutes");
    update({ ...config, duties: [...config.duties, { id: crypto.randomUUID(), teacherId: selectedTeacher, title: dutyTitle.trim(), weeklyMinutes: dutyMinutes, scope: dutyScope, boardId: dutyScope === "BOARD" ? boardId : null }] });
    setDutyTitle(""); setDutyMinutes(0); notify("Non-teaching duty added.");
  }
  async function runReview() {
    if (dirty) return setError("Save the draft before running the server review");
    setReviewing(true); setError("");
    try { setReview(await api(`/workload/years/${yearId}/review${data?.readOnly ? `?revisionId=${data.revision.id}` : ""}`)); }
    catch (failure) { setError((failure as Error).message); }
    finally { setReviewing(false); }
  }
  async function acknowledge(issue: RecordData) {
    const reason = ackReasons[issue.key]?.trim() || "";
    if (reason.length < 5) return setError("Enter an acknowledgement reason of at least five characters");
    try { const result = await api(`/workload/years/${yearId}/acknowledge-warning`, "POST", { revisionId: data!.revision.id, lock, issueKey: issue.key, reason }); setLock(result.lock); await loadRevision(); await runReview(); notify("Current warning facts acknowledged."); }
    catch (failure) { setError((failure as Error).message); }
  }
  async function approve() {
    if (!review || review.summary.blockers || review.summary.unacknowledgedWarnings) return setError("Resolve blockers and acknowledge current warnings before approval");
    try { await api(`/workload/years/${yearId}/approve`, "POST", { revisionId: data!.revision.id, lock }); await load(); notify("Workload revision approved and locked."); }
    catch (failure) { setError((failure as Error).message); }
  }
  async function rebase() {
    try {
      const preview = await api(`/workload/years/${yearId}/rebase-preview`, "POST", { revisionId: data!.revision.id, lock });
      if (!window.confirm(`Rebase to the current Structure revision? ${preview.affectedOfferings.length} offering(s) and ${preview.affectedAssignments.length} assignment(s) will be retained for manual reconciliation.`)) return;
      await api(`/workload/years/${yearId}/rebase`, "POST", { revisionId: data!.revision.id, lock, confirm: true }); await load(); notify("Replacement workload draft created; approved history was preserved.");
    } catch (failure) { setError((failure as Error).message); }
  }
  async function copyForward() {
    if (!copySourceYearId) return setError("Choose a source academic year");
    try { await api(`/workload/years/${yearId}/copy-forward`, "POST", { sourceYearId: copySourceYearId, include: { subjectDemand: true, teacherProfiles: true, assignments: true, duties: true }, confirm: true }); await load(); notify("Workload data copied selectively; all validations must be run again."); }
    catch (failure) { setError((failure as Error).message); }
  }
  async function exportContract() {
    try { const contract = await api(`/workload/years/${yearId}/timetable-contract`); const url = URL.createObjectURL(new Blob([JSON.stringify(contract, null, 2)], { type: "application/json" })); const anchor = document.createElement("a"); anchor.href = url; anchor.download = `master-timetable-input-${yearId}.json`; anchor.click(); URL.revokeObjectURL(url); notify("Versioned Master Timetable input contract exported."); }
    catch (failure) { setError((failure as Error).message); }
  }
  const loads = teacherLoads(config);
  if (loading) return <div className="portal-panel">Loading workload workspace…</div>;
  return <div className="workload-workspace">
    <Button variant="ghost" onClick={onBack}><ArrowLeft size={15} /> Back to Workload Management</Button>
    <PageHead eyebrow="Organization workspace / Workload Management" title={`${institution.name} workload`} text="Plan classroom subject demand and teacher capacity from the immutable published Structure configuration." />
    {error && <div className="notice error" role="alert">{error}</div>}
    <div className="school-detail-bar"><label><span>Academic year</span><select value={yearId} onChange={(event) => setYearId(event.target.value)}>{years.map((year) => <option key={year.id} value={year.id}>{year.label}</option>)}</select></label><div className="row-actions"><Badge value={data?.revision ? data.readOnly ? "READ_ONLY" : dirty ? "UNSAVED" : "DRAFT" : "NOT_STARTED"} />{data?.revision && !data.readOnly && <Button variant="dark" loading={saving} onClick={() => void save()} disabled={!dirty}><Save size={15} /> Save draft</Button>}</div></div>
    {!years.length ? <Empty title="No academic year" text="Create and publish an academic year in Structure Management first." /> : !data?.available ? <Empty title="Published Structure required" text={data?.reason || "Publish Structure Management before starting workload planning."} /> : !data.revision ? <Empty title="Start workload planning" text="Create a fresh draft or selectively copy an approved workload from another academic year. Copied data always requires revalidation." action={<div className="row-actions"><Button variant="dark" onClick={() => void start()}><Plus size={15} /> Start workload draft</Button><select aria-label="Copy workload from academic year" value={copySourceYearId} onChange={(event) => setCopySourceYearId(event.target.value)}><option value="">Copy from…</option>{years.filter((year) => year.id !== yearId).map((year) => <option key={year.id} value={year.id}>{year.label}</option>)}</select><Button onClick={() => void copyForward()}>Copy selected year</Button></div>} /> : <>
      {data.stale && <div className="notice amber-notice"><strong>Structure dependency changed.</strong> This revision remains linked to {data.revision.sourceStructureRevisionId}. Approved history is preserved; create a controlled replacement draft to reconcile affected records. {!data.readOnly && <Button onClick={() => void rebase()}>Preview and rebase</Button>}</div>}
      <div className="summary-strip"><span>Source Structure: <strong>{data.revision.sourceStructureRevisionId.slice(0, 8)}</strong></span><span>Workload revision: <strong>v{data.revision.sequence}</strong></span><span>Subjects: <strong>{data.subjects.length}</strong></span><span>Teachers: <strong>{data.teachers.length}</strong></span><span>Offerings: <strong>{config.offerings.length}</strong></span></div>
      <nav className="tabs structure-tabs" aria-label="Workload workflow">{["Subject Allocation", "Teacher Allocation", "Review & Approval"].map((name) => <button key={name} className={tab === name ? "active" : ""} aria-current={tab === name ? "page" : undefined} onClick={() => setTab(name)}>{name}</button>)}</nav>
      {tab === "Subject Allocation" && <><div className="portal-school-grid">{data.boards.map((candidate: RecordData) => { const classroomIds = new Set(candidate.grades.flatMap((grade: RecordData) => grade.classrooms.map((room: RecordData) => room.id))); const rows = config.offerings.filter((row) => classroomIds.has(row.classroomId)); return <button className="portal-school-card" key={candidate.id} onClick={() => { setBoardId(candidate.id); setSelectedRooms([]); }}><strong>{candidate.name}</strong><span>{candidate.grades.length} active grades · {classroomIds.size} classrooms</span><span>{new Set(rows.map((row) => row.subjectId)).size} subjects · {rows.reduce((sum, row) => sum + row.demands.reduce((n, demand) => n + demand.count, 0), 0)} demanded periods</span></button>; })}</div><div className="workload-grid">
        <section className="portal-panel"><div className="section-head"><div><p className="eyebrow">UIIS</p><h2>Classroom demand</h2></div><BookOpen size={22} /></div>
          <div className="form-grid"><label>Board<select value={boardId} onChange={(event) => { setBoardId(event.target.value); setSelectedRooms([]); }}>{data.boards.map((row: RecordData) => <option key={row.id} value={row.id}>{row.name}</option>)}</select></label><label>Quick target<select defaultValue="" onChange={(event) => { const [kind, id] = event.target.value.split(":"); if (kind === "section") setSelectedRooms(rooms.filter((room: RecordData) => room.sectionId === id).map((room: RecordData) => room.id)); if (kind === "grade") setSelectedRooms(board.grades.find((grade: RecordData) => grade.id === id)?.classrooms.map((room: RecordData) => room.id) || []); if (kind === "classroom") setSelectedRooms([id]); event.target.value = ""; }}><option value="">Section, grade, or classroom</option>{(board?.sections || []).map((row: RecordData) => <option key={row.id} value={`section:${row.id}`}>Section: {row.name}</option>)}{(board?.grades || []).map((row: RecordData) => <option key={row.id} value={`grade:${row.id}`}>Grade: {row.name}</option>)}{rooms.map((row: RecordData) => <option key={row.id} value={`classroom:${row.id}`}>Classroom: {row.gradeName} / {row.name}</option>)}</select></label><label>Subject<select value={subjectId} onChange={(event) => setSubjectId(event.target.value)}><option value="">Select subject</option>{data.subjects.filter((row: RecordData) => row.active).map((row: RecordData) => <option key={row.id} value={row.id}>{row.name}{row.code ? ` (${row.code})` : ""}</option>)}</select></label><label>Classification<select value={classification} onChange={(event) => setClassification(event.target.value)}><option value="COMPULSORY">Compulsory</option><option value="ELECTIVE">Elective</option></select></label><label>Period duration (minutes)<input type="number" min="1" value={duration} onChange={(event) => setDuration(Number(event.target.value))} /></label><label>Periods per standard week<input type="number" min="0" value={periods} onChange={(event) => setPeriods(Number(event.target.value))} /></label><label>Required annual hours<input type="number" min="0" step="0.5" value={requiredHours} onChange={(event) => setRequiredHours(Number(event.target.value))} /></label></div>
          {classification === "ELECTIVE" && <div className="form-grid"><label>Elective pool or pathway<input value={electivePool} onChange={(event) => setElectivePool(event.target.value)} /></label><label><input type="checkbox" checked={sequentialElective} onChange={(event) => setSequentialElective(event.target.checked)} /> Pool runs sequentially</label></div>}
          <fieldset className="workload-targets"><legend>Target active classrooms</legend>{rooms.map((room: RecordData) => <label key={room.id}><input type="checkbox" checked={selectedRooms.includes(room.id)} onChange={(event) => setSelectedRooms(event.target.checked ? [...selectedRooms, room.id] : selectedRooms.filter((id) => id !== room.id))} /> {room.gradeName} / {room.name}</label>)}</fieldset>
          <div className="row-actions"><Button onClick={() => void inspectCapacity()}>Check compatibility</Button><Button variant="dark" onClick={() => void allocate()}>Allocate subject</Button><Button onClick={() => void validateTargets()}>Done · validate target</Button><Button variant="danger" onClick={resetTargets}>Reset selected</Button></div>
          {!!targetIssues.length && <div className="notice amber-notice"><strong>Target validation</strong><ul>{targetIssues.map((issue, index) => <li key={`${issue.code}-${index}`}>{issue.code}: {issue.message}</li>)}</ul></div>}
          {selectedRooms.length === 1 && capacity[selectedRooms[0]] && <div className="summary-strip">{durationBalance(config.offerings.filter((row) => row.classroomId === selectedRooms[0]), capacity[selectedRooms[0]].capacity.standard).map((row) => <span key={row.duration}>{row.duration} min: <strong>{row.allocated}/{row.capacity}</strong> ({row.remaining} remaining)</span>)}</div>}
        </section>
        <section className="portal-panel"><h2>School subject catalogue</h2><div className="form-grid"><label>Subject name<input value={subjectName} onChange={(event) => setSubjectName(event.target.value)} /></label><label>Optional code<input value={subjectCode} onChange={(event) => setSubjectCode(event.target.value)} /></label></div><Button onClick={() => void addSubject()}><Plus size={15} /> Add subject</Button><ul className="compact-list">{data.subjects.map((row: RecordData) => <li key={row.id}><span><strong>{row.name}</strong><small>{row.code || "No code"} · {row.active ? "Active" : "Inactive"}</small></span><div className="row-actions"><Button onClick={() => void editSubject(row)}>Edit</Button><Button variant={row.active ? "danger" : ""} onClick={() => void api(`/institutions/${institution.id}/workload-subjects/${row.id}`, "PUT", { name: row.name, code: row.code, active: !row.active }).then(() => load())}>{row.active ? "Deactivate" : "Reactivate"}</Button></div></li>)}</ul></section>
        <section className="portal-panel workload-span"><h2>Explicit classroom offerings</h2>{config.offerings.length ? <div className="portal-table-wrap"><table className="portal-table"><thead><tr><th>Classroom</th><th>Subject</th><th>Type</th><th>Weekly demand</th><th>Annual requirement</th><th>Projected annual estimate</th><th>Action</th></tr></thead><tbody>{config.offerings.map((row) => { const room = data.boards.flatMap((b: RecordData) => b.grades.flatMap((g: RecordData) => g.classrooms.map((c: RecordData) => ({ ...c, grade: g.name })))).find((c: RecordData) => c.id === row.classroomId); const projection = capacity[row.classroomId]?.projections?.find((item: RecordData) => item.offeringId === row.id); return <tr key={row.id}><td>{room ? `${room.grade} / ${room.name}` : "Unavailable classroom"}</td><td>{row.subjectName}</td><td>{label(row.classification)}{row.electivePool ? ` · ${row.electivePool}` : ""}</td><td>{row.demands.map((d) => `${d.count} × ${d.duration} min`).join(", ") || "Unallocated"}{row.exceptionalWeeks.length ? ` · ${row.exceptionalWeeks.length} exceptional week(s)` : ""}</td><td>{row.requiredAnnualMinutes / 60} h</td><td>{projection ? `${(projection.projectedMinutes / 60).toFixed(1)} h (${projection.difference >= 0 ? "+" : ""}${(projection.difference / 60).toFixed(1)} h)` : <Button onClick={() => void inspectCapacity([row.classroomId])}>Calculate</Button>}</td><td><div className="row-actions"><Button onClick={() => editOffering(row)}>Edit</Button><Button onClick={() => addExceptionalWeek(row)}>Exceptional week</Button><Button variant="danger" onClick={() => { if (window.confirm(`Remove ${row.subjectName} from this classroom draft?`)) update({ ...config, offerings: config.offerings.filter((candidate) => candidate.id !== row.id) }); }}>Remove</Button></div></td></tr>; })}</tbody></table></div> : <Empty title="No subject demand yet" text="Choose one or more compatible classrooms and add explicit weekly demand." />}</section>
      </div></>}
      {tab === "Teacher Allocation" && <div className="workload-grid">
        <section className="portal-panel"><div className="section-head"><div><p className="eyebrow">Organization registry</p><h2>Teachers</h2></div><Users size={22} /></div><label className="search-field"><Search size={15} /><input aria-label="Search teachers" placeholder="Name or employee ID" value={teacherSearch} onChange={(event) => setTeacherSearch(event.target.value)} /></label><div className="form-grid"><label>Name<input value={teacherName} onChange={(event) => setTeacherName(event.target.value)} /></label><label>Employee ID<input value={employeeId} onChange={(event) => setEmployeeId(event.target.value)} /></label><label>Designation<input value={designation} onChange={(event) => setDesignation(event.target.value)} /></label><label>Qualification<input value={qualification} onChange={(event) => setQualification(event.target.value)} /></label><label>Email<input type="email" value={teacherEmail} onChange={(event) => setTeacherEmail(event.target.value)} /></label></div><Button onClick={() => void addTeacher()}><Plus size={15} /> Add and link teacher</Button><ul className="compact-list">{data.teachers.filter((row: RecordData) => `${row.name} ${row.employeeId}`.toLowerCase().includes(teacherSearch.toLowerCase())).map((row: RecordData) => <li key={row.id}><span><button className="record-link" onClick={() => setSelectedTeacher(row.id)}>{row.name}</button><small>{row.employeeId} · {row.designation || "No designation"} · {row.associations.length > 1 ? "Shared" : "Single deployment"} · {row.active ? "Active" : "Inactive"}</small></span><span className="row-actions">{!row.associations.some((association: RecordData) => association.institutionId === institution.id && (!boardId || association.boardIds.includes(boardId))) && <Button onClick={() => void linkTeacher(row)}>Link here</Button>}<Button variant={row.active ? "danger" : ""} onClick={() => void setTeacherActive(row, !row.active)}>{row.active ? "Deactivate" : "Reactivate"}</Button></span></li>)}</ul></section>
        <section className="portal-panel"><div className="section-head"><h2>Full-time defaults</h2><div className="row-actions"><Button onClick={() => createDefault("SCHOOL")}>{config.teacherDefaults.some((row) => row.scope === "SCHOOL") ? "Edit" : "Create"} school default</Button><Button onClick={() => createDefault("BOARD")}>{config.teacherDefaults.some((row) => row.scope === "BOARD" && row.boardId === boardId) ? "Edit" : "Create"} board default</Button></div></div><p className="form-help">Defaults begin with Monday–Friday, 08:00–16:00, 42 contracted hours, 28 teaching hours, four reserve hours, and a protected 13:00–13:30 break. Individual profiles show whether they inherit or override these values.</p></section>
        <section className="portal-panel workload-span"><h2>Teacher availability and capacity</h2>{!teacher ? <Empty title="Select a teacher" text="Choose an organization teacher to create or inspect the year-specific availability snapshot." /> : !profile ? <Empty title={`${teacher.name} has no profile in this draft`} text="Create a year-specific snapshot. The master teacher record remains independent." action={<Button variant="dark" onClick={ensureProfile}>Create profile</Button>} /> : <TeacherProfileEditor profile={profile} teacher={teacher} subjects={data.subjects} boards={data.boards} onChange={(next) => update({ ...config, teacherProfiles: config.teacherProfiles.map((row) => row.teacherId === next.teacherId ? next : row) })} />}</section>
        <section className="portal-panel workload-span"><div className="section-head"><div><p className="eyebrow">Demand-led allocation</p><h2>Classroom and subject teaching assignments</h2></div><Badge value={config.assignments.length ? "IN_PROGRESS" : "NOT_STARTED"} /></div><p className="form-help">Demand is read directly from Subject Allocation. Replacing an assignment updates only the selected duration; changes to subject demand remain visibly unreconciled until you edit them.</p>
          <div className="form-grid"><label>Subject demand<select value={assignmentKey} onChange={(event) => setAssignmentKey(event.target.value)}><option value="">Select classroom / subject / duration</option>{config.offerings.flatMap((offering) => offering.demands.map((demand) => <option key={`${offering.id}:${demand.duration}`} value={`${offering.id}:${demand.duration}`}>{offering.subjectName} · {demand.count} × {demand.duration} min · {offering.classroomId.slice(0, 8)}</option>))}</select></label><label>Teaching arrangement<select value={assignmentMode} onChange={(event) => { setAssignmentMode(event.target.value as typeof assignmentMode); setAssignmentTeachers([]); }}><option value="SINGLE">Single teacher</option><option value="SPLIT">Split whole periods</option><option value="CO_TEACH">Simultaneous co-teaching</option></select></label></div>
          <fieldset className="workload-targets"><legend>{assignmentMode === "SINGLE" ? "Select one profiled teacher" : "Select participating profiled teachers"}</legend>{config.teacherProfiles.map((candidate) => { const record = data.teachers.find((row: RecordData) => row.id === candidate.teacherId); return <label key={candidate.teacherId}><input type={assignmentMode === "SINGLE" ? "radio" : "checkbox"} name="assignment-teacher" checked={assignmentTeachers.includes(candidate.teacherId)} onChange={(event) => setAssignmentTeachers(assignmentMode === "SINGLE" ? event.target.checked ? [candidate.teacherId] : [] : event.target.checked ? [...assignmentTeachers, candidate.teacherId] : assignmentTeachers.filter((id) => id !== candidate.teacherId))} /> {record?.name || candidate.teacherId}</label>; })}</fieldset>
          <Button variant="dark" onClick={saveAssignment}>Save or replace assignment</Button>
          {!!config.assignments.length && <div className="portal-table-wrap"><table className="portal-table"><thead><tr><th>Subject demand</th><th>Mode</th><th>Whole-period distribution</th><th>Weekly teacher time</th><th>Action</th></tr></thead><tbody>{config.assignments.map((row) => { const offering = config.offerings.find((candidate) => candidate.id === row.offeringId); return <tr key={row.id}><td>{offering?.subjectName || "Unavailable offering"} · {row.demandSnapshot} × {row.duration} min</td><td>{label(row.mode)}</td><td>{row.participants.map((participant) => `${data.teachers.find((candidate: RecordData) => candidate.id === participant.teacherId)?.name || participant.teacherId}: ${participant.periods}`).join(" · ")}</td><td>{row.participants.reduce((sum, participant) => sum + participant.periods * row.duration, 0)} min</td><td><Button variant="danger" onClick={() => update({ ...config, assignments: config.assignments.filter((candidate) => candidate.id !== row.id) })}>Remove</Button></td></tr>; })}</tbody></table></div>}
        </section>
        <section className="portal-panel"><h2>Additional duties</h2><div className="form-grid"><label>Teacher<select value={selectedTeacher} onChange={(event) => setSelectedTeacher(event.target.value)}><option value="">Select teacher</option>{config.teacherProfiles.map((row) => <option key={row.teacherId} value={row.teacherId}>{data.teachers.find((candidate: RecordData) => candidate.id === row.teacherId)?.name || row.teacherId}</option>)}</select></label><label>Duty title<input value={dutyTitle} onChange={(event) => setDutyTitle(event.target.value)} /></label><label>Weekly minutes<input type="number" min="1" value={dutyMinutes} onChange={(event) => setDutyMinutes(Number(event.target.value))} /></label><label>Scope<select value={dutyScope} onChange={(event) => setDutyScope(event.target.value as typeof dutyScope)}><option value="ORGANIZATION">Organization</option><option value="SCHOOL">School</option><option value="BOARD">Board</option></select></label></div><Button onClick={addDuty}>Add duty</Button><ul className="compact-list">{config.duties.map((row) => <li key={row.id}><span><strong>{row.title}</strong><small>{data.teachers.find((candidate: RecordData) => candidate.id === row.teacherId)?.name} · {row.weeklyMinutes} min · {label(row.scope)}</small></span><Button variant="danger" onClick={() => update({ ...config, duties: config.duties.filter((candidate) => candidate.id !== row.id) })}>Remove</Button></li>)}</ul></section>
        <section className="portal-panel"><h2>Live workload and occupancy</h2><div className="portal-table-wrap"><table className="portal-table"><thead><tr><th>Teacher</th><th>Teaching</th><th>Duties</th><th>Usable</th><th>Remaining</th><th>Contract occupancy</th></tr></thead><tbody>{loads.map((row) => <tr key={row.teacherId}><td>{data.teachers.find((candidate: RecordData) => candidate.id === row.teacherId)?.name || row.teacherId}</td><td>{row.teachingMinutes} min</td><td>{row.dutyMinutes} min</td><td>{row.usableMinutes} min</td><td>{row.remainingUsableMinutes} min</td><td>{row.contractOccupancy === null ? "Not set" : `${row.contractOccupancy.toFixed(1)}%`}</td></tr>)}</tbody></table></div></section>
      </div>}
      {tab === "Review & Approval" && <div className="workload-grid"><section className="portal-panel workload-span"><div className="section-head"><div><p className="eyebrow">Server-recomputed validation</p><h2>Review and approval</h2></div><Button variant="dark" loading={reviewing} onClick={() => void runReview()}>Run complete review</Button></div><p className="form-help">Approval validates the saved draft atomically against its published Structure source and all overlapping approved shared-teacher commitments. Timetable feasibility and publication remain separate.</p><div className="summary-strip"><span>Structure: <strong>{data.stale ? "Rebase required" : "Compatible"}</strong></span><span>Subject demands: <strong>{config.offerings.length}</strong></span><span>Teaching assignments: <strong>{config.assignments.length}</strong></span><span>Saved state: <strong>{data.readOnly ? "Historical read-only" : dirty ? "Unsaved" : "Saved"}</strong></span>{review && <><span>Blockers: <strong>{review.summary.blockers}</strong></span><span>Warnings: <strong>{review.summary.warnings}</strong></span><span>Information: <strong>{review.summary.information}</strong></span></>}</div>
        {review && <div className="validation-list">{review.issues.length ? review.issues.map((issue: RecordData) => <article key={issue.key} className={`validation-item ${issue.severity.toLowerCase()}`}><div><Badge value={issue.severity} /><strong>{issue.code}</strong><p>{issue.message}</p><small>{issue.suggestion}</small></div><div className="row-actions"><Button onClick={() => setTab(issue.link.tab)}>Open affected area</Button>{issue.severity === "WARNING" && !issue.acknowledged && !data.readOnly && <><input aria-label={`Acknowledgement reason for ${issue.code}`} placeholder="Reason for accepting warning" value={ackReasons[issue.key] || ""} onChange={(event) => setAckReasons((current) => ({ ...current, [issue.key]: event.target.value }))} /><Button onClick={() => void acknowledge(issue)}>Acknowledge</Button></>}{issue.acknowledged && <span> acknowledged</span>}</div></article>) : <div className="notice success">No validation issues are present.</div>}</div>}
        <div className="row-actions">{!data.readOnly && <Button variant="dark" disabled={!review || review.summary.blockers > 0 || review.summary.unacknowledgedWarnings > 0 || dirty} onClick={() => void approve()}>Approve immutable revision</Button>}{data.revision.status === "APPROVED" && <Button onClick={() => void exportContract()}>Export Master Timetable contract v1</Button>}{data.stale && !data.readOnly && <Button onClick={() => void rebase()}>Preview Structure rebase</Button>}</div>
      </section><section className="portal-panel workload-span"><h2>Immutable revision history</h2><p>Approved and superseded revisions remain read-only and retain their original Structure dependency.</p><div className="row-actions"><Button onClick={() => void loadRevision()}>Current working revision</Button>{data.workspace.revisions.map((row: RecordData) => <Button key={row.id} onClick={() => void loadRevision(row.id)}>v{row.sequence} · {label(row.status)}</Button>)}</div></section></div>}
    </>}
  </div>;
}

function TeacherProfileEditor({ profile, teacher, subjects, boards, onChange }: { profile: TeacherProfile; teacher: RecordData; subjects: RecordData[]; boards: RecordData[]; onChange: (profile: TeacherProfile) => void }) {
  const [releaseMinutes, setReleaseMinutes] = useState(0), [releaseReason, setReleaseReason] = useState("");
  const capacity = teacherCapacity(profile);
  const activeDays = new Set(profile.availability.map((row) => row.weekday));
  const first = profile.availability[0]?.windows[0] || { start: 480, end: 960 };
  const firstBreak = profile.protectedBreaks[0]?.windows[0] || { start: 780, end: 810 };
  const patchNumber = (key: "contractedMinutes" | "teachingLimitMinutes" | "reserveMinutes", hours: number) => onChange({ ...profile, [key]: Math.round(hours * 60), inheritance: { ...profile.inheritance, overridden: true } });
  return <div><div className="section-head"><div><h3>{teacher.name}</h3><p>{teacher.employeeId} · {profile.employment === "FULL_TIME" ? "Full-time" : "Visiting"} · {profile.inheritance.overridden ? "Individual override" : "Inherited default"}</p></div><select aria-label="Employment arrangement" value={profile.employment} onChange={(event) => onChange({ ...profile, employment: event.target.value as TeacherProfile["employment"] })}><option value="FULL_TIME">Full-time</option><option value="VISITING">Visiting</option></select></div>
    <fieldset className="weekday-picker"><legend>Actual available weekdays</legend>{weekdays.map((name, weekday) => <label key={name}><input type="checkbox" checked={activeDays.has(weekday)} onChange={(event) => { const days = event.target.checked ? [...activeDays, weekday] : [...activeDays].filter((day) => day !== weekday); onChange({ ...profile, availability: days.sort().map((day) => ({ weekday: day, windows: [{ ...first }] })), inheritance: { ...profile.inheritance, overridden: true } }); }} /> {name}</label>)}</fieldset>
    <div className="form-grid"><label>Arrival<input type="time" value={`${String(Math.floor(first.start / 60)).padStart(2, "0")}:${String(first.start % 60).padStart(2, "0")}`} onChange={(event) => onChange({ ...profile, availability: profile.availability.map((day) => ({ ...day, windows: [{ ...day.windows[0], start: minutes(event.target.value) }] })), inheritance: { ...profile.inheritance, overridden: true } })} /></label><label>Departure<input type="time" value={`${String(Math.floor(first.end / 60)).padStart(2, "0")}:${String(first.end % 60).padStart(2, "0")}`} onChange={(event) => onChange({ ...profile, availability: profile.availability.map((day) => ({ ...day, windows: [{ ...day.windows[0], end: minutes(event.target.value) }] })), inheritance: { ...profile.inheritance, overridden: true } })} /></label><label>Protected break start<input type="time" value={`${String(Math.floor(firstBreak.start / 60)).padStart(2, "0")}:${String(firstBreak.start % 60).padStart(2, "0")}`} onChange={(event) => onChange({ ...profile, protectedBreaks: profile.availability.map((day) => ({ weekday: day.weekday, windows: [{ ...firstBreak, start: minutes(event.target.value) }] })), inheritance: { ...profile.inheritance, overridden: true } })} /></label><label>Protected break end<input type="time" value={`${String(Math.floor(firstBreak.end / 60)).padStart(2, "0")}:${String(firstBreak.end % 60).padStart(2, "0")}`} onChange={(event) => onChange({ ...profile, protectedBreaks: profile.availability.map((day) => ({ weekday: day.weekday, windows: [{ ...firstBreak, end: minutes(event.target.value) }] })), inheritance: { ...profile.inheritance, overridden: true } })} /></label><label>Contracted hours/week<input type="number" min="0" value={profile.contractedMinutes / 60} onChange={(event) => patchNumber("contractedMinutes", Number(event.target.value))} /></label><label>Teaching limit hours/week<input type="number" min="0" value={profile.teachingLimitMinutes / 60} onChange={(event) => patchNumber("teachingLimitMinutes", Number(event.target.value))} /></label><label>Flexible reserve hours/week<input type="number" min="0" value={profile.reserveMinutes / 60} onChange={(event) => patchNumber("reserveMinutes", Number(event.target.value))} /></label><label>Flexible reserve %<input type="number" min="0" max="100" step="0.1" value={capacity.physicalMinutes ? Number((profile.reserveMinutes / capacity.physicalMinutes * 100).toFixed(1)) : 0} onChange={(event) => onChange({ ...profile, reserveMinutes: Math.round(capacity.physicalMinutes * Number(event.target.value) / 100), inheritance: { ...profile.inheritance, overridden: true } })} /></label></div>
    <fieldset className="workload-targets"><legend>Optional eligibility</legend><label><input type="checkbox" checked={profile.eligibility.mandatory} onChange={(event) => onChange({ ...profile, eligibility: { ...profile.eligibility, mandatory: event.target.checked } })} /> Enforce as mandatory</label>{boards.map((row) => <label key={row.id}><input type="checkbox" checked={profile.eligibility.boardIds.includes(row.id)} onChange={(event) => onChange({ ...profile, eligibility: { ...profile.eligibility, boardIds: event.target.checked ? [...profile.eligibility.boardIds, row.id] : profile.eligibility.boardIds.filter((id) => id !== row.id) } })} /> Board: {row.name}</label>)}{boards.flatMap((board) => board.grades.map((grade: RecordData) => ({ ...grade, boardName: board.name }))).map((row: RecordData) => <label key={row.id}><input type="checkbox" checked={profile.eligibility.gradeIds.includes(row.id)} onChange={(event) => onChange({ ...profile, eligibility: { ...profile.eligibility, gradeIds: event.target.checked ? [...profile.eligibility.gradeIds, row.id] : profile.eligibility.gradeIds.filter((id) => id !== row.id) } })} /> Grade: {row.boardName} / {row.name}</label>)}{subjects.map((row) => <label key={row.id}><input type="checkbox" checked={profile.eligibility.subjectIds.includes(row.id)} onChange={(event) => onChange({ ...profile, eligibility: { ...profile.eligibility, subjectIds: event.target.checked ? [...profile.eligibility.subjectIds, row.id] : profile.eligibility.subjectIds.filter((id) => id !== row.id) } })} /> Subject: {row.name}</label>)}</fieldset>
    <div className="form-grid"><label>Release reserve (minutes)<input type="number" min="0" value={releaseMinutes} onChange={(event) => setReleaseMinutes(Number(event.target.value))} /></label><label>Release reason<input value={releaseReason} onChange={(event) => setReleaseReason(event.target.value)} /></label></div><Button disabled={!releaseMinutes || releaseReason.trim().length < 5} onClick={() => { onChange({ ...profile, reserveReleases: [...profile.reserveReleases, { minutes: releaseMinutes, reason: releaseReason.trim() }] }); setReleaseMinutes(0); setReleaseReason(""); }}>Confirm reserve release</Button>
    <div className="summary-strip"><span>Physical: <strong>{(capacity.physicalMinutes / 60).toFixed(1)}h</strong></span><span>Protected breaks: <strong>{(capacity.protectedMinutes / 60).toFixed(1)}h</strong></span><span>Retained reserve: <strong>{(capacity.retainedReserve / 60).toFixed(1)}h</strong></span><span>Usable: <strong>{(capacity.usableMinutes / 60).toFixed(1)}h</strong></span><span>Remaining: <strong>{(capacity.remainingUsableMinutes / 60).toFixed(1)}h</strong></span></div>
    {!!capacity.issues.length && <div className="notice amber-notice"><strong>Capacity checks</strong><ul>{capacity.issues.map((issue) => <li key={issue.code}>{issue.code}: {issue.message}</li>)}</ul></div>}
  </div>;
}
