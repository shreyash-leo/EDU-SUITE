import { adoptScheduling } from "../../../packages/domain/src/scheduling";
import { publishedOutput } from "../../../packages/domain/src/published-output";
import { effectiveImpact } from "../../../packages/domain/src/refinement";
import { clientDirectory, clientSchool } from "./client-portal";
import { configurationImpact, assertStableOwnership } from "../../../packages/domain/src/impact";
import { applyAcademicPreset, presetSelectionSchema } from "../../../packages/domain/src/presets";
import {
  configurationChanges,
  onboardingChecklist,
  platformSettingsSchema,
  defaultPlatformSettings,
  calendarDay,
  calendarSummary,
  selectedClassrooms,
} from "../../../packages/domain/src/enhancements";
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { randomBytes, randomUUID } from "node:crypto";
import * as argon2 from "./password";
import { z } from "zod";
import {
  configSchema,
  recurrenceDates,
  ruleSchema,
  boardSchema,
  copyYear,
  countClassrooms,
  deletionDue,
  emptyConfig,
  organizationCategory,
  review,
  validDate,
} from "../../../packages/domain/src";
import type { Config } from "../../../packages/domain/src";
import {
  classroomCapacity,
  durationBalance,
  emptyWorkloadConfig,
  offeringProjection,
  reviewWorkloadConfig,
  teacherCapacity,
  teacherLoads,
  teacherProfileSchema,
  workloadConfigSchema,
  type WorkloadIssue,
} from "../../../packages/domain/src/workload";
import { db, Tx, audit, json, readConfig, writeConfig } from "./store";
import { activeContract, assertClassroomChange, lockOrganization, organizationUsage } from "./licensing";
export type Actor = {
  id: string;
  role: string;
  organizationId: string | null;
  mustChangePassword: boolean;
};
const text = z.string().trim().max(300);
const email = z
  .string()
  .email()
  .transform((s) => s.toLowerCase());
const orgSchema = z.object({
  name: text.min(1),
  legalName: text.default(""),
  type: text.default("Education trust"),
  registration: text.default(""),
  address: text.default(""),
  city: text.default(""),
  state: text.default(""),
  postalCode: text.default(""),
  contactName: text.default(""),
  phone: text.default(""),
  email,
  notes: z.string().max(5000).default(""),
});
const institutionSchema = z.object({
  name: text.min(1),
  registration: text.min(1),
  address: text.default(""),
  boards: z
    .array(text.min(1))
    .min(1)
    .max(20)
    .refine(
      (a) => new Set(a.map((v) => v.toLowerCase())).size === a.length,
      "Boards must be unique",
    ),
  logo: z.string().max(1000).default(""),
  officer: text.default(""),
  phone: text.default(""),
  email: z.union([email, z.literal("")]).default(""),
});
const workloadSubjectInput = z.object({
  name: text.min(1).max(150),
  code: z.string().trim().max(40).default(""),
  active: z.boolean().default(true),
  confirmDuplicate: z.boolean().default(false),
});
const teacherInput = z.object({
  employeeId: z.string().trim().min(1).max(80),
  name: text.min(1).max(150),
  designation: text.default(""),
  qualification: z.string().trim().max(1000).default(""),
  email: z.union([email, z.literal("")]).default(""),
  active: z.boolean().default(true),
  associations: z.array(z.object({
    institutionId: z.string().uuid(),
    boardIds: z.array(z.string().uuid()).max(20).default([]),
    campusLabel: text.default(""),
  })).max(100).default([]),
});
const subSchema = z
  .object({
    organizationId: z.string().uuid(),
    reference: text.min(1),
    amount: z.coerce.number().finite().min(0).max(1e10),
    startsAt: z.string().datetime(),
    endsAt: z.string().datetime(),
    status: z.enum(["DRAFT", "ACTIVE", "EXPIRED", "SUSPENDED"]),
    agreementStatus: z.enum(["PENDING", "SIGNED", "EXCEPTION"]),
    paymentStatus: z.enum(["PENDING", "PAID", "PARTIAL", "EXCEPTION"]),
    paymentReference: text.default(""),
    notes: z.string().max(5000).default(""),
    exceptionReason: text.default(""),
    renewalNotes: text.default(""),
    classroomLimit: z.number().int().min(0).max(100000),
    userLimit: z.number().int().min(1).max(100000),
  })
  .refine((v) => v.endsAt > v.startsAt, "Subscription end must be after start")
  .refine(
    (v) => ![v.agreementStatus, v.paymentStatus].includes("EXCEPTION") || v.exceptionReason.length >= 5,
    "Provide an exception reason",
  );
export const passwordSchema = z
  .string()
  .min(12)
  .max(128)
  .regex(/[a-z]/, "Include lowercase")
  .regex(/[A-Z]/, "Include uppercase")
  .regex(/[0-9]/, "Include a number")
  .regex(/[^a-zA-Z0-9]/, "Include a symbol");
@Injectable()
export class AppService {
  async bulkStatus(
    a: Actor,
    kind: "organizations" | "institutions",
    body: unknown,
  ) {
    this.admin(a);
    const { ids, status } = z
      .object({
        ids: z
          .array(z.string().uuid())
          .min(1)
          .max(200)
          .refine(
            (v) => new Set(v).size === v.length,
            "Duplicate record selection",
          ),
        status: z.enum(["ACTIVE", "INACTIVE", "SUSPENDED"]),
      })
      .parse(body);
    return db.$transaction(async (tx) => {
      for (const id of [...ids].sort()) {
        if (kind === "organizations")
          await tx.$queryRaw`SELECT id FROM "Organization" WHERE id=${id} FOR UPDATE`;
        else
          await tx.$queryRaw`SELECT id FROM "Institution" WHERE id=${id} FOR UPDATE`;
      }
      if (kind === "organizations") {
        const rows = await tx.organization.findMany({
          where: { id: { in: ids } },
        });
        if (rows.length !== ids.length)
          throw new NotFoundException(
            "One or more organizations are unavailable",
          );
        if (status === "ACTIVE" && rows.some((o) => !o.activatedAt))
          throw new BadRequestException(
            "Every selected organization must complete client activation before reactivation",
          );
        await tx.organization.updateMany({
          where: { id: { in: ids } },
          data: { status },
        });
        await tx.session.deleteMany({
          where: { user: { organizationId: { in: ids } } },
        });
      } else {
        if (status === "SUSPENDED")
          throw new BadRequestException(
            "Use school activation or deactivation",
          );
        const rows = await tx.institution.findMany({
          where: { id: { in: ids } },
        });
        if (rows.length !== ids.length || rows.some((i) => !!i.deletionDueAt))
          throw new BadRequestException(
            "Restore schools pending deletion before changing their status",
          );
        await tx.institution.updateMany({
          where: { id: { in: ids } },
          data: { status },
        });
      }
      for (const id of ids)
        await audit(tx, a, kind + ".bulk-status", id, { status });
      return { updated: ids.length };
    });
  }
  async settings(a: Actor) {
    this.admin(a);
    const r = await db.platformSetting.findUnique({
      where: { id: "platform" },
    });
    return {
      values: r
        ? platformSettingsSchema.parse(r.values)
        : defaultPlatformSettings,
      lock: r?.lock || 0,
      updatedAt: r?.updatedAt || null,
    };
  }
  async publicSettings() {
    const r = await db.platformSetting.findUnique({
      where: { id: "platform" },
    });
    const v = r
      ? platformSettingsSchema.parse(r.values)
      : defaultPlatformSettings;
    return {
      supportEmail: v.supportEmail,
      supportPhone: v.supportPhone,
      supportNotes: v.supportNotes,
      maintenanceNotice: v.maintenanceNotice,
    };
  }
  async saveSettings(a: Actor, body: unknown) {
    this.admin(a);
    const data = z
      .object({ values: platformSettingsSchema, lock: z.number().int().min(0) })
      .parse(body);
    return db.$transaction(async (tx) => {
      await tx.platformSetting.upsert({
        where: { id: "platform" },
        create: { id: "platform", values: json(defaultPlatformSettings) },
        update: {},
      });
      const updated = await tx.platformSetting.updateMany({
        where: { id: "platform", lock: data.lock },
        data: { values: json(data.values), lock: { increment: 1 } },
      });
      if (updated.count !== 1)
        throw new ConflictException(
          "Settings changed elsewhere. Reload before saving.",
        );
      await audit(tx, a, "platform.settings-updated", "platform", data.values);
      return { values: data.values, lock: data.lock + 1 };
    });
  }
  async onboardingOverview(a: Actor) {
    this.admin(a);
    const orgs = await db.organization.findMany({
      orderBy: { updatedAt: "desc" },
      include: {
        institutions: true,
        subscriptions: true,
      },
    });
    return orgs.map((o) => {
      const checklist = onboardingChecklist(o, o.institutions, o.subscriptions);
      const outstanding = checklist.find((s) => !s.complete);
      return {
        id: o.id,
        name: o.name,
        email: o.email,
        status: o.status,
        currentStep: outstanding?.step || 7,
        progress: Math.round(
          (checklist.filter((s) => s.complete).length / 7) * 100,
        ),
        blockingIssues: outstanding?.blockers || [],
        checklist,
        updatedAt: new Date(
          Math.max(
            o.updatedAt.getTime(),
            ...o.institutions.map((i) => i.updatedAt.getTime()),
            ...o.subscriptions.map((s) => s.updatedAt.getTime()),
          ),
        ),
      };
    });
  }
  admin(a: Actor) {
    if (a.role !== "PLATFORM_ADMIN")
      throw new ForbiddenException("Super Admin access required");
  }
  async organization(a: Actor, id: string, tx: Tx = db) {
    if (a.role !== "PLATFORM_ADMIN" && a.organizationId !== id)
      throw new NotFoundException();
    return tx.organization.findUniqueOrThrow({ where: { id } });
  }
  async institution(a: Actor, id: string, tx: Tx = db) {
    const i = await tx.institution.findFirst({
      where: {
        id,
        ...(a.role === "PLATFORM_ADMIN"
          ? {}
          : {
              organizationId: a.organizationId || "denied",
              status: "ACTIVE",
              organization: { status: "ACTIVE" },
            }),
      },
      
    });
    if (!i) throw new NotFoundException("School unavailable");
    return i;
  }
  async year(a: Actor, id: string, tx: Tx = db) {
    const y = await tx.academicYear.findUnique({ where: { id } });
    if (!y) throw new NotFoundException();
    await this.institution(a, y.institutionId, tx);
    return y;
  }
  async orgs(a: Actor) {
    this.admin(a);
    return db.organization.findMany({
      orderBy: { createdAt: "desc" },
      include: {
        _count: { select: { institutions: true } },
        subscriptions: { select: { status: true } },
        institutions: { select: { id: true, name: true } },
        users: { select: { id: true, name: true, email: true, mustChangePassword: true, createdAt: true } },
      },
    });
  }
  async clientPortal(a: Actor, query: unknown) {
    if (a.role !== "ORG_ADMIN" || !a.organizationId) throw new ForbiddenException("Organization account required");
    return clientDirectory(a.organizationId, query);
  }
  async clientSchool(a: Actor, id: string, selected?: string) {
    if (a.role !== "ORG_ADMIN" || !a.organizationId) throw new ForbiddenException("Organization account required");
    return clientSchool(a.organizationId, id, selected);
  }
  async dashboard(a: Actor) {
    this.admin(a);
    const rows = await this.onboardingOverview(a);
    const organizations = await this.orgs(a);
    const category = (s: string) => rows.filter((o) => organizationCategory(o.status) === s).length;
    return {
      total: rows.length, active: category("ACTIVE"), onboarding: category("ONBOARDING"), inactive: category("INACTIVE"),
      recent: [...rows].sort((a,b) => b.updatedAt.getTime() - a.updatedAt.getTime()).slice(0,8).map((o) => ({
        ...o, _count: organizations.find((r) => r.id === o.id)?._count,
      })),
    };
  }

