import { TRPCError } from "@trpc/server";
import { validateTaskWorkCrews } from "./work-crews";
import type { WorkCrewSelection } from "../../../shared/work-crews";
import {
  and,
  eq,
  inArray,
  desc,
  getTableColumns,
  like,
  or,
  lt,
} from "drizzle-orm";
import type { z } from "zod";
import * as s from "../../../drizzle/construction";
import { users } from "../../../drizzle/schema";
import { accessConstructionProjects } from "../../../drizzle/policy";
import {
  projectSaveInput,
  projectLinkCmmsLocationInput,
  canLinkProjectCmmsLocation,
  projectActionInput,
  projectTransition,
  taskInput,
  taskDateConflicts,
  employeeInput,
  statusInput,
} from "../../../shared/construction";
import { businessDate } from "../../../shared/date";
import {
  taskExecutionStatus,
  updateTaskExecutionDates,
} from "../../../shared/gantt";
import { projectHasCmmsLocation } from "../../../shared/material-requisitions";
import { database, type Transaction } from "../../core/database";
import {
  assertConstructionAccess,
  constructionScope,
  canAccess,
  type AccessContext,
} from "../../core/policy";
import { allocateRecordNumber } from "../../core/numbering";
import { once } from "../../core/idempotency";
import { recordChange } from "../../core/audit";
import { DomainError } from "../../core/errors";
import { assertDraftRequisitionSourceStarts } from "../material-requisitions/schedule-guards";
import { readGanttCalendarSettings } from "../gantt/calendar";
import { rollUpExecutionDates } from "../gantt/execution-rollup";
import { readGlobalWorkCalendar } from "./work-calendar";
import {
  calendarDays,
  enforceProjectBounds,
  ensureTaskSettings,
  propagateScheduleChanges,
  rollUpAncestors,
  shiftIso,
} from "../gantt/scheduling";
import { touchGanttStudioStates } from "../gantt/studio-state";
import {
  matchesProjectLocation,
  resolveProjectLocation,
} from "./cmms-location";
function invalid(message: string): never {
  throw new TRPCError({ code: "BAD_REQUEST", message });
}
const cmmsLocationRequired =
  "حدد الموقع والقسم من CMMS / Select the CMMS site and section / سی ایم ایم ایس سے مقام اور شعبہ منتخب کریں۔";
