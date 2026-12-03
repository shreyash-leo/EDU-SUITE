CREATE TABLE "WorkloadWorkspace" (
  "id" TEXT NOT NULL,
  "academicYearId" TEXT NOT NULL,
  "sourceStructureRevisionId" TEXT NOT NULL,
  "draftRevisionId" TEXT,
  "approvedRevisionId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "WorkloadWorkspace_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "WorkloadRevision" (
  "id" TEXT NOT NULL,
  "workspaceId" TEXT NOT NULL,
  "sourceStructureRevisionId" TEXT NOT NULL,
  "sequence" INTEGER NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'DRAFT',
  "lock" INTEGER NOT NULL DEFAULT 0,
  "config" JSONB NOT NULL DEFAULT '{"offerings":[],"teacherProfiles":[]}',
  "summary" TEXT NOT NULL DEFAULT '',
  "createdBy" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  "approvedAt" TIMESTAMP(3),
  CONSTRAINT "WorkloadRevision_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "WorkloadSubject" (
  "id" TEXT NOT NULL,
  "institutionId" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "code" TEXT NOT NULL DEFAULT '',
  "active" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "WorkloadSubject_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "Teacher" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "employeeId" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "designation" TEXT NOT NULL DEFAULT '',
  "qualification" TEXT NOT NULL DEFAULT '',
  "email" TEXT NOT NULL DEFAULT '',
  "active" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "Teacher_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "TeacherAssociation" (
  "id" TEXT NOT NULL,
  "teacherId" TEXT NOT NULL,
  "institutionId" TEXT NOT NULL,
  "boardIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "campusLabel" TEXT NOT NULL DEFAULT '',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "TeacherAssociation_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "WorkloadWorkspace_academicYearId_key" ON "WorkloadWorkspace"("academicYearId");
CREATE UNIQUE INDEX "WorkloadWorkspace_draftRevisionId_key" ON "WorkloadWorkspace"("draftRevisionId");
CREATE UNIQUE INDEX "WorkloadWorkspace_approvedRevisionId_key" ON "WorkloadWorkspace"("approvedRevisionId");
CREATE UNIQUE INDEX "WorkloadRevision_workspaceId_sequence_key" ON "WorkloadRevision"("workspaceId","sequence");
CREATE INDEX "WorkloadRevision_sourceStructureRevisionId_idx" ON "WorkloadRevision"("sourceStructureRevisionId");
CREATE INDEX "WorkloadSubject_institutionId_active_name_idx" ON "WorkloadSubject"("institutionId","active","name");
CREATE UNIQUE INDEX "Teacher_organizationId_employeeId_key" ON "Teacher"("organizationId","employeeId");
CREATE INDEX "Teacher_organizationId_active_name_idx" ON "Teacher"("organizationId","active","name");
CREATE UNIQUE INDEX "TeacherAssociation_teacherId_institutionId_key" ON "TeacherAssociation"("teacherId","institutionId");
CREATE INDEX "TeacherAssociation_institutionId_idx" ON "TeacherAssociation"("institutionId");
ALTER TABLE "WorkloadWorkspace" ADD CONSTRAINT "WorkloadWorkspace_academicYearId_fkey" FOREIGN KEY ("academicYearId") REFERENCES "AcademicYear"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "WorkloadWorkspace" ADD CONSTRAINT "WorkloadWorkspace_draftRevisionId_fkey" FOREIGN KEY ("draftRevisionId") REFERENCES "WorkloadRevision"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "WorkloadWorkspace" ADD CONSTRAINT "WorkloadWorkspace_approvedRevisionId_fkey" FOREIGN KEY ("approvedRevisionId") REFERENCES "WorkloadRevision"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "WorkloadRevision" ADD CONSTRAINT "WorkloadRevision_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "WorkloadWorkspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "WorkloadSubject" ADD CONSTRAINT "WorkloadSubject_institutionId_fkey" FOREIGN KEY ("institutionId") REFERENCES "Institution"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Teacher" ADD CONSTRAINT "Teacher_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "TeacherAssociation" ADD CONSTRAINT "TeacherAssociation_teacherId_fkey" FOREIGN KEY ("teacherId") REFERENCES "Teacher"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "TeacherAssociation" ADD CONSTRAINT "TeacherAssociation_institutionId_fkey" FOREIGN KEY ("institutionId") REFERENCES "Institution"("id") ON DELETE CASCADE ON UPDATE CASCADE;