  async saveOrg(a: Actor, body: unknown, id?: string) {
    this.admin(a);
    const data = orgSchema.parse(body);
    return db.$transaction(async (tx) => {
      const org = id
        ? await tx.organization.update({ where: { id }, data })
        : await tx.organization.create({ data });
      await audit(
        tx,
        a,
        id ? "organization.updated" : "organization.created",
        org.id,
      );
      return org;
    });
  }
  async orgStatus(a: Actor, id: string, body: unknown) {
    this.admin(a);
    const { status } = z
      .object({ status: z.enum(["INACTIVE", "SUSPENDED", "ACTIVE"]) })
      .parse(body);
    return db.$transaction(async (tx) => {
      const o = await tx.organization.findUniqueOrThrow({ where: { id } });
      if (status === "ACTIVE" && !o.activatedAt)
        throw new BadRequestException(
          "Complete onboarding and activate the client first",
        );
      await tx.organization.update({ where: { id }, data: { status } });
      await tx.session.deleteMany({ where: { user: { organizationId: id } } });
      await audit(tx, a, "organization.status", id, { status });
      return { ok: true };
    });
  }
  async institutions(a: Actor) {
    return db.institution.findMany({
      where:
        a.role === "PLATFORM_ADMIN"
          ? {}
          : {
              organizationId: a.organizationId || "denied",
              status: { not: "DELETION_PENDING" },
              organization: { status: "ACTIVE" },
            },
      include: {
        organization: { select: { name: true } },

        years: a.role === "PLATFORM_ADMIN" ? {
          orderBy: { startsAt: "desc" },
          select: {
            id: true,
            label: true,
            publishedRevisionId: true,
            draftRevisionId: true,
            publishedRevision: { select: { status: true } },
          },
        } : false,
      },
      orderBy: { createdAt: "desc" },
    });
  }
  async saveInstitution(a: Actor, body: unknown, id?: string) {
    this.admin(a);
    const { organizationId, ...data } = institutionSchema
      .extend({ organizationId: z.string().uuid() })
      .parse(body);
    await this.organization(a, organizationId);
    return db.$transaction(async (tx) => {
      await lockOrganization(tx, organizationId);
      if (id) {
        await tx.$queryRaw`SELECT id FROM "Institution" WHERE id=${id} FOR UPDATE`;
        const old = await this.institution(a, id, tx);
        if (old.organizationId !== organizationId) throw new BadRequestException("School ownership cannot change");
        if (old.deletionDueAt) throw new BadRequestException("Restore the school before editing");
        const removedBoards = old.boards.filter((b) => !data.boards.includes(b));
        if (removedBoards.length && await tx.academicYear.count({ where: { institutionId: id } }))
          throw new BadRequestException("Registered boards with academic years cannot be removed");
      }
      const result = id
        ? await tx.institution.update({ where: { id }, data })
        : await tx.institution.create({ data: { ...data, organizationId } });
      // Registration owns affiliations. Extend editable drafts only; publications remain immutable.
      if (id) {
        const years = await tx.academicYear.findMany({ where: { institutionId: id, draftRevisionId: { not: null } }, orderBy: { id: "asc" } });
        for (const year of years) {
          await tx.$queryRaw`SELECT id FROM "AcademicYear" WHERE id=${year.id} FOR UPDATE`;
          const draft = await readConfig(tx, year.draftRevisionId!);
          const missing = result.boards.filter((name) => !draft.boards.some((board) => board.name === name));
          if (missing.length) {
            draft.boards.push(...(draft.resolverVersion === 2 ? adoptScheduling(emptyConfig(missing, randomUUID),randomUUID) : emptyConfig(missing, randomUUID)).boards);
            await writeConfig(tx, year.draftRevisionId!, draft);
            await tx.revision.update({ where: { id: year.draftRevisionId! }, data: { lock: { increment: 1 } } });
          }
        }
      }
      await audit(
        tx,
        a,
        id ? "institution.updated" : "institution.created",
        result.id,
      );
      return result;
    }, { timeout: 30000 });
  }
  async institutionAction(a: Actor, id: string, body: unknown) {
    this.admin(a);
    const { action, confirmation } = z
      .object({
        action: z.enum(["deactivate", "reactivate", "delete", "restore"]),
        confirmation: z.string().optional(),
      })
      .parse(body);
    return db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Institution" WHERE id=${id} FOR UPDATE`;
      const i = await this.institution(a, id, tx);
      let data: Prisma.InstitutionUpdateInput = {};
      if (action === "delete") {
        if (confirmation !== i.name)
          throw new BadRequestException("Type the school name to confirm");
        if (i.deletionDueAt) return i;
        data = {
          status: "DELETION_PENDING",
          preDeletionStatus: i.status,
          deletionRequestedAt: new Date(),
          deletionDueAt: deletionDue(new Date()),
        };
      } else if (action === "restore") {
        if (!i.deletionDueAt || i.deletionDueAt <= new Date())
          throw new BadRequestException("The recovery period has ended");
        data = {
          status: i.preDeletionStatus || "INACTIVE",
          deletionRequestedAt: null,
          deletionDueAt: null,
          preDeletionStatus: null,
        };
      } else {
        if (i.deletionDueAt)
          throw new BadRequestException("Restore pending deletion first");
        data = { status: action === "deactivate" ? "INACTIVE" : "ACTIVE" };
      }
      const updated = await tx.institution.update({ where: { id }, data });
      await audit(tx, a, `institution.${action}`, id, {
        deletionDueAt: updated.deletionDueAt,
      });
      return updated;
    });
  }
  async organizationProfile(a: Actor) {
    if (!a.organizationId) throw new ForbiddenException("An organization account is required");
    return db.organization.findUniqueOrThrow({ where: { id: a.organizationId },
      select: { id: true, name: true, legalName: true, registration: true, address: true, city: true, state: true, postalCode: true, contactName: true, phone: true, email: true, status: true,
        subscriptions: { select: { id: true, reference: true, status: true, startsAt: true, endsAt: true, classroomLimit: true, userLimit: true }, orderBy: { startsAt: "desc" } } } });
  }
  async subscriptions(a: Actor) {
    this.admin(a);
    return db.subscription.findMany({
      include: {
        organization: { select: { name: true } },

      },
      orderBy: { createdAt: "desc" },
    });
  }
  async saveSubscription(a: Actor, body: unknown, id?: string) {
    this.admin(a);
    const data = subSchema.parse(body);
    await this.organization(a, data.organizationId);
    return db.$transaction(async (tx) => {
      await lockOrganization(tx, data.organizationId);
      if (id) {
        const old = await tx.subscription.findUniqueOrThrow({ where: { id } });
        if (old.organizationId !== data.organizationId) throw new BadRequestException("Subscription ownership cannot change");
      }
      if (data.status === "ACTIVE") {
        const overlap = await tx.subscription.findFirst({ where: {
          organizationId: data.organizationId, status: "ACTIVE", ...(id ? { id: { not: id } } : {}),
          startsAt: { lte: new Date(data.endsAt) }, endsAt: { gte: new Date(data.startsAt) },
        } });
        if (overlap) throw new ConflictException("Active contract dates overlap another organization subscription. Edit or suspend that contract first.");
      }
      const result = id ? await tx.subscription.update({ where: { id }, data }) : await tx.subscription.create({ data });
      await audit(tx, a, "subscription.saved", result.id, { classroomLimit: data.classroomLimit, userLimit: data.userLimit, amount: data.amount });
      return result;
    });
  }
  async onboarding(a: Actor, id: string, body: unknown) {
    this.admin(a);
    const { step } = z
      .object({ step: z.number().int().min(1).max(5) })
      .parse(body);
    return db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Organization" WHERE id=${id} FOR UPDATE`;
      const o = await tx.organization.findUniqueOrThrow({ where: { id } });
      const institutions = await tx.institution.findMany({
        where: { organizationId: id },
      });
      const subscriptions = await tx.subscription.findMany({
        where: { organizationId: id },

      });
      const checklist = onboardingChecklist(o, institutions, subscriptions);
      if (step > 1 && !checklist[step - 2].complete)
        throw new BadRequestException(
          "Complete and validate the previous step first",
        );
      if (checklist[step - 1].blockers.length)
        throw new BadRequestException(checklist[step - 1].blockers.join("; "));
      const completedSteps = [...new Set([...o.completedSteps, step])];
      const result = await tx.organization.update({
        where: { id },
        data: {
          completedSteps,
          onboardingStep: Math.max(o.onboardingStep, step + 1),
          status: o.activatedAt ? o.status : "ONBOARDING",
        },
      });
      await audit(tx, a, "onboarding.step-completed", id, { step });
      return result;
    });
  }
  async activate(a: Actor, id: string, regenerate = false) {
    this.admin(a);
    const temporaryPassword = randomBytes(24).toString("base64url") + "aA1!";
    const passwordHash = await argon2.hash(temporaryPassword, {
      type: argon2.argon2id,
    });
    return db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Organization" WHERE id=${id} FOR UPDATE`;
      const o = await tx.organization.findUniqueOrThrow({ where: { id } });
      if (![1, 2, 3, 4, 5].every((s) => o.completedSteps.includes(s)))
        throw new BadRequestException("Complete onboarding steps 1–5");
      if (o.activatedAt && !regenerate)
        throw new ConflictException(
          "Already activated. Use Regenerate Credentials explicitly.",
        );
      const institutions = await tx.institution.findMany({
        where: { organizationId: id },
        
      });
      const subscriptions = await tx.subscription.findMany({ where: { organizationId: id } });
      const checklist = onboardingChecklist(o, institutions, subscriptions);
      const blockers = checklist.slice(0, 5).flatMap((step) => step.blockers);
      if (blockers.length) throw new BadRequestException(blockers.join("; "));
      const contract = await activeContract(tx, id);
      if (!institutions.length || institutions.some((i) => !i.logo || !i.officer || !i.phone || !i.email) ||
          !contract || contract.userLimit < 1 || !["SIGNED", "EXCEPTION"].includes(contract.agreementStatus) || !["PAID", "EXCEPTION"].includes(contract.paymentStatus))
        throw new BadRequestException("School identity, organization subscription, user allowance, agreement and payment checks must all pass");
      const user = await tx.user.upsert({
        where: { organizationId: id },
        create: {
          email: o.email,
          name: o.contactName,
          passwordHash,
          organizationId: id,
          role: "ORG_ADMIN",
        },
        update: {
          email: o.email,
          name: o.contactName,
          passwordHash,
          mustChangePassword: true,
        },
      });
      await tx.session.deleteMany({ where: { userId: user.id } });
      await tx.organization.update({
        where: { id },
        data: {
          status: "ACTIVE",
          activatedAt: o.activatedAt || new Date(),
          onboardingStep: 7,
          completedSteps: [1, 2, 3, 4, 5, 6],
        },
      });
      await audit(
        tx,
        a,
        regenerate ? "credentials.regenerated" : "client.activated",
        id,
      );
      return {
        email: user.email,
        temporaryPassword,
        loginUrl: `${process.env.WEB_ORIGIN || "http://localhost:3000"}/?portal=organization`,
      };
    });
  }
  async years(a: Actor, institutionId: string) {
    await this.institution(a, institutionId);
    return db.academicYear.findMany({
      where: { institutionId },
      include: {
        publishedRevision: {
          select: { sequence: true, status: true, warnings: true },
        },
        draftRevision: { select: { sequence: true, lock: true } },
      },
      orderBy: { startsAt: "desc" },
    });
  }
  async createYear(a: Actor, institutionId: string, body: unknown) {
    const data = z
      .object({
        label: text.min(1),
        start: z.string().refine(validDate),
        end: z.string().refine(validDate),
        copyFrom: z.string().uuid().optional(),
        resolverVersion: z.literal(2).optional(),
        anchors: z.enum(["keep", "drop", "rebase"]).default("keep"),
        overlapReason: z.string().trim().min(10).max(1000).optional(),
      })
      .refine(
        (d) =>
          d.end > d.start &&
          Date.parse(d.end) - Date.parse(d.start) <= 550 * 86400000,
        "Year must end after its start and last at most 550 days",
      )
      .parse(body);
    return db.$transaction(async (tx) => {
      const identity = await this.institution(a, institutionId, tx);
      await lockOrganization(tx, identity.organizationId);
      await tx.$queryRaw`SELECT id FROM "Institution" WHERE id=${institutionId} FOR UPDATE`;
      const i = await this.institution(a, institutionId, tx);
      const overlaps = await tx.academicYear.findMany({ where: { institutionId, startsAt: { lte: new Date(data.end) }, endsAt: { gte: new Date(data.start) } }, select: { id: true, label: true } });
      if (overlaps.length && !data.overlapReason) throw new BadRequestException("Academic-year dates overlap an existing year. Provide a deliberate overlap exception reason (at least 10 characters).");
      let c = emptyConfig(i.boards, randomUUID);
      if (data.resolverVersion) c = adoptScheduling(c, randomUUID);
      if (data.copyFrom) {
        const old = await this.year(a, data.copyFrom, tx);
        if (old.institutionId !== institutionId)
          throw new BadRequestException(
            "Copy source must belong to the selected school",
          );
        if (!old.publishedRevisionId && !old.draftRevisionId)
          throw new BadRequestException("Copy source is empty");
        c = copyYear(
          await readConfig(
            tx,
            (old.publishedRevisionId || old.draftRevisionId)!,
          ), { anchors: data.anchors, start: data.start },
        );
      }
      const additionalBoards = emptyConfig(i.boards.filter((name) => !c.boards.some((b) => b.name === name)), randomUUID);
      c.boards.push(...(c.resolverVersion===2 ? adoptScheduling(additionalBoards,randomUUID) : additionalBoards).boards);
      const y = await tx.academicYear.create({
        data: {
          institutionId,
          label: data.label,
          startsAt: new Date(data.start),
          endsAt: new Date(data.end),
        },
      });
      const r = await tx.revision.create({
        data: {
          yearId: y.id,
          sequence: 1,
          summary: data.copyFrom
            ? "Copied year; dates and recurring rules require review"
            : "New academic year",
        },
      });
      await assertClassroomChange(tx, i.organizationId, y.id, { boards: [] }, c);
      await writeConfig(tx, r.id, c);
      await tx.academicYear.update({
        where: { id: y.id },
        data: { draftRevisionId: r.id },
      });
      await audit(tx, a, "academic-year.created", y.id, { anchors: data.anchors, overlaps, overlapReason: data.overlapReason || null });
      return y;
    }, { timeout: 30000 });
  }
  async config(a: Actor, yearId: string, revisionId?: string) {
    const y = await this.year(a, yearId);
    const id = revisionId || y.draftRevisionId || y.publishedRevisionId;
    if (!id) throw new NotFoundException();
    const r = await db.revision.findFirstOrThrow({ where: { id, yearId } });
    return {
      year: y,
      revision: r,
      config: await readConfig(db, id),
      license: await organizationUsage(db, (await this.institution(a, y.institutionId)).organizationId),
      published: y.publishedRevisionId
        ? await readConfig(db, y.publishedRevisionId)
        : null,
    };
  }
  async draft(a: Actor, yearId: string, body: unknown) {
    const { restoreRevisionId } = z
      .object({ restoreRevisionId: z.string().uuid().optional() })
      .parse(body);
    return db.$transaction(async (tx) => {
      const initialYear = await this.year(a, yearId, tx);
      const owner = await this.institution(a, initialYear.institutionId, tx);
      await lockOrganization(tx, owner.organizationId);
      await tx.$queryRaw`SELECT id FROM "AcademicYear" WHERE id=${yearId} FOR UPDATE`;
      const y = await this.year(a, yearId, tx);
      if (y.draftRevisionId)
        throw new ConflictException("A working draft already exists");
      const source = restoreRevisionId || y.publishedRevisionId;
      if (!source) throw new BadRequestException("No source configuration");
      const old = await tx.revision.findFirstOrThrow({
        where: { id: source, yearId, status: { not: "DRAFT" } },
      });
      const latest = await tx.revision.aggregate({
        where: { yearId },
        _max: { sequence: true },
      });
      const r = await tx.revision.create({
        data: {
          yearId,
          sequence: (latest._max.sequence || 0) + 1,
          summary: restoreRevisionId
            ? `Restored from version ${old.sequence}`
            : "Working draft",
        },
      });
      const restored = await readConfig(tx, source);
      const additionalBoards = emptyConfig(owner.boards.filter((name) => !restored.boards.some((b) => b.name === name)), randomUUID);
      restored.boards.push(...(restored.resolverVersion===2 ? adoptScheduling(additionalBoards,randomUUID) : additionalBoards).boards);
      await assertClassroomChange(tx, owner.organizationId, yearId, y.publishedRevisionId ? await readConfig(tx, y.publishedRevisionId) : { boards: [] }, restored);
      await writeConfig(tx, r.id, restored);
      await tx.academicYear.update({
        where: { id: yearId },
        data: { draftRevisionId: r.id },
      });
      await audit(tx, a, "structure.draft-created", yearId, { source });
      return r;
    }, { timeout: 30000 });
  }
  async saveConfig(a: Actor, yearId: string, body: unknown) {
    const { config, lock, revisionId } = z
      .object({ config: configSchema, lock: z.number().int(), revisionId: z.string().uuid().optional() })
      .parse(body);
    return db.$transaction(
      async (tx) => {
        const y0 = await this.year(a, yearId, tx);
        const owner = await this.institution(a, y0.institutionId, tx);
        await lockOrganization(tx, owner.organizationId);
        await tx.$queryRaw`SELECT id FROM "Institution" WHERE id=${y0.institutionId} FOR UPDATE`;
        await tx.$queryRaw`SELECT id FROM "AcademicYear" WHERE id=${yearId} FOR UPDATE`;
        const y = await this.year(a, yearId, tx);
        const i = await this.institution(a, y.institutionId, tx);
        if (!y.draftRevisionId)
          throw new BadRequestException(
            "Create a working draft before editing",
          );
        const r = await tx.revision.findUniqueOrThrow({
          where: { id: y.draftRevisionId },
        });
        if (revisionId && r.id !== revisionId) throw new ConflictException("The working draft was replaced. Reload before saving.");
        if (r.lock !== lock)
          throw new ConflictException(
            "This draft changed elsewhere. Reload before saving.",
          );
        if (
          config.boards.some((b) => !i.boards.includes(b.name)) ||
          i.boards.some((b) => !config.boards.some((x) => x.name === b))
        )
          throw new BadRequestException(
            "Boards must match the registered affiliations",
          );
        const old = await readConfig(tx, r.id);
        if (old.resolverVersion === 2 && config.resolverVersion !== 2) throw new BadRequestException("A three-part scheduling draft cannot downgrade its resolver. Restore an earlier revision as a separate draft instead.");
        try { assertStableOwnership(old, config); } catch (error) { throw new BadRequestException((error as Error).message); }
        await assertClassroomChange(tx, i.organizationId, yearId, old, config);
        const refs = review(
          config,
          Number.MAX_SAFE_INTEGER,
          y.startsAt.toISOString().slice(0, 10),
          y.startsAt.toISOString().slice(0, 10),
        ).filter((x) =>
          /invalid section|invalid target|duplicate/i.test(x.message),
        );
        if (refs.some((x) => x.severity === "error"))
          throw new BadRequestException(refs.map((x) => x.message).join("; "));
        await writeConfig(tx, r.id, config);
        await tx.revision.update({
          where: { id: r.id },
          data: { lock: { increment: 1 } },
        });
        const changes = configurationChanges(old, config);
        if (changes.length) await audit(tx, a, "structure.updated", yearId, { revisionId: r.id, resolverVersion: config.resolverVersion || 1, changes });
        const reopenings=config.boards.flatMap(b=>b.events.filter(e=>e.overridesHoliday && e.kind==="working" && e.rule.type==="date").map(e=>({...e,ownerBoardId:b.id})));
        const prior=new Map(old.boards.flatMap(b=>b.events.map(e=>[e.id,JSON.stringify(e)] as const)));
        for(const e of reopenings) { const {ownerBoardId,...event}=e; if(prior.get(e.id)!==JSON.stringify(event)) await audit(tx,a,"calendar.reopening-authorized",yearId,{revisionId:r.id,eventId:e.id,ownerBoardId,target:e.target,date:e.rule.date}); }
        return { lock: r.lock + 1, savedAt: new Date(), license: await organizationUsage(tx, i.organizationId) };
      },
      { timeout: 30000 },
    );
  }
  async academicPresets() {
    const saved = await db.platformSetting.findUnique({ where: { id: "platform" } });
    return (saved ? platformSettingsSchema.parse(saved.values) : defaultPlatformSettings).academicPresets;
  }
  async presetPreview(a: Actor, yearId: string, body: unknown, apply = false) {
    const input = z.object({ boardId: z.string().uuid(), selection: presetSelectionSchema, lock: z.number().int().min(0), revisionId: z.string().uuid().optional() }).parse(body);
    const saved = await this.config(a, yearId);
    if (!saved.year.draftRevisionId || saved.revision.status !== "DRAFT") throw new BadRequestException("Create a working draft before applying suggested structure");
    if (input.revisionId && input.revisionId !== saved.revision.id) throw new ConflictException("The working draft was replaced. Reload the suggestions.");
    if (saved.revision.lock !== input.lock) throw new ConflictException("This draft changed. Reload the suggested structure preview before applying it.");
    let result: ReturnType<typeof applyAcademicPreset>;
    try { result = applyAcademicPreset(saved.config, input.boardId, input.selection, randomUUID); } catch (error) { throw new BadRequestException((error as Error).message); }
    const impact = { ...configurationImpact(saved.config, result.config), effective: effectiveImpact(saved.config,result.config,saved.year.startsAt.toISOString().slice(0,10),saved.year.endsAt.toISOString().slice(0,10)) };
    if (apply) {
      const savedResult = await this.saveConfig(a, yearId, { config: result.config, lock: input.lock, revisionId: saved.revision.id });
      return { ...savedResult, createdGrades: result.createdGrades, reusedGrades: result.reusedGrades, createdSections: result.createdSections, impact };
    }
    return { createdGrades: result.createdGrades, reusedGrades: result.reusedGrades, createdSections: result.createdSections, impact, lock: saved.revision.lock };
  }
  async impactPreview(a: Actor, yearId: string, body: unknown) {
    const input = z.object({ config: configSchema, lock: z.number().int().min(0), revisionId: z.string().uuid().optional() }).parse(body);
    const saved = await this.config(a, yearId);
    if (!saved.year.draftRevisionId || saved.revision.status !== "DRAFT") throw new BadRequestException("Create a working draft before previewing changes");
    if (input.revisionId && input.revisionId !== saved.revision.id) throw new ConflictException("The working draft was replaced. Reload before previewing changes.");
    if (saved.revision.lock !== input.lock) throw new ConflictException("This draft changed. Reload before previewing changes.");
    try { assertStableOwnership(saved.config, input.config); } catch (error) { throw new BadRequestException((error as Error).message); }
    return { ...configurationImpact(saved.config, input.config), effective: effectiveImpact(saved.config,input.config,saved.year.startsAt.toISOString().slice(0,10),saved.year.endsAt.toISOString().slice(0,10)) };
  }
  async rulePreview(a: Actor, yearId: string, body: unknown) {
    const year = await this.year(a, yearId);
    const { rule } = z.object({ rule: ruleSchema }).parse(body);
    const dates = recurrenceDates(rule, year.startsAt.toISOString().slice(0, 10), year.endsAt.toISOString().slice(0, 10));
    return { dates, count: dates.length, start: year.startsAt.toISOString().slice(0, 10), end: year.endsAt.toISOString().slice(0, 10) };
  }
  async preview(a: Actor, yearId: string, body: unknown) {
    const y = await this.year(a, yearId);
    const data = z.object({
      board: boardSchema,
      config: configSchema.optional(),
      dates: z.array(z.string().refine(validDate)).min(1).max(32),
      filter: z.object({ sectionId: z.string().optional(), gradeId: z.string().optional(), classroomId: z.string().optional() }).default({}),
    }).parse(body);
    const i = await this.institution(a, y.institutionId);
    if (!i.boards.includes(data.board.name)) throw new BadRequestException("Board is not registered for this school");
    const start = y.startsAt.toISOString().slice(0,10), end = y.endsAt.toISOString().slice(0,10);
    if (data.dates.some((d) => d < start || d > end)) throw new BadRequestException("Preview dates must fall within the academic year");
    const stored = data.config || (await this.config(a, yearId)).config;
    const config = { ...stored, boards: stored.boards.map((b) => b.id === data.board.id ? data.board : b) };
    if (!config.boards.some((b) => b.id === data.board.id) || config.boards.some((b) => !i.boards.includes(b.name))) throw new BadRequestException("Preview boards must belong to this school");
    const rooms = selectedClassrooms(data.board, data.filter);
    return data.dates.map((date) => ({ date, ...calendarDay(data.board, rooms, date, config) }));
  }
  async calendarSummary(a: Actor, yearId: string, body: unknown) {
    const stored = await this.config(a, yearId);
    const data = z.object({ config: configSchema.optional(), boardId: z.string().uuid().optional(),
      filter: z.object({ sectionId: z.string().optional(), gradeId: z.string().optional(), classroomId: z.string().optional() }).default({}),
    }).parse(body);
    const config = data.config || stored.config;
    const school = await this.institution(a, stored.year.institutionId);
    if (config.boards.some((b) => !school.boards.includes(b.name))) throw new BadRequestException("Calendar boards must belong to this school");
    if (data.boardId && !config.boards.some((b) => b.id === data.boardId)) throw new BadRequestException("Board does not belong to this school year");
    return calendarSummary(config, stored.year.startsAt.toISOString().slice(0, 10), stored.year.endsAt.toISOString().slice(0, 10), data.boardId, data.filter);
  }
  async review(a: Actor, yearId: string) {
    const { year, config, published } = await this.config(a, yearId);
    const i = await this.institution(a, year.institutionId);
    const issues = review(
      config,
      Number.MAX_SAFE_INTEGER,
      year.startsAt.toISOString().slice(0, 10),
      year.endsAt.toISOString().slice(0, 10),
    );
    if (!i.logo || !i.registration || !i.name)
      issues.push({
        severity: "error",
        message: "School registration and logo are mandatory",
      });
    const license = await organizationUsage(db, i.organizationId);
    if (license.overLimit) issues.push({ severity: "warning", message: `Organization exceeds its classroom allowance (${license.used} / ${license.limit}). Additional classrooms are blocked.` });
    return {
      changes: configurationChanges(published, config),
      impact: { ...configurationImpact(published, config), effective: effectiveImpact(published,config,year.startsAt.toISOString().slice(0,10),year.endsAt.toISOString().slice(0,10)) },
      issues,
      classrooms: countClassrooms(config),
      license,
    };
  }
  async publish(a: Actor, yearId: string, body: unknown) {
    const { lock, summary, revisionId } = z
      .object({
        lock: z.number().int(),
        revisionId: z.string().uuid().optional(),
        summary: z.string().trim().min(1).max(1000),
      })
      .parse(body);
    return db.$transaction(
      async (tx) => {
        const y0 = await this.year(a, yearId, tx);
        const owner = await this.institution(a, y0.institutionId, tx);
        await lockOrganization(tx, owner.organizationId);
        await tx.$queryRaw`SELECT id FROM "Institution" WHERE id=${y0.institutionId} FOR UPDATE`;
        await tx.$queryRaw`SELECT id FROM "AcademicYear" WHERE id=${yearId} FOR UPDATE`;
        const y = await this.year(a, yearId, tx);
        const i = await this.institution(a, y.institutionId, tx);
        if (!y.draftRevisionId)
          throw new BadRequestException("No working draft");
        const r = await tx.revision.findUniqueOrThrow({
          where: { id: y.draftRevisionId },
        });
        if (r.status !== "DRAFT") throw new ConflictException("Create a working draft before publishing.");
        if (revisionId && r.id !== revisionId) throw new ConflictException("The working draft was replaced. Review it again before publishing.");
        if (r.lock !== lock)
          throw new ConflictException("Review the latest saved draft");
        const s = await activeContract(tx, i.organizationId);
        if (!s) throw new BadRequestException("An active, valid organization subscription is required");
        const config = await readConfig(tx, r.id);
        const issues = review(
          config,
          Number.MAX_SAFE_INTEGER,
          y.startsAt.toISOString().slice(0, 10),
          y.endsAt.toISOString().slice(0, 10),
        );
        const usage = await organizationUsage(tx, i.organizationId);
        if (usage.overLimit) issues.push({ severity: "warning", message: `Organization exceeds its classroom allowance (${usage.used} / ${usage.limit}). Existing edits and removals are permitted; new classrooms are blocked.` });
        if (!i.logo)
          issues.push({
            severity: "error",
            message: "School logo is mandatory",
          });
        if (issues.some((x) => x.severity === "error"))
          throw new BadRequestException({
            message: "Resolve blocking errors before publication",
            issues,
          });
        await tx.revision.update({
          where: { id: r.id },
          data: {
            status: issues.length ? "INCOMPLETE_ACTIVE" : "ACTIVE",
            summary,
            warnings: json(issues),
            publishedAt: new Date(),
          },
        });
        await tx.academicYear.update({
          where: { id: yearId },
          data: { publishedRevisionId: r.id, draftRevisionId: null },
        });
        await audit(tx, a, "structure.published", yearId, {
          changes: configurationChanges(
            y.publishedRevisionId
              ? await readConfig(tx, y.publishedRevisionId)
              : null,
            config,
          ),
          previousPublishedRevisionId: y.publishedRevisionId,
          newPublishedRevisionId: r.id,
          affected: configurationImpact(y.publishedRevisionId ? await readConfig(tx,y.publishedRevisionId) : null,config),
          effective: effectiveImpact(y.publishedRevisionId ? await readConfig(tx,y.publishedRevisionId) : null,config,y.startsAt.toISOString().slice(0,10),y.endsAt.toISOString().slice(0,10)),
          revision: r.sequence,
          classrooms: countClassrooms(config),
          warnings: issues.length,
        });
        return { ok: true, issues };
      },
      { timeout: 60000 },
    );
  }
  async publishedOutput(a: Actor, yearId: string, query: unknown) {
    const input=z.object({start:z.string().refine(validDate).optional(),end:z.string().refine(validDate).optional(),classroomId:z.string().uuid().optional()}).parse(query);
    const year=await this.year(a,yearId);
    if(!year.publishedRevisionId) throw new NotFoundException("No active published configuration");
    const school=await this.institution(a,year.institutionId);
    const config=await readConfig(db,year.publishedRevisionId);
    const start=input.start||year.startsAt.toISOString().slice(0,10);
    const end=input.end||new Date(Math.min(Date.parse(start)+30*86400000,year.endsAt.getTime())).toISOString().slice(0,10);
    if(start>end || start<year.startsAt.toISOString().slice(0,10) || end>year.endsAt.toISOString().slice(0,10) || Date.parse(end)-Date.parse(start)>30*86400000) throw new BadRequestException("Request up to 31 inclusive dates within the academic year");
    if(input.classroomId && !config.boards.some(b=>b.grades.some(g=>g.classrooms.some(c=>c.id===input.classroomId)))) throw new NotFoundException("Published classroom unavailable");
    return publishedOutput(config,{organizationId:school.organizationId,schoolId:school.id,academicYearId:year.id,publishedRevisionId:year.publishedRevisionId,academicYearStart:year.startsAt.toISOString().slice(0,10),academicYearEnd:year.endsAt.toISOString().slice(0,10)},start,end,input.classroomId);
  }
  async history(a: Actor, yearId: string) {
    await this.year(a, yearId);
    return db.revision.findMany({
      where: { yearId, status: { not: "DRAFT" } },
      select: {
        id: true,
        sequence: true,
        status: true,
        summary: true,
        publishedAt: true,
        warnings: true,
      },
      orderBy: { sequence: "desc" },
    });
  }
  async discard(a: Actor, yearId: string, body: unknown) {
    const { lock, revisionId } = z.object({ lock: z.number().int().min(0), revisionId: z.string().uuid().optional() }).parse(body);
    return db.$transaction(async (tx) => {
      const initialYear = await this.year(a, yearId, tx);
      const owner = await this.institution(a, initialYear.institutionId, tx);
      await lockOrganization(tx, owner.organizationId);
      await tx.$queryRaw`SELECT id FROM "AcademicYear" WHERE id=${yearId} FOR UPDATE`;
      const y = await this.year(a, yearId, tx);
      if (!y.draftRevisionId || !y.publishedRevisionId)
        throw new BadRequestException(
          "Only changes to a published configuration can be discarded",
        );
      const draft = await tx.revision.findUniqueOrThrow({ where: { id: y.draftRevisionId } });
      if (revisionId && draft.id !== revisionId) throw new ConflictException("The working draft was replaced. Reload before discarding it.");
      if (draft.lock !== lock) throw new ConflictException("This draft has newer changes. Reload before discarding it.");
      await tx.academicYear.update({
        where: { id: yearId },
        data: { draftRevisionId: null },
      });
      await tx.revision.delete({ where: { id: y.draftRevisionId } });
      await audit(tx, a, "structure.draft-discarded", yearId);
      return { ok: true };
    });
  }
  async request(a: Actor, body: unknown) {
    const data = z
      .object({
        institutionId: z.string().uuid(),
        proposed: institutionSchema
          .partial()
          .strict()
          .refine(
            (v) => Object.keys(v).length > 0,
            "Choose at least one registration field",
          ),
        reason: z.string().trim().min(5).max(2000),
      })
      .parse(body);
    const i = await this.institution(a, data.institutionId);
    return db.changeRequest.create({
      data: {
        ...data,
        proposed: json(data.proposed),
        organizationId: i.organizationId,
      },
    });
  }
  async requests(a: Actor) {
    return db.changeRequest.findMany({
      where:
        a.role === "PLATFORM_ADMIN"
          ? {}
          : { organizationId: a.organizationId || "denied" },
      include: { organization: { select: { name: true } } },
      orderBy: { createdAt: "desc" },
    });
  }
  async resolveRequest(a: Actor, id: string, body: unknown) {
    this.admin(a);
    const data = z
      .object({ approve: z.boolean(), resolution: z.string().min(1).max(2000) })
      .parse(body);
    return db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "ChangeRequest" WHERE id=${id} FOR UPDATE`;
      const r = await tx.changeRequest.findUniqueOrThrow({ where: { id } });
      if (r.status !== "PENDING")
        throw new ConflictException("Request already resolved");
      if (data.approve) {
        await lockOrganization(tx, r.organizationId);
        await tx.$queryRaw`SELECT id FROM "Institution" WHERE id=${r.institutionId} FOR UPDATE`;
        const current = await tx.institution.findUniqueOrThrow({
          where: { id: r.institutionId },
        });
        if (current.organizationId !== r.organizationId || current.deletionDueAt) throw new BadRequestException("School unavailable for approval");
        const proposed = institutionSchema.parse({
          ...current,
          ...(r.proposed as object),
        });
        if (
          current.boards.some((b) => !proposed.boards.includes(b)) &&
          (await tx.academicYear.count({
            where: { institutionId: current.id },
          }))
        )
          throw new BadRequestException(
            "Cannot remove a board with academic configuration history",
          );
        await tx.institution.update({
          where: { id: current.id },
          data: proposed,
        });
        const years = await tx.academicYear.findMany({ where: { institutionId: current.id, draftRevisionId: { not: null } }, orderBy: { id: "asc" } });
        for (const year of years) {
          await tx.$queryRaw`SELECT id FROM "AcademicYear" WHERE id=${year.id} FOR UPDATE`;
          const draft = await readConfig(tx, year.draftRevisionId!);
          const missing = proposed.boards.filter((name) => !draft.boards.some((board) => board.name === name));
          if (missing.length) {
            draft.boards.push(...(draft.resolverVersion === 2 ? adoptScheduling(emptyConfig(missing, randomUUID),randomUUID) : emptyConfig(missing, randomUUID)).boards);
            await writeConfig(tx, year.draftRevisionId!, draft);
            await tx.revision.update({ where: { id: year.draftRevisionId! }, data: { lock: { increment: 1 } } });
          }
        }
      }
      const result = await tx.changeRequest.update({
        where: { id },
        data: {
          status: data.approve ? "APPROVED" : "REJECTED",
          resolution: data.resolution,
          resolvedAt: new Date(),
        },
      });
      await audit(tx, a, "request.resolved", id, { status: result.status });
      return result;
    }, { timeout: 30000 });
  }
  private organizationAdmin(a: Actor) {
    if (a.role !== "ORG_ADMIN" || !a.organizationId)
      throw new ForbiddenException("Organization account required");
    return a.organizationId;
  }
  private async computeWorkloadReview(tx: Tx, a: Actor, yearId: string, revisionId?: string) {
    const year = await this.year(a, yearId, tx);
    const school = await this.institution(a, year.institutionId, tx);
    const workspace = await tx.workloadWorkspace.findUniqueOrThrow({ where: { academicYearId: yearId }, include: { draftRevision: true, approvedRevision: true } });
    const revision = revisionId
      ? await tx.workloadRevision.findFirst({ where: { id: revisionId, workspaceId: workspace.id } })
      : workspace.draftRevision || workspace.approvedRevision;
    if (!revision) throw new BadRequestException("A workload revision is required");
    const config = workloadConfigSchema.parse(revision.config);
    const structure = await readConfig(tx, revision.sourceStructureRevisionId);
    const roomContext: Record<string, { boardId: string; gradeId: string }> = {};
    for (const board of structure.boards) for (const grade of board.grades.filter((row) => row.active)) for (const room of grade.classrooms.filter((row) => row.active)) roomContext[room.id] = { boardId: board.id, gradeId: grade.id };
    const validClassroomIds = new Set(Object.keys(roomContext));
    const offeringContext = Object.fromEntries(config.offerings.map((row) => [row.id, roomContext[row.classroomId] || {}]));
    const annualDifferences: Record<string, number> = {};
    const exceptionalGapOfferingIds = new Set<string>();
    const serverIssues: WorkloadIssue[] = [];
    for (const classroomId of validClassroomIds) {
      const capacity = classroomCapacity(structure, classroomId, year.startsAt.toISOString().slice(0, 10), year.endsAt.toISOString().slice(0, 10));
      const offerings = config.offerings.filter((row) => row.classroomId === classroomId);
      for (const offering of offerings) {
        const projection = offeringProjection(offering, capacity);
        annualDifferences[offering.id] = Math.round(projection.difference);
        if (projection.issues.some((message) => message.includes("exceptional demand exceeds"))) exceptionalGapOfferingIds.add(offering.id);
      }
      const durations = new Set([...Object.keys(capacity.standard.counts).map(Number), ...offerings.flatMap((row) => row.demands.map((demand) => demand.duration))]);
      for (const duration of durations) {
        const available = capacity.standard.counts[String(duration)] || 0;
        const compulsory = offerings.filter((row) => row.classification === "COMPULSORY").reduce((sum, row) => sum + (row.demands.find((demand) => demand.duration === duration)?.count || 0), 0);
        const pools = new Map<string, { sequential: boolean; counts: number[] }>();
        for (const row of offerings.filter((candidate) => candidate.classification === "ELECTIVE")) {
          const pool = pools.get(row.electivePool || `unresolved:${row.id}`) || { sequential: row.sequentialElective, counts: [] };
          pool.counts.push(row.demands.find((demand) => demand.duration === duration)?.count || 0); pool.sequential ||= row.sequentialElective; pools.set(row.electivePool || `unresolved:${row.id}`, pool);
        }
        const allocated = compulsory + [...pools.values()].reduce((sum, pool) => sum + (pool.sequential ? pool.counts.reduce((left, right) => left + right, 0) : Math.max(0, ...pool.counts)), 0);
        if (allocated === available) continue;
        const code = allocated > available ? "SUBJECT_DURATION_OVERALLOCATED" : "SUBJECT_DURATION_UNALLOCATED";
        const key = `${code}:CLASSROOM:${classroomId}:${duration}`;
        serverIssues.push({ key, factsHash: `${key}|${available}|${allocated}`, code, severity: "BLOCKER", entityType: "CLASSROOM", entityId: classroomId, message: allocated > available ? `${allocated - available} too many ${duration}-minute periods are allocated.` : `${available - allocated} ${duration}-minute periods remain without an explicit activity.`, suggestion: "Return to Subject Allocation and reconcile this duration.", link: { tab: "Subject Allocation", entityId: classroomId } });
      }
    }
    const issues = reviewWorkloadConfig(config, { validClassroomIds, offeringContext, annualDifferences, exceptionalGapOfferingIds });
    if (revision.sourceStructureRevisionId !== year.publishedRevisionId) {
      const key = `STRUCTURE_REVISION_STALE:WORKSPACE:${workspace.id}`;
      issues.push({ key, factsHash: `${key}|${revision.sourceStructureRevisionId}|${year.publishedRevisionId}`, code: "STRUCTURE_REVISION_STALE", severity: "BLOCKER", entityType: "WORKSPACE", entityId: workspace.id, message: "This workload draft is based on an older published Structure revision.", suggestion: "Preview and perform a controlled rebase, then revalidate affected records.", link: { tab: "Review & Approval" } });
    }
    issues.push(...serverIssues);
    const otherWorkspaces = await tx.workloadWorkspace.findMany({
      where: {
        id: { not: workspace.id }, approvedRevisionId: { not: null },
        academicYear: { institution: { organizationId: school.organizationId }, startsAt: { lte: year.endsAt }, endsAt: { gte: year.startsAt } },
      },
      include: { approvedRevision: true, academicYear: { include: { institution: { select: { id: true, name: true } } } } },
    });
    const commitments = new Map<string, { teaching: number; duties: number; schools: Set<string> }>();
    for (const other of otherWorkspaces) {
      if (!other.approvedRevision) continue;
      for (const load of teacherLoads(workloadConfigSchema.parse(other.approvedRevision.config))) {
        const row = commitments.get(load.teacherId) || { teaching: 0, duties: 0, schools: new Set<string>() };
        row.teaching += load.teachingMinutes; row.duties += load.dutyMinutes; row.schools.add(other.academicYear.institution.name); commitments.set(load.teacherId, row);
      }
    }
    const localLoads = teacherLoads(config);
    for (const load of localLoads) {
      const other = commitments.get(load.teacherId);
      if (!other) continue;
      const profile = config.teacherProfiles.find((row) => row.teacherId === load.teacherId)!;
      const combined = teacherCapacity(profile, load.teachingMinutes + other.teaching, load.dutyMinutes + other.duties);
      const base = `${load.teacherId}|${other.teaching}|${other.duties}|${[...other.schools].sort().join(",")}`;
      if (combined.physicalCapacityExceeded) issues.push({ key: `SHARED_TEACHER_OVERLOAD:TEACHER:${load.teacherId}`, factsHash: `SHARED_TEACHER_OVERLOAD|${base}|${combined.usableMinutes}`, code: "SHARED_TEACHER_OVERLOAD", severity: "BLOCKER", entityType: "TEACHER", entityId: load.teacherId, message: `Combined commitments across overlapping academic years exceed usable capacity by ${Math.abs(combined.remainingUsableMinutes)} minutes per week.`, suggestion: "Reduce an overlapping approved commitment or adjust the proposed workload.", link: { tab: "Teacher Allocation", entityId: load.teacherId } });
      issues.push({ key: `SHARED_TEACHER_TIMING_UNCERTAIN:TEACHER:${load.teacherId}`, factsHash: `SHARED_TEACHER_TIMING_UNCERTAIN|${base}`, code: "SHARED_TEACHER_TIMING_UNCERTAIN", severity: "INFO", entityType: "TEACHER", entityId: load.teacherId, message: `This teacher also has approved commitments at ${[...other.schools].join(", ")}; simultaneous timing conflicts remain a timetable-stage check.`, suggestion: "Keep the cross-school availability visible to Master Timetable.", link: { tab: "Teacher Allocation", entityId: load.teacherId } });
    }
    const unique = [...new Map(issues.map((row) => [row.key, row])).values()].sort((left, right) => ({ BLOCKER: 0, WARNING: 1, INFO: 2 }[left.severity] - { BLOCKER: 0, WARNING: 1, INFO: 2 }[right.severity]) || left.code.localeCompare(right.code));
    const acknowledgements = new Map(config.warningAcknowledgements.map((row) => [row.issueKey, row]));
    const reviewed = unique.map((row) => ({ ...row, acknowledged: row.severity === "WARNING" && acknowledgements.get(row.key)?.factsHash === row.factsHash, acknowledgement: acknowledgements.get(row.key)?.factsHash === row.factsHash ? acknowledgements.get(row.key) : null }));
    return { year, school, workspace, revision, structure, config, issues: reviewed, summary: { blockers: reviewed.filter((row) => row.severity === "BLOCKER").length, warnings: reviewed.filter((row) => row.severity === "WARNING").length, unacknowledgedWarnings: reviewed.filter((row) => row.severity === "WARNING" && !row.acknowledged).length, information: reviewed.filter((row) => row.severity === "INFO").length }, localLoads, sharedCommitments: [...commitments].map(([teacherId, row]) => ({ teacherId, teachingMinutes: row.teaching, dutyMinutes: row.duties, schools: [...row.schools] })) };
  }
  async workloadWorkspace(a: Actor, yearId: string, selectedRevisionId?: string) {
    this.organizationAdmin(a);
    const year = await this.year(a, yearId);
    const school = await this.institution(a, year.institutionId);
    if (!year.publishedRevisionId)
      return {
        available: false,
        reason: "Publish Structure Management for this academic year before starting workload planning.",
        year,
        school,
      };
    const structure = await readConfig(db, year.publishedRevisionId);
    const workspace = await db.workloadWorkspace.findUnique({
      where: { academicYearId: yearId },
      include: {
        draftRevision: true,
        approvedRevision: true,
        revisions: { select: { id: true, sequence: true, status: true, sourceStructureRevisionId: true, createdAt: true, updatedAt: true, approvedAt: true }, orderBy: { sequence: "desc" } },
      },
    });
    const selectedRevision = selectedRevisionId && workspace ? await db.workloadRevision.findFirst({ where: { id: selectedRevisionId, workspaceId: workspace.id } }) : null;
    if (selectedRevisionId && !selectedRevision) throw new NotFoundException("Workload revision unavailable");
    const revision = selectedRevision || workspace?.draftRevision || workspace?.approvedRevision || null;
    const config = revision ? workloadConfigSchema.parse(revision.config) : emptyWorkloadConfig();
    const subjects = await db.workloadSubject.findMany({ where: { institutionId: school.id }, orderBy: [{ active: "desc" }, { name: "asc" }] });
    const teachers = await db.teacher.findMany({
      where: { organizationId: school.organizationId },
      include: { associations: { include: { institution: { select: { id: true, name: true } } } } },
      orderBy: [{ active: "desc" }, { name: "asc" }],
    });
    return {
      available: true,
      year,
      school,
      workspace,
      revision: revision ? { id: revision.id, sequence: revision.sequence, status: revision.status, lock: revision.lock, sourceStructureRevisionId: revision.sourceStructureRevisionId, updatedAt: revision.updatedAt } : null,
      config,
      subjects,
      teachers,
      stale: !!revision && revision.sourceStructureRevisionId !== year.publishedRevisionId,
      readOnly: !!selectedRevisionId || revision?.status !== "DRAFT",
      sourceStructureRevisionId: year.publishedRevisionId,
      boards: structure.boards.map((board) => ({
        id: board.id,
        name: board.name,
        sections: board.sections,
        grades: board.grades.map((grade) => ({ ...grade, classrooms: grade.classrooms.filter((room) => room.active) })).filter((grade) => grade.active),
      })),
    };
  }
  async createWorkloadDraft(a: Actor, yearId: string) {
    const organizationId = this.organizationAdmin(a);
    return db.$transaction(async (tx) => {
      await lockOrganization(tx, organizationId);
      await tx.$queryRaw`SELECT id FROM "AcademicYear" WHERE id=${yearId} FOR UPDATE`;
      const year = await this.year(a, yearId, tx);
      const school = await this.institution(a, year.institutionId, tx);
      if (!year.publishedRevisionId)
        throw new BadRequestException("Publish Structure Management before starting workload planning");
      let workspace = await tx.workloadWorkspace.findUnique({ where: { academicYearId: yearId } });
      if (workspace?.draftRevisionId) throw new ConflictException("A workload draft already exists");
      if (!workspace) workspace = await tx.workloadWorkspace.create({ data: { academicYearId: yearId, sourceStructureRevisionId: year.publishedRevisionId } });
      const latest = await tx.workloadRevision.aggregate({ where: { workspaceId: workspace.id }, _max: { sequence: true } });
      const approved = workspace.approvedRevisionId ? await tx.workloadRevision.findUniqueOrThrow({ where: { id: workspace.approvedRevisionId } }) : null;
      const nextConfig = approved ? workloadConfigSchema.parse(approved.config) : emptyWorkloadConfig();
      nextConfig.warningAcknowledgements = [];
      if (approved && approved.sourceStructureRevisionId !== year.publishedRevisionId) {
        const currentStructure = await readConfig(tx, year.publishedRevisionId);
        const activeClassrooms = new Set(currentStructure.boards.flatMap((board) => board.grades.flatMap((grade) => grade.classrooms.filter((room) => grade.active && room.active).map((room) => room.id))));
        const known = new Set(nextConfig.reconciliation.map((row) => `${row.entityType}:${row.entityId}`));
        for (const offering of nextConfig.offerings.filter((row) => !activeClassrooms.has(row.classroomId))) if (!known.has(`OFFERING:${offering.id}`)) nextConfig.reconciliation.push({ id: randomUUID(), entityType: "OFFERING", entityId: offering.id, reason: `${offering.subjectName} no longer maps to an active classroom in the replacement Structure revision.` });
      }
      const revision = await tx.workloadRevision.create({ data: {
        workspaceId: workspace.id,
        sourceStructureRevisionId: year.publishedRevisionId,
        sequence: (latest._max.sequence || 0) + 1,
        config: json(nextConfig),
        summary: approved ? "Working draft from approved workload" : "Initial workload draft",
        createdBy: a.id,
      } });
      await tx.workloadWorkspace.update({ where: { id: workspace.id }, data: { draftRevisionId: revision.id, sourceStructureRevisionId: year.publishedRevisionId } });
      await audit(tx, a, "workload.draft-created", yearId, { revisionId: revision.id, sourceStructureRevisionId: year.publishedRevisionId, schoolId: school.id });
      return revision;
    }, { timeout: 30000 });
  }
  async saveWorkloadConfig(a: Actor, yearId: string, body: unknown) {
    this.organizationAdmin(a);
    const input = z.object({ revisionId: z.string().uuid(), lock: z.number().int().min(0), config: workloadConfigSchema }).parse(body);
    return db.$transaction(async (tx) => {
      const year = await this.year(a, yearId, tx);
      const school = await this.institution(a, year.institutionId, tx);
      await lockOrganization(tx, school.organizationId);
      await tx.$queryRaw`SELECT id FROM "AcademicYear" WHERE id=${yearId} FOR UPDATE`;
      const workspace = await tx.workloadWorkspace.findUniqueOrThrow({ where: { academicYearId: yearId } });
      if (workspace.draftRevisionId !== input.revisionId) throw new ConflictException("The workload draft was replaced. Reload before saving.");
      const revision = await tx.workloadRevision.findUniqueOrThrow({ where: { id: input.revisionId } });
      if (revision.status !== "DRAFT") throw new ConflictException("Approved workload revisions are read-only");
      if (revision.lock !== input.lock) throw new ConflictException("This workload draft changed elsewhere. Reload before saving.");
      const source = await tx.revision.findFirst({ where: { id: revision.sourceStructureRevisionId, yearId } });
      if (!source) throw new BadRequestException("The source Structure revision is unavailable");
      const structure = await readConfig(tx, source.id);
      const classrooms = new Set(structure.boards.flatMap((board) => board.grades.filter((grade) => grade.active).flatMap((grade) => grade.classrooms.filter((room) => room.active).map((room) => room.id))));
      const retainedOfferings = new Set(input.config.reconciliation.filter((row) => row.entityType === "OFFERING").map((row) => row.entityId));
      if (input.config.offerings.some((offering) => !classrooms.has(offering.classroomId) && !retainedOfferings.has(offering.id))) throw new BadRequestException("Every subject offering must reference an active classroom in the source Structure revision unless it is explicitly retained for manual reconciliation");
      const subjectIds = new Set((await tx.workloadSubject.findMany({ where: { institutionId: school.id }, select: { id: true } })).map((row) => row.id));
      if (input.config.offerings.some((offering) => !subjectIds.has(offering.subjectId))) throw new BadRequestException("A subject offering references an unavailable school subject");
      const teacherIds = new Set((await tx.teacher.findMany({ where: { organizationId: school.organizationId, associations: { some: { institutionId: school.id } } }, select: { id: true } })).map((row) => row.id));
      if (input.config.teacherProfiles.some((profile) => !teacherIds.has(profile.teacherId))) throw new BadRequestException("A teacher profile requires an association with this school");
      const previous = workloadConfigSchema.parse(revision.config);
      const priorReleases = new Set(previous.teacherProfiles.flatMap((profile) => profile.reserveReleases.map((release) => `${profile.teacherId}:${release.minutes}:${release.reason}`)));
      const reserveReleases = input.config.teacherProfiles.flatMap((profile) => profile.reserveReleases.filter((release) => !priorReleases.has(`${profile.teacherId}:${release.minutes}:${release.reason}`)).map((release) => ({ teacherId: profile.teacherId, ...release })));
      await tx.workloadRevision.update({ where: { id: revision.id }, data: { config: json(input.config), lock: { increment: 1 } } });
      await audit(tx, a, "workload.updated", yearId, { revisionId: revision.id, offerings: input.config.offerings.length, teacherProfiles: input.config.teacherProfiles.length, reserveReleases });
      return { lock: revision.lock + 1, savedAt: new Date() };
    }, { timeout: 30000 });
  }
  async workloadReview(a: Actor, yearId: string, revisionId?: string) {
    this.organizationAdmin(a);
    const result = await this.computeWorkloadReview(db, a, yearId, revisionId);
    return { revisionId: result.revision.id, sourceStructureRevisionId: result.revision.sourceStructureRevisionId, issues: result.issues, summary: result.summary, loads: result.localLoads, sharedCommitments: result.sharedCommitments };
  }
  async acknowledgeWorkloadWarning(a: Actor, yearId: string, body: unknown) {
    const organizationId = this.organizationAdmin(a);
    const input = z.object({ revisionId: z.string().uuid(), lock: z.number().int().min(0), issueKey: z.string().min(1).max(500), reason: z.string().trim().min(5).max(1000) }).parse(body);
    return db.$transaction(async (tx) => {
      await lockOrganization(tx, organizationId);
      await tx.$queryRaw`SELECT id FROM "AcademicYear" WHERE id=${yearId} FOR UPDATE`;
      const review = await this.computeWorkloadReview(tx, a, yearId, input.revisionId);
      if (review.workspace.draftRevisionId !== input.revisionId || review.revision.status !== "DRAFT") throw new ConflictException("Only the current workload draft can acknowledge a warning");
      if (review.revision.lock !== input.lock) throw new ConflictException("This workload draft changed elsewhere. Reload before acknowledging the warning.");
      const warning = review.issues.find((row) => row.key === input.issueKey && row.severity === "WARNING");
      if (!warning) throw new BadRequestException("The warning is no longer current");
      const config = workloadConfigSchema.parse(review.revision.config);
      config.warningAcknowledgements = [...config.warningAcknowledgements.filter((row) => row.issueKey !== warning.key), { issueKey: warning.key, factsHash: warning.factsHash, actorId: a.id, reason: input.reason, acknowledgedAt: new Date().toISOString() }];
      await tx.workloadRevision.update({ where: { id: input.revisionId }, data: { config: json(config), lock: { increment: 1 } } });
      await audit(tx, a, "workload.warning-acknowledged", input.revisionId, { issueKey: warning.key, factsHash: warning.factsHash, reason: input.reason });
      return { lock: input.lock + 1 };
    }, { timeout: 30000 });
  }
  async approveWorkload(a: Actor, yearId: string, body: unknown) {
    const organizationId = this.organizationAdmin(a);
    const input = z.object({ revisionId: z.string().uuid(), lock: z.number().int().min(0) }).parse(body);
    return db.$transaction(async (tx) => {
      await lockOrganization(tx, organizationId);
      await tx.$queryRaw`SELECT id FROM "AcademicYear" WHERE id=${yearId} FOR UPDATE`;
      const review = await this.computeWorkloadReview(tx, a, yearId, input.revisionId);
      if (review.workspace.draftRevisionId !== input.revisionId || review.revision.status !== "DRAFT") throw new ConflictException("Only the current workload draft can be approved");
      if (review.revision.lock !== input.lock) throw new ConflictException("This workload draft changed elsewhere. Reload before approval.");
      if (review.year.publishedRevisionId !== review.revision.sourceStructureRevisionId) throw new ConflictException("The source Structure revision changed. Rebase and revalidate this workload draft.");
      if (review.school.status !== "ACTIVE") throw new BadRequestException("The school must be active before workload approval");
      const organization = await tx.organization.findUniqueOrThrow({ where: { id: organizationId } });
      if (organization.status !== "ACTIVE") throw new BadRequestException("The organization must be active before workload approval");
      if (!await activeContract(tx, organizationId)) throw new BadRequestException("An active organization subscription is required for workload approval");
      if (review.summary.blockers) throw new BadRequestException(`Workload approval is blocked by ${review.summary.blockers} validation issue(s)`);
      if (review.summary.unacknowledgedWarnings) throw new BadRequestException(`Acknowledge all ${review.summary.unacknowledgedWarnings} current warning(s) before approval`);
      await tx.workloadRevision.update({ where: { id: input.revisionId }, data: { status: "APPROVED", approvedAt: new Date(), approvedBy: a.id, approvalIssues: json(review.issues), lock: { increment: 1 } } });
      await tx.workloadWorkspace.update({ where: { id: review.workspace.id }, data: { draftRevisionId: null, approvedRevisionId: input.revisionId, sourceStructureRevisionId: review.revision.sourceStructureRevisionId } });
      await audit(tx, a, "workload.approved", input.revisionId, { yearId, sourceStructureRevisionId: review.revision.sourceStructureRevisionId, warnings: review.summary.warnings });
      return { revisionId: input.revisionId, status: "APPROVED", approvedAt: new Date() };
    }, { timeout: 30000 });
  }
  async rebaseWorkload(a: Actor, yearId: string, body: unknown, preview = false) {
    const organizationId = this.organizationAdmin(a);
    const input = z.object({ revisionId: z.string().uuid(), lock: z.number().int().min(0), confirm: z.boolean().default(false) }).parse(body);
    const inspect = async (tx: Tx) => {
      const year = await this.year(a, yearId, tx);
      if (!year.publishedRevisionId) throw new BadRequestException("A published Structure revision is required");
      const workspace = await tx.workloadWorkspace.findUniqueOrThrow({ where: { academicYearId: yearId } });
      const revision = await tx.workloadRevision.findFirst({ where: { id: input.revisionId, workspaceId: workspace.id } });
      if (!revision || workspace.draftRevisionId !== revision.id || revision.status !== "DRAFT") throw new ConflictException("Only the current workload draft can be rebased");
      if (revision.lock !== input.lock) throw new ConflictException("This workload draft changed elsewhere. Reload before rebasing.");
      const config = workloadConfigSchema.parse(revision.config), structure = await readConfig(tx, year.publishedRevisionId);
      const classrooms = new Set(structure.boards.flatMap((board) => board.grades.flatMap((grade) => grade.classrooms.filter((room) => grade.active && room.active).map((room) => room.id))));
      const affectedOfferings = config.offerings.filter((row) => !classrooms.has(row.classroomId));
      const affectedIds = new Set(affectedOfferings.map((row) => row.id));
      const affectedAssignments = config.assignments.filter((row) => affectedIds.has(row.offeringId));
      return { year, workspace, revision, config, affectedOfferings, affectedAssignments };
    };
    if (preview) {
      const result = await inspect(db);
      return { fromStructureRevisionId: result.revision.sourceStructureRevisionId, toStructureRevisionId: result.year.publishedRevisionId, affectedOfferings: result.affectedOfferings, affectedAssignments: result.affectedAssignments, requiresConfirmation: true };
    }
    if (!input.confirm) throw new BadRequestException("Explicit confirmation is required to rebase a workload draft");
    return db.$transaction(async (tx) => {
      await lockOrganization(tx, organizationId);
      await tx.$queryRaw`SELECT id FROM "AcademicYear" WHERE id=${yearId} FOR UPDATE`;
      const result = await inspect(tx);
      if (result.revision.sourceStructureRevisionId === result.year.publishedRevisionId) return { revisionId: result.revision.id, lock: result.revision.lock, unchanged: true };
      const previousIds = new Set(result.config.reconciliation.map((row) => `${row.entityType}:${row.entityId}`));
      for (const offering of result.affectedOfferings) if (!previousIds.has(`OFFERING:${offering.id}`)) result.config.reconciliation.push({ id: randomUUID(), entityType: "OFFERING", entityId: offering.id, reason: `${offering.subjectName} no longer maps to an active classroom after Structure rebase.` });
      for (const assignment of result.affectedAssignments) if (!previousIds.has(`ASSIGNMENT:${assignment.id}`)) result.config.reconciliation.push({ id: randomUUID(), entityType: "ASSIGNMENT", entityId: assignment.id, reason: "Teaching assignment is retained but depends on an unmapped classroom offering." });
      result.config.warningAcknowledgements = [];
      const latest = await tx.workloadRevision.aggregate({ where: { workspaceId: result.workspace.id }, _max: { sequence: true } });
      const replacement = await tx.workloadRevision.create({ data: { workspaceId: result.workspace.id, sourceStructureRevisionId: result.year.publishedRevisionId!, sequence: (latest._max.sequence || 0) + 1, config: json(result.config), summary: `Rebased from workload v${result.revision.sequence}`, createdBy: a.id } });
      await tx.workloadRevision.update({ where: { id: result.revision.id }, data: { status: "SUPERSEDED" } });
      await tx.workloadWorkspace.update({ where: { id: result.workspace.id }, data: { draftRevisionId: replacement.id, sourceStructureRevisionId: result.year.publishedRevisionId! } });
      await audit(tx, a, "workload.rebased", replacement.id, { previousRevisionId: result.revision.id, affectedOfferings: result.affectedOfferings.map((row) => row.id), affectedAssignments: result.affectedAssignments.map((row) => row.id) });
      return { revisionId: replacement.id, lock: replacement.lock, affectedOfferings: result.affectedOfferings.length, affectedAssignments: result.affectedAssignments.length };
    }, { timeout: 30000 });
  }
  async copyForwardWorkload(a: Actor, targetYearId: string, body: unknown) {
    const organizationId = this.organizationAdmin(a);
    const input = z.object({ sourceYearId: z.string().uuid(), include: z.object({ subjectDemand: z.boolean().default(true), teacherProfiles: z.boolean().default(true), assignments: z.boolean().default(true), duties: z.boolean().default(true) }), confirm: z.literal(true) }).parse(body);
    if (input.sourceYearId === targetYearId) throw new BadRequestException("Choose a different source academic year");
    return db.$transaction(async (tx) => {
      await lockOrganization(tx, organizationId);
      const sourceYear = await this.year(a, input.sourceYearId, tx), targetYear = await this.year(a, targetYearId, tx);
      if (sourceYear.institutionId !== targetYear.institutionId) throw new BadRequestException("Workload copy-forward is limited to the same school");
      if (!targetYear.publishedRevisionId) throw new BadRequestException("Publish the target Structure revision before copying workload data");
      await tx.$queryRaw`SELECT id FROM "AcademicYear" WHERE id=${targetYearId} FOR UPDATE`;
      const sourceWorkspace = await tx.workloadWorkspace.findUnique({ where: { academicYearId: input.sourceYearId }, include: { approvedRevision: true } });
      if (!sourceWorkspace?.approvedRevision) throw new BadRequestException("The source academic year requires an approved workload revision");
      const existing = await tx.workloadWorkspace.findUnique({ where: { academicYearId: targetYearId } });
      if (existing?.draftRevisionId || existing?.approvedRevisionId) throw new ConflictException("The target academic year already has workload history");
      const source = workloadConfigSchema.parse(sourceWorkspace.approvedRevision.config), structure = await readConfig(tx, targetYear.publishedRevisionId);
      const classroomIds = new Set(structure.boards.flatMap((board) => board.grades.flatMap((grade) => grade.classrooms.filter((room) => grade.active && room.active).map((room) => room.id))));
      const teacherIds = new Set((await tx.teacherAssociation.findMany({ where: { institutionId: targetYear.institutionId }, select: { teacherId: true } })).map((row) => row.teacherId));
      const offerings = input.include.subjectDemand ? source.offerings.filter((row) => classroomIds.has(row.classroomId)).map((row) => ({ ...row, exceptionalWeeks: [] })) : [];
      const offeringIds = new Set(offerings.map((row) => row.id));
      const teacherProfiles = input.include.teacherProfiles ? source.teacherProfiles.filter((row) => teacherIds.has(row.teacherId)).map((row) => ({ ...row, reserveReleases: [] })) : [];
      const profileIds = new Set(teacherProfiles.map((row) => row.teacherId));
      const assignments = input.include.assignments ? source.assignments.filter((row) => offeringIds.has(row.offeringId) && row.participants.every((participant) => profileIds.has(participant.teacherId))) : [];
      const duties = input.include.duties ? source.duties.filter((row) => profileIds.has(row.teacherId)) : [];
      const omittedOfferings = source.offerings.filter((row) => !offerings.some((candidate) => candidate.id === row.id));
      const config = workloadConfigSchema.parse({ offerings, teacherProfiles, teacherDefaults: input.include.teacherProfiles ? source.teacherDefaults : [], assignments, duties, warningAcknowledgements: [], reconciliation: [] });
      const workspace = existing || await tx.workloadWorkspace.create({ data: { academicYearId: targetYearId, sourceStructureRevisionId: targetYear.publishedRevisionId } });
      const revision = await tx.workloadRevision.create({ data: { workspaceId: workspace.id, sourceStructureRevisionId: targetYear.publishedRevisionId, sequence: 1, config: json(config), summary: `Selective copy-forward from ${sourceYear.label}; revalidation required`, createdBy: a.id } });
      await tx.workloadWorkspace.update({ where: { id: workspace.id }, data: { draftRevisionId: revision.id, sourceStructureRevisionId: targetYear.publishedRevisionId } });
      await audit(tx, a, "workload.copied-forward", revision.id, { sourceYearId: input.sourceYearId, targetYearId, selection: input.include, omittedOfferings: omittedOfferings.map((row) => row.id) });
      return { revisionId: revision.id, copied: { offerings: offerings.length, teacherProfiles: teacherProfiles.length, assignments: assignments.length, duties: duties.length }, omittedOfferings: omittedOfferings.length, requiresRevalidation: true };
    }, { timeout: 30000 });
  }
  async workloadTimetableContract(a: Actor, yearId: string) {
    this.organizationAdmin(a);
    await this.year(a, yearId);
    const workspace = await db.workloadWorkspace.findUnique({ where: { academicYearId: yearId } });
    if (!workspace?.approvedRevisionId) throw new BadRequestException("An approved workload revision is required for timetable exchange");
    const review = await this.computeWorkloadReview(db, a, yearId, workspace.approvedRevisionId);
    if (review.revision.status !== "APPROVED" || review.workspace.approvedRevisionId !== review.revision.id) throw new BadRequestException("An approved workload revision is required for timetable exchange");
    if (review.year.publishedRevisionId !== review.revision.sourceStructureRevisionId) throw new ConflictException("The approved workload is retained for history but is incompatible with the current published Structure revision");
    const structure = publishedOutput(review.structure, { organizationId: review.school.organizationId, schoolId: review.school.id, academicYearId: review.year.id, publishedRevisionId: review.revision.sourceStructureRevisionId, academicYearStart: review.year.startsAt.toISOString().slice(0, 10), academicYearEnd: review.year.endsAt.toISOString().slice(0, 10) }, review.year.startsAt.toISOString().slice(0, 10), review.year.endsAt.toISOString().slice(0, 10));
    return {
      contract: "plan-edu-suite.master-timetable-input",
      contractVersion: 1,
      generatedAt: new Date().toISOString(),
      readOnly: true,
      approval: { workloadRevisionId: review.revision.id, workloadSequence: review.revision.sequence, approvedAt: review.revision.approvedAt, sourceStructureRevisionId: review.revision.sourceStructureRevisionId },
      academicYear: { id: review.year.id, label: review.year.label, startsAt: review.year.startsAt, endsAt: review.year.endsAt },
      structure,
      subjectOfferings: review.config.offerings,
      teacherProfiles: review.config.teacherProfiles,
      teachingAssignments: review.config.assignments,
      nonTeachingDuties: review.config.duties,
      sharedTeacherCommitments: review.sharedCommitments,
      schedulingConstraints: { protectedBreaks: review.config.teacherProfiles.map((row) => ({ teacherId: row.teacherId, windows: row.protectedBreaks })), availability: review.config.teacherProfiles.map((row) => ({ teacherId: row.teacherId, windows: row.availability })), electives: review.config.offerings.filter((row) => row.classification === "ELECTIVE").map((row) => ({ offeringId: row.id, pool: row.electivePool, sequential: row.sequentialElective })), unresolvedTimetableFeasibility: true },
      validation: { issuesAtApproval: review.revision.approvalIssues || [], timetableFeasibilityEvaluated: false, publicationAuthorized: false },
    };
  }
  async workloadClassroomCapacity(a: Actor, yearId: string, classroomId: string) {
    this.organizationAdmin(a);
    const year = await this.year(a, yearId);
    const workspace = await db.workloadWorkspace.findUnique({ where: { academicYearId: yearId }, include: { draftRevision: true, approvedRevision: true } });
    const revision = workspace?.draftRevision || workspace?.approvedRevision;
    const sourceRevisionId = revision?.sourceStructureRevisionId || year.publishedRevisionId;
    if (!sourceRevisionId) throw new BadRequestException("A published Structure revision is required");
    const structure = await readConfig(db, sourceRevisionId);
    const capacity = classroomCapacity(structure, classroomId, year.startsAt.toISOString().slice(0, 10), year.endsAt.toISOString().slice(0, 10));
    const config = revision ? workloadConfigSchema.parse(revision.config) : emptyWorkloadConfig();
    const offerings = config.offerings.filter((row) => row.classroomId === classroomId);
    return { capacity, balance: durationBalance(offerings, capacity.standard), projections: offerings.map((offering) => ({ offeringId: offering.id, ...offeringProjection(offering, capacity) })) };
  }
  async validateWorkloadTargets(a: Actor, yearId: string, body: unknown) {
    this.organizationAdmin(a);
    const input = z.object({ config: workloadConfigSchema, classroomIds: z.array(z.string().uuid()).min(1).max(500) }).parse(body);
    const year = await this.year(a, yearId);
    const workspace = await db.workloadWorkspace.findUniqueOrThrow({ where: { academicYearId: yearId }, include: { draftRevision: true } });
    if (!workspace.draftRevision) throw new BadRequestException("A workload draft is required");
    const structure = await readConfig(db, workspace.draftRevision.sourceStructureRevisionId);
    const issues: { severity: "error" | "warning" | "info"; code: string; classroomId: string; message: string }[] = [];
    for (const classroomId of input.classroomIds) {
      const capacity = classroomCapacity(structure, classroomId, year.startsAt.toISOString().slice(0, 10), year.endsAt.toISOString().slice(0, 10));
      const offerings = input.config.offerings.filter((row) => row.classroomId === classroomId);
      const durations = new Set([...Object.keys(capacity.standard.counts).map(Number), ...offerings.flatMap((row) => row.demands.map((demand) => demand.duration))]);
      for (const duration of durations) {
        const available = capacity.standard.counts[String(duration)] || 0;
        const compulsory = offerings.filter((row) => row.classification === "COMPULSORY").reduce((sum, row) => sum + (row.demands.find((demand) => demand.duration === duration)?.count || 0), 0);
        const pools = new Map<string, { sequential: boolean; counts: number[] }>();
        for (const row of offerings.filter((candidate) => candidate.classification === "ELECTIVE")) {
          const count = row.demands.find((demand) => demand.duration === duration)?.count || 0;
          const key = row.electivePool || `unresolved:${row.id}`;
          const pool = pools.get(key) || { sequential: row.sequentialElective, counts: [] };
          pool.counts.push(count); pool.sequential ||= row.sequentialElective; pools.set(key, pool);
          if (!row.electivePool) issues.push({ severity: "warning", code: "ELECTIVE_POOL_UNRESOLVED", classroomId, message: `${row.subjectName} has no elective pool; timetable parallelism remains unresolved.` });
        }
        const electiveLowerBound = [...pools.values()].reduce((sum, pool) => sum + (pool.sequential ? pool.counts.reduce((a, b) => a + b, 0) : Math.max(0, ...pool.counts)), 0);
        const required = compulsory + electiveLowerBound;
        if (!available && required) issues.push({ severity: "error", code: "DURATION_CAPACITY_MISSING", classroomId, message: `No ${duration}-minute standard periods are available.` });
        else if (required > available) issues.push({ severity: "error", code: "DURATION_OVERALLOCATED", classroomId, message: `${duration}-minute demand exceeds capacity by ${required - available} period(s).` });
        else if (required < available) issues.push({ severity: "error", code: "UNALLOCATED_ACTIVITY", classroomId, message: `${available - required} ${duration}-minute period(s) remain explicitly unallocated.` });
      }
    }
    return { ok: !issues.some((issue) => issue.severity === "error"), issues };
  }
  async workloadSubjects(a: Actor, institutionId: string) {
    this.organizationAdmin(a);
    await this.institution(a, institutionId);
    return db.workloadSubject.findMany({ where: { institutionId }, orderBy: [{ active: "desc" }, { name: "asc" }] });
  }
  async saveWorkloadSubject(a: Actor, institutionId: string, body: unknown, id?: string) {
    this.organizationAdmin(a);
    await this.institution(a, institutionId);
    const input = workloadSubjectInput.parse(body);
    const duplicate = await db.workloadSubject.findFirst({ where: { institutionId, id: id ? { not: id } : undefined, name: { equals: input.name, mode: "insensitive" } } });
    if (duplicate && !input.confirmDuplicate) throw new ConflictException("A similar subject already exists. Confirm duplicate creation explicitly if it is intentional.");
    return db.$transaction(async (tx) => {
      const record = id
        ? await tx.workloadSubject.update({ where: { id, institutionId }, data: { name: input.name, code: input.code, active: input.active } })
        : await tx.workloadSubject.create({ data: { institutionId, name: input.name, code: input.code, active: input.active } });
      await audit(tx, a, id ? "workload.subject-updated" : "workload.subject-created", record.id, { institutionId });
      return record;
    });
  }
  async teachers(a: Actor, search = "") {
    const organizationId = this.organizationAdmin(a);
    return db.teacher.findMany({
      where: { organizationId, ...(search ? { OR: [{ name: { contains: search, mode: "insensitive" } }, { employeeId: { contains: search, mode: "insensitive" } }] } : {}) },
      include: { associations: { include: { institution: { select: { id: true, name: true } } } } },
      orderBy: [{ active: "desc" }, { name: "asc" }],
    });
  }
  async saveTeacher(a: Actor, body: unknown, id?: string) {
    const organizationId = this.organizationAdmin(a);
    const input = teacherInput.parse(body);
    const schools = await db.institution.findMany({ where: { organizationId, id: { in: input.associations.map((row) => row.institutionId) } }, select: { id: true } });
    if (schools.length !== new Set(input.associations.map((row) => row.institutionId)).size) throw new BadRequestException("Every teacher association must belong to this organization");
    return db.$transaction(async (tx) => {
      await lockOrganization(tx, organizationId);
      if (id) {
        const existing = await tx.teacher.findFirst({ where: { id, organizationId } });
        if (!existing) throw new NotFoundException("Teacher unavailable");
      }
      const teacher = id
        ? await tx.teacher.update({ where: { id }, data: { employeeId: input.employeeId, name: input.name, designation: input.designation, qualification: input.qualification, email: input.email, active: input.active } })
        : await tx.teacher.create({ data: { organizationId, employeeId: input.employeeId, name: input.name, designation: input.designation, qualification: input.qualification, email: input.email, active: input.active } });
      await tx.teacherAssociation.deleteMany({ where: { teacherId: teacher.id } });
      if (input.associations.length) await tx.teacherAssociation.createMany({ data: input.associations.map((row) => ({ ...row, teacherId: teacher.id })) });
      await audit(tx, a, id ? "workload.teacher-updated" : "workload.teacher-created", teacher.id, { institutions: input.associations.map((row) => row.institutionId) });
      return tx.teacher.findUniqueOrThrow({ where: { id: teacher.id }, include: { associations: { include: { institution: { select: { id: true, name: true } } } } } });
    }, { timeout: 30000 });
  }
  async teacherCapacityPreview(a: Actor, yearId: string, body: unknown) {
    const organizationId = this.organizationAdmin(a);
    await this.year(a, yearId);
    const input = z.object({ profile: teacherProfileSchema, teachingMinutes: z.number().int().min(0).default(0), dutyMinutes: z.number().int().min(0).default(0) }).parse(body);
    if (!await db.teacher.findFirst({ where: { id: input.profile.teacherId, organizationId } })) throw new NotFoundException("Teacher unavailable");
    return teacherCapacity(input.profile, input.teachingMinutes, input.dutyMinutes);
  }
  async audits(a: Actor) {
    this.admin(a);
    return db.auditLog.findMany({ take: 200, orderBy: { createdAt: "desc" } });
  }
  async usage(a: Actor) {
    const orgs = a.role === "PLATFORM_ADMIN"
      ? await db.organization.findMany({ select: { id: true } })
      : [{ id: a.organizationId || "denied" }];
    return Promise.all(orgs.map((o) => organizationUsage(db, o.id)));
  }
}