function assertProjectCmmsLocationLinkable(
  project: typeof s.constructionProjects.$inferSelect,
  version: number
) {
  if (project.version !== version) throw new DomainError("CONFLICT");
  if (!canLinkProjectCmmsLocation(project))
    invalid(
      "ربط موقع CMMS متاح مرة واحدة للمشاريع المعتمدة أو النشطة التي لم تُربط بعد / The CMMS location can be linked once on an approved or active project without an existing link / منظور شدہ یا فعال غیر منسلک منصوبے کا CMMS مقام ایک مرتبہ منسلک ہو سکتا ہے۔"
    );
}
function requirePermission(a: AccessContext, p: string) {
  if (!canAccess(a, p))
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "لا تملك صلاحية هذا الإجراء / Access denied",
    });
}
export async function lockedProject(
  tx: Transaction,
  id: number,
  a: AccessContext
) {
  await assertConstructionAccess(a, id, tx);
  const [p] = await tx
    .select()
    .from(s.constructionProjects)
    .where(eq(s.constructionProjects.id, id))
    .for("update");
  if (!p) throw new DomainError("NOT_FOUND");
  return p;
}
export function assertEditable(p: { status: string }, a: AccessContext) {
  requirePermission(a, "pm.edit");
  if (!["draft", "returned"].includes(p.status))
    invalid(
      "يمكن تعديل المسودة أو المشروع المعاد للتعديل فقط / Only drafts and returned projects can be edited"
    );
}
export async function listProjects(
  a: AccessContext,
  q = "",
  status = "",
  beforeId?: number,
  pageSize = 200
) {
  return (await database())
    .select()
    .from(s.constructionProjects)
    .where(
      and(
        constructionScope(a, s.constructionProjects.id),
        q
          ? or(
              like(s.constructionProjects.name, "%" + q + "%"),
              like(s.constructionProjects.number, "%" + q + "%")
            )
          : undefined,
        status ? eq(s.constructionProjects.status, status) : undefined,
        beforeId === undefined
          ? undefined
          : lt(s.constructionProjects.id, beforeId)
      )
    )
    .orderBy(desc(s.constructionProjects.id))
    .limit(pageSize);
}
export async function directory() {
  const db = await database();
  const [employees, statuses] = await Promise.all([
    db.select().from(s.employees).orderBy(s.employees.name),
    db.select().from(s.taskStatuses).orderBy(s.taskStatuses.id),
  ]);
  return { employees, statuses };
}
export async function detail(id: number, a: AccessContext) {
  const project = await assertConstructionAccess(a, id);
  const db = await database();
  const [tasks, assignees, events, [calendar], globalCalendar] =
    await Promise.all([
      db
        .select({
          ...getTableColumns(s.projectTasks),
          statusCode: s.taskStatuses.code,
          actualStartDate: s.ganttTaskSettings.actualStartDate,
          actualEndDate: s.ganttTaskSettings.actualEndDate,
        })
        .from(s.projectTasks)
        .innerJoin(
          s.taskStatuses,
          eq(s.taskStatuses.id, s.projectTasks.statusId)
        )
        .leftJoin(
          s.ganttTaskSettings,
          eq(s.ganttTaskSettings.taskId, s.projectTasks.id)
        )
        .where(eq(s.projectTasks.projectId, id))
        .orderBy(s.projectTasks.id),
      db
        .select({
          taskId: s.taskAssignees.taskId,
          employeeId: s.taskAssignees.employeeId,
        })
        .from(s.taskAssignees)
        .innerJoin(
          s.projectTasks,
          eq(s.taskAssignees.taskId, s.projectTasks.id)
        )
        .where(eq(s.projectTasks.projectId, id)),
      db
        .select({
          id: s.projectEvents.id,
          action: s.projectEvents.action,
          comment: s.projectEvents.comment,
          createdAt: s.projectEvents.createdAt,
          actor: users.name,
        })
        .from(s.projectEvents)
        .leftJoin(users, eq(s.projectEvents.actorId, users.id))
        .where(eq(s.projectEvents.projectId, id))
        .orderBy(desc(s.projectEvents.id)),
      db
        .select({
          workingDays: s.ganttProjectSettings.workingDays,
          hoursPerDay: s.ganttProjectSettings.hoursPerDay,
          holidays: s.ganttProjectSettings.holidays,
        })
        .from(s.ganttProjectSettings)
        .where(eq(s.ganttProjectSettings.projectId, id)),
      readGlobalWorkCalendar(db),
    ]);
  const { workingDays, hoursPerDay, holidays } = readGanttCalendarSettings(
    calendar,
    globalCalendar
  );
  return {
    project,
    tasks: tasks.map(({ statusCode, ...task }) => ({
      ...task,
      executionStatus: taskExecutionStatus(statusCode),
      employeeIds: assignees
        .filter(e => e.taskId === task.id)
        .map(e => e.employeeId),
    })),
    calendar: { workingDays, hoursPerDay, holidays },
    events,
  };
}
export async function saveProject(
  input: z.infer<typeof projectSaveInput>,
  a: AccessContext
) {
  return (await database()).transaction(tx =>
    once(tx, a.user.id, "pm.project.save", input.key, input, async () => {
      const { cmmsLocation, directLocation, ...data } = input.data;
      const directLocationFields =
        directLocation === undefined
          ? undefined
          : {
              directLatitude: directLocation?.lat ?? null,
              directLongitude: directLocation?.lng ?? null,
            };
      if (input.id) {
        // Only location changes contact CMMS. Verify scope and version before
        // the remote reads, then recheck the version under the project lock.
        let location:
          | Awaited<ReturnType<typeof resolveProjectLocation>>
          | undefined;
        if (cmmsLocation) {
          const observed = await assertConstructionAccess(a, input.id, tx);
          assertEditable(observed, a);
          if (observed.version !== input.version)
            throw new DomainError("CONFLICT");
          if (!matchesProjectLocation(cmmsLocation, observed))
            location = await resolveProjectLocation(cmmsLocation);
        }
        const p = await lockedProject(tx, input.id, a);
        assertEditable(p, a);
        if (p.version !== input.version) throw new DomainError("CONFLICT");
        if (!projectHasCmmsLocation(location ?? p))
          invalid(cmmsLocationRequired);
        if (
          directLocationFields &&
          p.status !== "draft" &&
          (directLocationFields.directLatitude !== p.directLatitude ||
            directLocationFields.directLongitude !== p.directLongitude)
        )
          invalid(
            "يمكن تغيير الموقع المباشر في حالة المسودة فقط / The direct location can only be changed while the project is a draft"
          );
        if (p.startLocked && p.plannedStartDate !== input.data.plannedStartDate)
          invalid("بداية المشروع مقفلة. افتح القفل أولًا.");
        if (p.endLocked && p.plannedEndDate !== input.data.plannedEndDate)
          invalid("نهاية المشروع مقفلة. افتح القفل أولًا.");
        const changes = {
          ...data,
          ...location,
          ...(p.status === "draft" ? directLocationFields : undefined),
          site: location?.cmmsSiteName ?? p.cmmsSiteName ?? data.site,
        };
        await tx
          .update(s.constructionProjects)
          .set({ ...changes, version: p.version + 1, updatedAt: new Date() })
          .where(eq(s.constructionProjects.id, p.id));
        await assertDraftRequisitionSourceStarts(tx, [p.id]);
        await touchGanttStudioStates(tx, [p.id], a.user.id);
        await recordChange(tx, {
          actorId: a.user.id,
          action: "pm.project.edited",
          entityType: "pm_project",
          entityId: p.id,
          before: p,
          after: changes,
        });
        return { id: p.id };
      }
      requirePermission(a, "pm.create");
      if (!cmmsLocation) invalid(cmmsLocationRequired);
      const location = await resolveProjectLocation(cmmsLocation);
      const project = {
        ...data,
        ...location,
        ...directLocationFields,
        site: location.cmmsSiteName,
      };
      const number = await allocateRecordNumber(tx, "project");
      const [result] = await tx
        .insert(s.constructionProjects)
        .values({ ...project, number, createdBy: a.user.id });
      const id = Number(result.insertId);
      await tx
        .insert(accessConstructionProjects)
        .values({ userId: a.user.id, projectId: id });
      await recordChange(tx, {
        actorId: a.user.id,
        action: "pm.project.created",
        entityType: "pm_project",
        entityId: id,
        after: { ...project, number },
      });
      return { id };
    })
  );
}
export async function linkCmmsLocation(
  input: z.infer<typeof projectLinkCmmsLocationInput>,
  a: AccessContext
) {
  requirePermission(a, "pm.edit");
  return (await database()).transaction(async tx => {
    const observed = await assertConstructionAccess(a, input.id, tx);
    return once(
      tx,
      a.user.id,
      "pm.project.cmmsLocation.link",
      input.key,
      input,
      async () => {
        assertProjectCmmsLocationLinkable(observed, input.version);
        const location = await resolveProjectLocation(input.location);
        const project = await lockedProject(tx, input.id, a);
        assertProjectCmmsLocationLinkable(project, input.version);
        const changes = { ...location, site: location.cmmsSiteName };
        await tx
          .update(s.constructionProjects)
          .set({
            ...changes,
            version: project.version + 1,
            updatedAt: new Date(),
          })
          .where(eq(s.constructionProjects.id, project.id));
        await recordChange(tx, {
          actorId: a.user.id,
          action: "pm.project.cmmsLocation.linked",
          entityType: "pm_project",
          entityId: project.id,
          before: {
            site: project.site,
            cmmsSiteId: project.cmmsSiteId,
            cmmsSiteName: project.cmmsSiteName,
            cmmsSectionId: project.cmmsSectionId,
            cmmsSectionName: project.cmmsSectionName,
            cmmsAssetId: project.cmmsAssetId,
            cmmsAssetName: project.cmmsAssetName,
          },
          after: changes,
        });
        return { id: project.id };
      }
    );
  });
}
export async function projectAction(
  input: z.infer<typeof projectActionInput>,
  a: AccessContext
) {
  return (await database()).transaction(tx =>
    once(tx, a.user.id, "pm.project.action", input.key, input, async () => {
      const p = await lockedProject(tx, input.id, a);
      if (p.version !== input.version) throw new DomainError("CONFLICT");
      requirePermission(
        a,
        input.action === "submit"
          ? "pm.submit"
          : input.action === "start"
            ? "pm.start"
            : "pm.review"
      );
      let target: string;
      try {
        target = projectTransition(p.status, input.action);
      } catch {
        throw new DomainError("INVALID_TRANSITION");
      }
      if (
        input.action === "submit" &&
        (!p.site.trim() || !p.description.trim())
      )
        invalid(
          "أكمل الموقع ووصف المشروع قبل الإرسال / Complete the location and description before submitting"
        );
      if (
        ["return", "reject"].includes(input.action) &&
        input.comment.length < 3
      )
        invalid("اكتب سبب طلب التعديل أو الرفض / A reason is required");
      await tx
        .update(s.constructionProjects)
        .set({
          status: target,
          version: p.version + 1,
          updatedAt: new Date(),
          ...(target === "active"
            ? (() => {
                const actual =
                  input.actualStartDate ??
                  new Date().toISOString().slice(0, 10);
                const planned = p.plannedStartDate ?? actual;
                const delta = calendarDays(planned, actual);
                if (p.startLocked && actual !== planned)
                  invalid("بداية المشروع مقفلة. افتح القفل أولًا.");
                const forecastEndDate = p.plannedEndDate
                  ? shiftIso(p.plannedEndDate, delta)
                  : p.forecastEndDate;
                if (
                  p.endLocked &&
                  forecastEndDate !== (p.forecastEndDate ?? p.plannedEndDate)
                )
                  invalid("نهاية المشروع مقفلة. افتح القفل أولًا.");
                return {
                  startedAt: new Date(`${actual}T00:00:00Z`),
                  forecastEndDate,
                };
              })()
            : {}),
        })
        .where(eq(s.constructionProjects.id, p.id));
      await tx.insert(s.projectEvents).values({
        projectId: p.id,
        action: input.action,
        comment: input.comment,
        actorId: a.user.id,
      });
      await assertDraftRequisitionSourceStarts(tx, [p.id]);
      await touchGanttStudioStates(tx, [p.id], a.user.id);
      await recordChange(tx, {
        actorId: a.user.id,
        action: "pm.project." + input.action,
        entityType: "pm_project",
        entityId: p.id,
        before: { status: p.status },
        after: { status: target },
        reason: input.comment,
      });
      return { id: p.id };
    })
  );
}
export async function saveTask(
  input: z.infer<typeof taskInput>,
  a: AccessContext
) {
  return (await database()).transaction(tx =>
    once(tx, a.user.id, "pm.task.save", input.key, input, async () => {
      requirePermission(a, "pm.tasks.manage");
      const project = await lockedProject(tx, input.projectId, a);
      if (project.status !== "active")
        invalid(
          "ابدأ تنفيذ المشروع المعتمد قبل إضافة المهام / Start the approved project before adding tasks"
        );
      const tasks = await tx
        .select()
        .from(s.projectTasks)
        .where(eq(s.projectTasks.projectId, project.id))
        .for("update");
      const original = input.id
        ? tasks.find(t => t.id === input.id)
        : undefined;
      if (input.id && (!original || original.version !== input.version))
        throw new DomainError("CONFLICT");
      if (original && original.parentId !== input.parentId)
        invalid(
          "لا يمكن تغيير المهمة الأم / The parent task cannot be changed"
        );
      const parent = input.parentId
        ? tasks.find(t => t.id === input.parentId)
        : undefined;
      if (input.parentId && !parent) throw new DomainError("INVALID_REFERENCE");
      const level = parent ? parent.level + 1 : 1;
      if (level > 5)
        invalid(
          "الحد الأقصى مهمة رئيسية وأربعة مستويات فرعية / Maximum: one main task and four sublevels"
        );
      const conflicts = taskDateConflicts(
        input,
        tasks.filter(task => task.id !== input.parentId)
      );
      if (conflicts.length)
        invalid(
          "التواريخ خارج فترة المهمة الأم أو المهام التابعة: " +
            conflicts.join("، ") +
            " / Task dates conflict with parent or child tasks"
        );
      const statusIds =
        original && original.statusId !== input.statusId
          ? [input.statusId, original.statusId]
          : [input.statusId];
      const selectedStatuses = await tx
        .select()
        .from(s.taskStatuses)
        .where(inArray(s.taskStatuses.id, statusIds));
      const status = selectedStatuses.find(item => item.id === input.statusId);
      if (!status) throw new DomainError("INVALID_REFERENCE");
      const responsible = await tx
        .select()
        .from(s.employees)
        .where(inArray(s.employees.id, input.employeeIds));
      if (
        responsible.length !== input.employeeIds.length ||
        responsible.some(e => !e.active)
      )
        invalid(
          "اختر موظفين متاحين من قائمة الموظفين / Choose active employees from the directory"
        );
      const data = {
        projectId: project.id,
        parentId: input.parentId,
        name: input.name,
        statusId: input.statusId,
        startDate: input.startDate,
        endDate: input.endDate,
        priority: input.priority,
        workCrews: await validateTaskWorkCrews(
          input.workCrews,
          original?.workCrews
        ),
        level,
        updatedAt: new Date(),
      };
      let id = input.id;
      let taskSchedule: typeof s.ganttTaskSettings.$inferSelect | undefined;
      if (original) {
        await ensureTaskSettings(tx, [original.id]);
        [taskSchedule] = await tx
          .select()
          .from(s.ganttTaskSettings)
          .where(eq(s.ganttTaskSettings.taskId, original.id))
          .for("update");
        if (taskSchedule?.startLocked && original.startDate !== input.startDate)
          invalid("بداية المهمة مقفلة. افتح القفل من Gantt قبل تغيير التاريخ.");
        if (taskSchedule?.endLocked && original.endDate !== input.endDate)
          invalid("نهاية المهمة مقفلة. افتح القفل من Gantt قبل تغيير التاريخ.");
      }
      if (original) {
        await tx
          .update(s.projectTasks)
          .set({ ...data, version: original.version + 1 })
          .where(eq(s.projectTasks.id, original.id));
        await tx
          .delete(s.taskAssignees)
          .where(eq(s.taskAssignees.taskId, original.id));
      } else {
        const [r] = await tx
          .insert(s.projectTasks)
          .values({ ...data, createdBy: a.user.id });
        id = Number(r.insertId);
        await ensureTaskSettings(tx, [id]);
      }
      await tx
        .insert(s.taskAssignees)
        .values(
          input.employeeIds.map(employeeId => ({ taskId: id!, employeeId }))
        );
      const executionDate = businessDate(data.updatedAt);
      const executionDates = updateTaskExecutionDates(
        taskSchedule,
        selectedStatuses.find(item => item.id === original?.statusId)?.code,
        status.code,
        executionDate
      );
      await tx
        .update(s.ganttTaskSettings)
        .set({
          plannedStartDate: taskSchedule?.plannedStartDate ?? input.startDate,
          plannedEndDate: taskSchedule?.plannedEndDate ?? input.endDate,
          ...executionDates,
          version: (taskSchedule?.version ?? 0) + 1,
        })
        .where(eq(s.ganttTaskSettings.taskId, id!));
      const previouslyActive =
        original &&
        selectedStatuses.find(item => item.id === original.statusId)?.code !==
          "cancelled";
      const ancestors = await rollUpAncestors(
        tx,
        id!,
        a,
        false,
        previouslyActive ? new Map([[original.id, original]]) : undefined
      );
      const datesChanged =
        !original ||
        original.startDate !== data.startDate ||
        original.endDate !== data.endDate;
      const affected = await propagateScheduleChanges(
        tx,
        {
          sharedTaskIds: [id!, ...ancestors],
          dependencyTaskIds: datesChanged ? [id!, ...ancestors] : ancestors,
          executionDate,
        },
        a
      );
      await enforceProjectBounds(tx, project.id, a);
      const affectedProjects = [project.id, ...affected];
      await rollUpExecutionDates(tx, affectedProjects);
      await touchGanttStudioStates(tx, affectedProjects, a.user.id);
      await recordChange(tx, {
        actorId: a.user.id,
        action: original ? "pm.task.edited" : "pm.task.created",
        entityType: "pm_project",
        entityId: project.id,
        before: original,
        after: { ...data, id, employeeIds: input.employeeIds },
      });
      return { id: id! };
    })
  );
}
export async function saveTaskWorkCrews(
  input: {
    key: string;
    projectId: number;
    taskId: number;
    version: number;
    workCrews: WorkCrewSelection;
  },
  a: AccessContext
) {
  return (await database()).transaction(tx =>
    once(tx, a.user.id, "pm.task.workCrews", input.key, input, async () => {
      requirePermission(a, "pm.tasks.manage");
      const project = await lockedProject(tx, input.projectId, a);
      if (project.status !== "active")
        invalid(
          "ابدأ تنفيذ المشروع قبل تعديل فرق العمل / Start the project before assigning teams"
        );
      const [task] = await tx
        .select()
        .from(s.projectTasks)
        .where(
          and(
            eq(s.projectTasks.id, input.taskId),
            eq(s.projectTasks.projectId, project.id)
          )
        )
        .for("update");
      if (!task) throw new DomainError("NOT_FOUND");
      if (task.version !== input.version) throw new DomainError("CONFLICT");
      const workCrews = await validateTaskWorkCrews(
        input.workCrews,
        task.workCrews
      );
      await tx
        .update(s.projectTasks)
        .set({ workCrews, version: task.version + 1, updatedAt: new Date() })
        .where(eq(s.projectTasks.id, task.id));
      await touchGanttStudioStates(tx, [project.id], a.user.id);
      await recordChange(tx, {
        actorId: a.user.id,
        action: "pm.task.workCrews",
        entityType: "pm_project",
        entityId: project.id,
        before: { taskId: task.id, workCrews: task.workCrews },
        after: { taskId: task.id, workCrews },
      });
      return { id: task.id };
    })
  );
}
export async function saveEmployee(
  input: z.infer<typeof employeeInput>,
  a: AccessContext
) {
  return (await database()).transaction(tx =>
    once(tx, a.user.id, "pm.employee.save", input.key, input, async () => {
      const data = {
        name: input.name,
        jobTitle: input.jobTitle,
        active: input.active,
      };
      let id = input.id;
      if (id) {
        const [old] = await tx
          .select()
          .from(s.employees)
          .where(eq(s.employees.id, id))
          .for("update");
        if (!old || old.version !== input.version)
          throw new DomainError("CONFLICT");
        await tx
          .update(s.employees)
          .set({ ...data, version: old.version + 1 })
          .where(eq(s.employees.id, id));
      } else {
        const [r] = await tx.insert(s.employees).values(data);
        id = Number(r.insertId);
      }
      await recordChange(tx, {
        actorId: a.user.id,
        action: "pm.employee.saved",
        entityType: "pm_employee",
        entityId: id!,
        after: data,
      });
      return { id: id! };
    })
  );
}
export async function saveStatus(
  input: z.infer<typeof statusInput>,
  a: AccessContext
) {
  return (await database()).transaction(tx =>
    once(tx, a.user.id, "pm.status.save", input.key, input, async () => {
      const [duplicate] = await tx
        .select()
        .from(s.taskStatuses)
        .where(eq(s.taskStatuses.name, input.name));
      if (duplicate && duplicate.id !== input.id)
        invalid("هذه الحالة موجودة بالفعل / This status already exists");
      let id = input.id;
      if (id) {
        const [old] = await tx
          .select()
          .from(s.taskStatuses)
          .where(eq(s.taskStatuses.id, id))
          .for("update");
        if (!old || old.version !== input.version)
          throw new DomainError("CONFLICT");
        await tx
          .update(s.taskStatuses)
          .set({ name: input.name, version: old.version + 1 })
          .where(eq(s.taskStatuses.id, id));
      } else {
        const [r] = await tx
          .insert(s.taskStatuses)
          .values({ code: "custom-" + input.key, name: input.name });
        id = Number(r.insertId);
      }
      await recordChange(tx, {
        actorId: a.user.id,
        action: "pm.taskStatus.saved",
        entityType: "pm_status",
        entityId: id!,
        after: { name: input.name },
      });
      return { id: id! };
    })
  );
}
