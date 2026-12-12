import { eq, inArray, type SQL } from "drizzle-orm";
import * as s from "../../../drizzle/construction";
import { businessDate } from "../../../shared/date";
import {
  ganttDate,
  GanttCalendar,
  updateTaskExecutionDates,
} from "../../../shared/gantt";
import type { Transaction } from "../../core/database";
import {
  assertConstructionAccess,
  type AccessContext,
} from "../../core/policy";
import { TRPCError } from "@trpc/server";
import {
  assertDraftRequisitionSourceStarts,
  lockRequisitionSourceProjects,
} from "../material-requisitions/schedule-guards";
import { readGlobalWorkCalendar } from "../project-management/work-calendar";
import { readGanttCalendarSettings } from "./calendar";
import { projectScheduleStart } from "./execution-rollup";

const DAY = 86_400_000;
export function shiftIso(date: string, days: number) {
  const result = new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY)
    .toISOString()
    .slice(0, 10);
  if (!ganttDate(result)) blocked("التاريخ خارج نطاق الجدولة المدعوم");
  return result;
}
export function calendarDays(from: string, to: string) {
  return Math.round(
    (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY
  );
}

function blocked(message: string): never {
  throw new TRPCError({ code: "BAD_REQUEST", message });
}

type TaskDates = Pick<
  typeof s.projectTasks.$inferSelect,
  "startDate" | "endDate"
>;
type TaskLocks = Pick<
  typeof s.ganttTaskSettings.$inferSelect,
  "startLocked" | "endLocked"
>;

/** Recalculate only the endpoints whose active child span changed. A manually
 * positioned summary keeps its own padding when moved with its descendants. */
export function summaryDates(
  parent: TaskDates,
  previous: TaskDates | undefined,
  children: TaskDates[],
  previousChildren: TaskDates[],
  settings?: Partial<TaskLocks> & {
    actualStartDate?: string | null;
    actualEndDate?: string | null;
  } | null
): TaskDates {
  const span = (rows: TaskDates[]) => {
    if (!rows.length) return;
    let { startDate, endDate } = rows[0];
    for (const child of rows) {
      if (child.startDate < startDate) startDate = child.startDate;
      if (child.endDate > endDate) endDate = child.endDate;
    }
    return { startDate, endDate };
  };
  const next = span(children);
  let { startDate, endDate } = parent;
  if (!next) return { startDate, endDate };
  const prior = span(previousChildren);
  const shrink =
    prior && previous?.startDate === startDate && previous.endDate === endDate;
  if (
    (next.startDate !== prior?.startDate ||
      (previous && previous.startDate < startDate)) &&
    (next.startDate < startDate ||
      (shrink && !settings?.startLocked && !settings?.actualStartDate))
  )
    startDate = next.startDate;
  if (
    (next.endDate !== prior?.endDate ||
      (previous && previous.endDate > endDate)) &&
    (next.endDate > endDate ||
      (shrink && !settings?.endLocked && !settings?.actualEndDate))
  )
    endDate = next.endDate;
  return { startDate, endDate };
}

export function lockedTaskDateChanged(
  current: TaskDates,
  next: TaskDates,
  locks: TaskLocks | null | undefined
) {
  return Boolean(
    (locks?.startLocked && current.startDate !== next.startDate) ||
      (locks?.endLocked && current.endDate !== next.endDate)
  );
}

type ScheduleEffects = { dateTaskIds: number[]; projectIds: number[] };
const noChanges: ScheduleEffects = { dateTaskIds: [], projectIds: [] };

/** Propagate the synchronized fields of one shared task to every linked copy atomically. */
async function synchronizeSharedTask(
  tx: Transaction,
  sourceTaskId: number,
  a: AccessContext,
  includeStatusAndAssignees: boolean,
  executionDate: string,
  before: Map<number, TaskDates>
): Promise<ScheduleEffects> {
  const [membership] = await tx
    .select()
    .from(s.ganttSharedTaskMembers)
    .where(eq(s.ganttSharedTaskMembers.taskId, sourceTaskId))
    .for("update");
  if (!membership) return noChanges;
  const [group] = await tx
    .select()
    .from(s.ganttSharedTaskGroups)
    .where(eq(s.ganttSharedTaskGroups.id, membership.groupId))
    .for("update");
  if (
    !group ||
    (!group.syncDates &&
      !(includeStatusAndAssignees && (group.syncStatus || group.syncAssignees)))
  )
    return noChanges;
  const memberProjects = await tx
    .select({ projectId: s.projectTasks.projectId })
    .from(s.ganttSharedTaskMembers)
    .innerJoin(
      s.projectTasks,
      eq(s.ganttSharedTaskMembers.taskId, s.projectTasks.id)
    )
    .where(eq(s.ganttSharedTaskMembers.groupId, group.id));
  const projectIds = [
    ...new Set(memberProjects.map(member => member.projectId)),
  ];
  for (const projectId of projectIds)
    await assertConstructionAccess(a, projectId, tx);
  await lockRequisitionSourceProjects(tx, projectIds);
  const members = await tx
    .select({
      task: s.projectTasks,
      settings: s.ganttTaskSettings,
      statusCode: s.taskStatuses.code,
    })
    .from(s.ganttSharedTaskMembers)
    .innerJoin(
      s.projectTasks,
      eq(s.ganttSharedTaskMembers.taskId, s.projectTasks.id)
    )
    .innerJoin(s.taskStatuses, eq(s.projectTasks.statusId, s.taskStatuses.id))
    .leftJoin(
      s.ganttTaskSettings,
      eq(s.projectTasks.id, s.ganttTaskSettings.taskId)
    )
    .where(eq(s.ganttSharedTaskMembers.groupId, group.id))
    .for("update");
  const source = members.find(row => row.task.id === sourceTaskId);
  if (!source) return noChanges;
  const newProjects = [
    ...new Set(members.map(member => member.task.projectId)),
  ].filter(projectId => !projectIds.includes(projectId));
  for (const projectId of newProjects)
    await assertConstructionAccess(a, projectId, tx);
  await lockRequisitionSourceProjects(tx, newProjects);

  const syncAssignees = includeStatusAndAssignees && group.syncAssignees;
  const assigneesByTask = new Map<number, number[]>();
  if (syncAssignees) {
    const assignees = await tx
      .select()
      .from(s.taskAssignees)
      .where(
        inArray(
          s.taskAssignees.taskId,
          members.map(member => member.task.id)
        )
      )
      .orderBy(s.taskAssignees.employeeId)
      .for("update");
    for (const assignee of assignees) {
      const ids = assigneesByTask.get(assignee.taskId) ?? [];
      ids.push(assignee.employeeId);
      assigneesByTask.set(assignee.taskId, ids);
    }
  }
  const sourcePeople = assigneesByTask.get(sourceTaskId) ?? [];
  const affectedProjects = new Set<number>();
  const dateTaskIds: number[] = [];
  for (const member of members) {
    if (member.task.id === sourceTaskId) continue;
    const datesChanged =
      group.syncDates &&
      (member.task.startDate !== source.task.startDate ||
        member.task.endDate !== source.task.endDate);
    const statusChanged =
      includeStatusAndAssignees &&
      group.syncStatus &&
      member.task.statusId !== source.task.statusId;
    const memberPeople = assigneesByTask.get(member.task.id) ?? [];
    const assigneesChanged =
      syncAssignees &&
      (memberPeople.length !== sourcePeople.length ||
        memberPeople.some((id, index) => id !== sourcePeople[index]));
    if (
      datesChanged &&
      lockedTaskDateChanged(member.task, source.task, member.settings)
    )
      blocked(
        `تعذر مزامنة المهمة «${member.task.name}» في مشروع آخر لأن تاريخها مقفل. افتح القفل أو فك ارتباط المهمة المشتركة.`
      );
    if (!datesChanged && !statusChanged && !assigneesChanged) continue;
    const update = {
      ...(datesChanged
        ? { startDate: source.task.startDate, endDate: source.task.endDate }
        : {}),
      ...(statusChanged ? { statusId: source.task.statusId } : {}),
      version: member.task.version + 1,
      updatedAt: new Date(),
    };
    await tx
      .update(s.projectTasks)
      .set(update)
      .where(eq(s.projectTasks.id, member.task.id));
    if (statusChanged) {
      const dates = updateTaskExecutionDates(
        member.settings,
        member.statusCode,
        source.statusCode,
        executionDate
      );
      if (
        dates.actualStartDate !== (member.settings?.actualStartDate ?? null) ||
        dates.actualEndDate !== (member.settings?.actualEndDate ?? null)
      ) {
        const execution = {
          ...dates,
          version: (member.settings?.version ?? 0) + 1,
        };
        await tx
          .insert(s.ganttTaskSettings)
          .values({ taskId: member.task.id, ...execution })
          .onDuplicateKeyUpdate({ set: execution });
      }
    }
    if (assigneesChanged) {
      await tx
        .delete(s.taskAssignees)
        .where(eq(s.taskAssignees.taskId, member.task.id));
      if (sourcePeople.length)
        await tx.insert(s.taskAssignees).values(
          sourcePeople.map(employeeId => ({
            taskId: member.task.id,
            employeeId,
          }))
        );
    }
    affectedProjects.add(member.task.projectId);
    if (datesChanged) {
      if (!before.has(member.task.id)) before.set(member.task.id, member.task);
      dateTaskIds.push(member.task.id);
    }
  }
  const rolledUp = new Set(dateTaskIds);
  for (const taskId of dateTaskIds)
    for (const parentId of await rollUpAncestors(tx, taskId, a, true, before))
      rolledUp.add(parentId);
  return { dateTaskIds: [...rolledUp], projectIds: [...affectedProjects] };
}

export async function rollUpAncestors(
  tx: Transaction,
  taskId: number,
  a: AccessContext,
  includeTask = false,
  before?: Map<number, TaskDates>,
  anchorId?: number
) {
  const [source] = await tx
    .select({
      projectId: s.projectTasks.projectId,
      parentId: s.projectTasks.parentId,
    })
    .from(s.projectTasks)
    .where(eq(s.projectTasks.id, taskId))
    .for("update");
  if (!source || (!includeTask && !source.parentId)) return [];
  await assertConstructionAccess(a, source.projectId, tx);
  const all = await tx
    .select({
      task: s.projectTasks,
      settings: s.ganttTaskSettings,
      status: s.taskStatuses.code,
    })
    .from(s.projectTasks)
    .innerJoin(s.taskStatuses, eq(s.taskStatuses.id, s.projectTasks.statusId))
    .leftJoin(
      s.ganttTaskSettings,
      eq(s.projectTasks.id, s.ganttTaskSettings.taskId)
    )
    .where(eq(s.projectTasks.projectId, source.projectId))
    .for("update");
  const byId = new Map(all.map(row => [row.task.id, row]));
  const childrenByParent = new Map<number, (typeof all)[number]["task"][]>();
  for (const { task, status } of all) {
    if (task.parentId === null || status === "cancelled") continue;
    const siblings = childrenByParent.get(task.parentId) ?? [];
    siblings.push(task);
    childrenByParent.set(task.parentId, siblings);
  }
  const changed: number[] = [];
  const visited = new Set<number>();
  let parentId = includeTask ? taskId : source.parentId;
  while (parentId !== null) {
    const parentRow = byId.get(parentId);
    if (!parentRow || visited.has(parentId)) blocked("تسلسل المهام غير صالح");
    visited.add(parentId);
    if (parentRow.status === "cancelled") break;
    const scoped = before && !(includeTask && parentId === taskId);
    const children = childrenByParent.get(parentId) ?? [];
    const previousChildren = scoped
      ? children.map(child => before.get(child.id) ?? child)
      : [];
    const original = before?.get(taskId);
    if (
      original &&
      parentId === source.parentId &&
      byId.get(taskId)?.status === "cancelled"
    )
      previousChildren.push(original);
    const { startDate: nextStart, endDate: nextEnd } = summaryDates(
      parentRow.task,
      parentId === anchorId ? undefined : before?.get(parentId) ?? parentRow.task,
      children,
      previousChildren,
      parentRow.settings
    );
    if (
      nextStart !== parentRow.task.startDate &&
      parentRow.settings?.startLocked
    )
      blocked(
        `لا يمكن تمديد المهمة الأم «${parentRow.task.name}» من البداية لأنها مقفلة.`
      );
    if (nextEnd !== parentRow.task.endDate && parentRow.settings?.endLocked)
      blocked(
        `لا يمكن تمديد المهمة الأم «${parentRow.task.name}» حتى ${nextEnd} لأن نهايتها مقفلة.`
      );
    if (
      nextStart !== parentRow.task.startDate ||
      nextEnd !== parentRow.task.endDate
    ) {
      await tx
        .update(s.projectTasks)
        .set({
          startDate: nextStart,
          endDate: nextEnd,
          version: parentRow.task.version + 1,
          updatedAt: new Date(),
        })
        .where(eq(s.projectTasks.id, parentRow.task.id));
      if (before && !before.has(parentId))
        before.set(parentId, { ...parentRow.task });
      parentRow.task.startDate = nextStart;
      parentRow.task.endDate = nextEnd;
      changed.push(parentId);
    } else if (scoped) break;
    parentId = parentRow.task.parentId;
  }
  return changed;
}

export async function ensureTaskSettings(tx: Transaction, taskIds: number[]) {
  if (!taskIds.length) return;
  const rows = await tx
    .select()
    .from(s.ganttTaskSettings)
    .where(inArray(s.ganttTaskSettings.taskId, taskIds));
  const existing = new Set(rows.map(row => row.taskId));
  const missing = taskIds.filter(id => !existing.has(id));
  if (missing.length)
    await tx
      .insert(s.ganttTaskSettings)
      .values(missing.map(taskId => ({ taskId, version: 0 })));
}

export async function enforceProjectBounds(
  tx: Transaction,
  projectId: number,
  a: AccessContext,
  before?: ReadonlyMap<number, TaskDates>
) {
  await assertConstructionAccess(a, projectId, tx);
  const [project] = await tx
    .select()
    .from(s.constructionProjects)
    .where(eq(s.constructionProjects.id, projectId))
    .for("update");
  if (!project) return;
  const tasks = await tx
    .select()
    .from(s.projectTasks)
    .where(eq(s.projectTasks.projectId, projectId))
    .for("update");
  if (!tasks.length) {
    await assertDraftRequisitionSourceStarts(tx, [projectId]);
    return;
  }
  const changedDates = (field: keyof TaskDates) =>
    tasks
      .filter(
        task =>
          !before ||
          (before.has(task.id) && before.get(task.id)?.[field] !== task[field])
      )
      .map(task => task[field])
      .sort();
  const earliest = changedDates("startDate")[0];
  const latest = changedDates("endDate").at(-1);
  const start = projectScheduleStart(project);
  const end = project.forecastEndDate ?? project.plannedEndDate;
  if (
    earliest &&
    start &&
    earliest < start &&
    (project.startLocked || project.startedAt)
  )
    blocked(
      `المهام تبدأ في ${earliest} قبل بداية المشروع المقفلة ${start}. افتح القفل أو عدّل المهمة.`
    );
  if (latest && end && latest > end && project.endLocked)
    blocked(
      `المهام تنتهي في ${latest} بعد نهاية المشروع المقفلة ${end}. مدّد المشروع أو افتح القفل.`
    );
  const update: Partial<typeof s.constructionProjects.$inferInsert> = {};
  if (earliest && start && earliest < start && !project.startedAt)
    update.plannedStartDate = earliest;
  if (latest && (!end || latest > end)) {
    update.forecastEndDate = latest;
    update.extensionDays = project.plannedEndDate
      ? calendarDays(project.plannedEndDate, latest)
      : project.extensionDays;
  }
  if (Object.keys(update).length)
    await tx
      .update(s.constructionProjects)
      .set({ ...update, version: project.version + 1, updatedAt: new Date() })
      .where(eq(s.constructionProjects.id, project.id));
  await assertDraftRequisitionSourceStarts(tx, [projectId]);
}

type ScheduleDependency = Pick<
  typeof s.ganttTaskLinks.$inferSelect,
  "id" | "fromTaskId" | "toTaskId" | "type" | "lagDays"
> & {
  syncEndpoints?: boolean;
  // Runtime-only. A paired SS + FF is applied atomically, using each lag.
  finishLagDays?: number;
};
type DependencyTiming = Pick<
  ScheduleDependency,
  "type" | "lagDays" | "syncEndpoints" | "finishLagDays"
>;
function syncsEndpoints(link: DependencyTiming) {
  return (
    link.syncEndpoints === true && (link.type === "SS" || link.type === "FF")
  );
}

type EditorCalendar = {
  projectId: number;
  mode: "smart" | "free";
  calendar: GanttCalendar;
};
type DependencyTask = TaskDates & { projectId: number; isMilestone: boolean };
type DependencyTaskRow = {
  task: TaskDates &
    Pick<
      typeof s.projectTasks.$inferSelect,
      "id" | "parentId" | "projectId" | "name"
    >;
  status: string;
  settings:
    | (TaskLocks & {
        isMilestone: boolean;
        notBefore?: string | null;
        actualStartDate?: string | null;
        actualEndDate?: string | null;
      })
    | null;
};
type DateMovement = (
  task: TaskDates,
  isMilestone: boolean,
  isTarget?: boolean
) => TaskDates;

export function selectDependencyTasks(
  tx: Transaction,
  filter: SQL | undefined
) {
  return tx
    .select({
      task: s.projectTasks,
      status: s.taskStatuses.code,
      settings: s.ganttTaskSettings,
    })
    .from(s.projectTasks)
    .innerJoin(s.taskStatuses, eq(s.projectTasks.statusId, s.taskStatuses.id))
    .leftJoin(
      s.ganttTaskSettings,
      eq(s.projectTasks.id, s.ganttTaskSettings.taskId)
    )
    .where(filter);
}

function endpointMovement(
  { type, lagDays, finishLagDays }: DependencyTiming,
  from: DependencyTask,
  to: DependencyTask,
  calendar: GanttCalendar
): DateMovement | null {
  // Finish is the visible last workday, including for zero-duration milestones.
  const span = (row: DependencyTask) =>
    Math.max(
      0,
      calendar.duration(row.startDate, row.endDate, row.isMilestone) - 1
    );
  const fromStart = calendar.index(from.startDate);
  const fromSpan = span(from);
  const toSpan = span(to);
  const start = fromStart + lagDays + (type === "FF" ? fromSpan - toSpan : 0);
  const end =
    finishLagDays === undefined
      ? start + toSpan
      : fromStart + fromSpan + finishLagDays;
  if (end < start || (to.isMilestone && end !== start))
    blocked("يتعارض ربط البداية والنهاية مع مدة المهمة. راجع فاصل أيام العمل.");
  if (finishLagDays !== undefined && end - start >= 2000)
    blocked("مدة المهمة بعد ربط البداية والنهاية تتجاوز 2000 يوم عمل.");
  const shift = start - calendar.index(to.startDate);
  if (!shift && end === start + toSpan) return null;
  return (task, isMilestone, isTarget = true) => {
    if (isTarget)
      return { startDate: calendar.date(start), endDate: calendar.date(end) };
    if (!shift) return { startDate: task.startDate, endDate: task.endDate };
    const startDate = calendar.shift(task.startDate, shift);
    const duration = calendar.duration(
      task.startDate,
      task.endDate,
      isMilestone
    );
    return { startDate, endDate: calendar.finish(startDate, duration) };
  };
}

export function dependencyDateMovement(
  link: DependencyTiming,
  from: DependencyTask,
  to: DependencyTask,
  editor?: EditorCalendar
): DateMovement | null {
  const { type, lagDays } = link;
  if (
    editor &&
    from.projectId === editor.projectId &&
    to.projectId === editor.projectId
  ) {
    if (editor.mode === "free") return null;
    const { calendar } = editor;
    if (syncsEndpoints(link)) return endpointMovement(link, from, to, calendar);
    const fromFinish = type.startsWith("F")
      ? calendar.duration(from.startDate, from.endDate, from.isMilestone)
      : 0;
    const toFinish = type.endsWith("F")
      ? calendar.duration(to.startDate, to.endDate, to.isMilestone)
      : 0;
    const shift =
      calendar.index(from.startDate) +
      lagDays +
      fromFinish -
      toFinish -
      calendar.index(to.startDate);
    if (shift <= 0) return null;
    return (task: TaskDates, isMilestone: boolean) => {
      const startDate = calendar.shift(task.startDate, shift);
      const duration = calendar.duration(
        task.startDate,
        task.endDate,
        isMilestone
      );
      return { startDate, endDate: calendar.finish(startDate, duration) };
    };
  }

  const required = shiftIso(
    type.startsWith("F") ? from.endDate : from.startDate,
    lagDays + (type === "FS" ? 1 : 0)
  );
  const shift = calendarDays(
    type.endsWith("S") ? to.startDate : to.endDate,
    required
  );
  if (shift <= 0) return null;
  return (task: TaskDates) => ({
    startDate: shiftIso(task.startDate, shift),
    endDate: shiftIso(task.endDate, shift),
  });
}

export function dependencyTargetMovement(
  link: DependencyTiming,
  from: DependencyTaskRow,
  to: DependencyTaskRow,
  editor?: EditorCalendar
) {
  if (from.status === "cancelled" || to.status === "cancelled") return null;
  const move = dependencyDateMovement(
    link,
    { ...from.task, isMilestone: from.settings?.isMilestone ?? false },
    { ...to.task, isMilestone: to.settings?.isMilestone ?? false },
    editor
  );
  if (move && to.status !== "not_started")
    blocked(
      `لا يمكن إزاحة المهمة «${to.task.name}» لأنها بدأت فعليًا. عدّل العلاقة أو فكّها.`
    );
  return move;
}

export function planDependencyMovement<T extends DependencyTaskRow>(
  toTaskId: number,
  projectTasks: T[],
  move: DateMovement,
  sync?: {
    fromTaskId: number;
    links: ScheduleDependency[];
    editor: EditorCalendar;
  }
) {
  const childrenByParent = new Map<number, number[]>();
  for (const { task, status } of projectTasks) {
    if (task.parentId === null || status === "cancelled") continue;
    const children = childrenByParent.get(task.parentId) ?? [];
    children.push(task.id);
    childrenByParent.set(task.parentId, children);
  }
  const moving = new Set<number>([toTaskId]);
  for (const taskId of moving)
    for (const childId of childrenByParent.get(taskId) ?? [])
      moving.add(childId);
  // A child can be the anchor of its own parent. Moving the entire subtree
  // would also shift the anchor and immediately undo the user's edit.
  const containsSource = sync && moving.has(sync.fromTaskId);
  const planned = projectTasks
    .filter(row => moving.has(row.task.id))
    .map(row => ({
      ...row,
      dates:
        containsSource && row.task.id !== toTaskId
          ? { startDate: row.task.startDate, endDate: row.task.endDate }
          : move(
              row.task,
              row.settings?.isMilestone ?? false,
              row.task.id === toTaskId
            ),
    }));
  const movingTasks = planned.filter(
    row =>
      row.task.startDate !== row.dates.startDate ||
      row.task.endDate !== row.dates.endDate
  );
  const blockedTasks = movingTasks.filter(
    row =>
      row.status !== "not_started" ||
      row.settings?.actualStartDate ||
      row.settings?.actualEndDate ||
      lockedTaskDateChanged(row.task, row.dates, row.settings)
  );
  if (blockedTasks.length)
    blocked(
      `تعذر تطبيق العلاقة لأن المهام التالية بدأت أو تواريخها مقفلة: ${blockedTasks.map(row => row.task.name).join("، ")}`
    );
  if (sync) {
    const target = planned.find(row => row.task.id === toTaskId)!;
    const outside = planned.find(
      row =>
        row.dates.startDate < target.dates.startDate ||
        row.dates.endDate > target.dates.endDate
    );
    if (outside)
      blocked(
        `لا تتسع مدة المهمة «${target.task.name}» للمهمة الفرعية «${outside.task.name}» بعد الربط.`
      );
    const byId = new Map(projectTasks.map(row => [row.task.id, row]));
    let parentId = target.task.parentId;
    const visited = new Set<number>();
    while (parentId !== null) {
      const parent = byId.get(parentId);
      if (!parent || visited.has(parentId)) blocked("تسلسل المهام غير صالح");
      visited.add(parentId);
      if (
        parentId === sync.fromTaskId &&
        (target.dates.startDate < parent.task.startDate ||
          target.dates.endDate > parent.task.endDate)
      )
        blocked(
          `يتطلب الربط تغيير تواريخ المهمة الأساسية «${parent.task.name}».`
        );
      parentId = parent.task.parentId;
    }
    const tooEarly = movingTasks.find(
      ({ settings, task, dates }) =>
        settings?.notBefore &&
        settings.notBefore !== task.startDate &&
        dates.startDate < settings.notBefore
    );
    if (tooEarly)
      blocked(
        `لا يمكن تقديم المهمة «${tooEarly.task.name}» قبل ${tooEarly.settings!.notBefore}.`
      );
    // Pulling a task earlier must not silently break a pre-existing lower
    // bound. Inspect only the moved endpoints and their local predecessors.
    const moved = new Map(movingTasks.map(row => [row.task.id, row.dates]));
    for (const link of sync.links) {
      const dates = moved.get(link.toTaskId);
      if (!dates || syncsEndpoints(link)) continue;
      const from = byId.get(link.fromTaskId);
      const to = byId.get(link.toTaskId);
      if (!from || !to || from.status === "cancelled") continue;
      const field = link.type.endsWith("F") ? "endDate" : "startDate";
      if (dates[field] >= to.task[field]) continue;
      if (
        dependencyDateMovement(
          link,
          {
            ...from.task,
            ...moved.get(link.fromTaskId),
            isMilestone: from.settings?.isMilestone ?? false,
          },
          {
            ...to.task,
            ...dates,
            isMilestone: to.settings?.isMilestone ?? false,
          },
          sync.editor
        )
      )
        blocked(
          `يتعارض تقديم المهمة «${to.task.name}» مع علاقتها بالمهمة «${from.task.name}».`
        );
    }
  }
  return { movingTasks, movingIds: movingTasks.map(row => row.task.id) };
}

async function applyDependencyConstraint(
  tx: Transaction,
  link: ScheduleDependency,
  links: ScheduleDependency[],
  before: Map<number, TaskDates>,
  a: AccessContext,
  calendarForProject: (
    projectId: number,
    startDate: string,
    useLocalFallback: boolean
  ) => Promise<EditorCalendar | undefined>
): Promise<ScheduleEffects> {
  const { fromTaskId, toTaskId } = link;
  const sources = await tx
    .select({ projectId: s.projectTasks.projectId })
    .from(s.projectTasks)
    .where(inArray(s.projectTasks.id, [fromTaskId, toTaskId]));
  for (const source of sources)
    await assertConstructionAccess(a, source.projectId, tx);
  await lockRequisitionSourceProjects(
    tx,
    sources.map(source => source.projectId)
  );
  const rows = await selectDependencyTasks(
    tx,
    inArray(s.projectTasks.id, [fromTaskId, toTaskId])
  ).for("update");
  const from = rows.find(row => row.task.id === fromTaskId);
  const to = rows.find(row => row.task.id === toTaskId);
  if (!from || !to) blocked("إحدى مهام العلاقة غير موجودة");
  await assertConstructionAccess(a, from.task.projectId, tx);
  await assertConstructionAccess(a, to.task.projectId, tx);
  const sourceProjects = new Set(sources.map(source => source.projectId));
  await lockRequisitionSourceProjects(
    tx,
    [from.task.projectId, to.task.projectId].filter(
      projectId => !sourceProjects.has(projectId)
    )
  );
  // Cross-project relationship lags are expressed in calendar days.
  const sync =
    syncsEndpoints(link) && from.task.projectId === to.task.projectId;
  const editor =
    from.task.projectId === to.task.projectId
      ? await calendarForProject(to.task.projectId, from.task.startDate, sync)
      : undefined;
  const move = dependencyTargetMovement(link, from, to, editor);
  if (!move) return noChanges;
  const projectTasks = await selectDependencyTasks(
    tx,
    eq(s.projectTasks.projectId, to.task.projectId)
  ).for("update");
  const { movingTasks, movingIds } = planDependencyMovement(
    toTaskId,
    projectTasks,
    move,
    sync && editor ? { fromTaskId, links, editor } : undefined
  );
  for (const row of movingTasks) {
    if (!before.has(row.task.id)) before.set(row.task.id, row.task);
    await tx
      .update(s.projectTasks)
      .set({
        ...row.dates,
        version: row.task.version + 1,
        updatedAt: new Date(),
      })
      .where(eq(s.projectTasks.id, row.task.id));
    if (
      sync &&
      row.settings?.notBefore === row.task.startDate &&
      row.dates.startDate !== row.task.startDate
    )
      await tx
        .update(s.ganttTaskSettings)
        .set({
          notBefore: row.dates.startDate,
          version: row.settings.version + 1,
        })
        .where(eq(s.ganttTaskSettings.taskId, row.task.id));
  }
  const ancestors = await rollUpAncestors(
    tx,
    toTaskId,
    a,
    false,
    before,
    sync ? fromTaskId : undefined
  );
  return {
    dateTaskIds: [...movingIds, ...ancestors],
    projectIds: [to.task.projectId],
  };
}

type ScheduleChanges = {
  sharedTaskIds: number[];
  dependencyTaskIds: number[];
  dependencyLinkIds?: number[];
  editorCalendar?: EditorCalendar;
  executionDate?: string;
};

export async function propagateTaskChanges(
  changes: ScheduleChanges,
  links: ScheduleDependency[],
  synchronize: (
    taskId: number,
    includeStatusAndAssignees: boolean
  ) => Promise<ScheduleEffects>,
  applyDependency: (link: ScheduleDependency) => Promise<ScheduleEffects>
) {
  const outgoing = new Map<number, ScheduleDependency[]>();
  const add = (link: ScheduleDependency) => {
    const successors = outgoing.get(link.fromTaskId) ?? [];
    successors.push(link);
    outgoing.set(link.fromTaskId, successors);
  };
  const changed = new Set(changes.dependencyLinkIds);
  const seededLinks: ScheduleDependency[] = [];
  const endpointKey = (link: ScheduleDependency, type: string) =>
    `${link.fromTaskId}:${link.toTaskId}:${type}`;
  const endpoints = new Map(
    links
      .filter(syncsEndpoints)
      .map(link => [endpointKey(link, link.type), link])
  );
  const anchors = new Set<number>();
  for (const link of links) {
    if (!syncsEndpoints(link)) {
      add(link);
      if (changed.has(link.id)) seededLinks.push(link);
      continue;
    }
    // Keep the stored graph directed. Only the propagation traversal is
    // reversible, and only for explicitly opted-in endpoints of one pair.
    if (link.type === "FF" && endpoints.has(endpointKey(link, "SS"))) continue;
    const finish =
      link.type === "SS" ? endpoints.get(endpointKey(link, "FF")) : undefined;
    const forward = finish ? { ...link, finishLagDays: finish.lagDays } : link;
    add(forward);
    add({
      ...forward,
      fromTaskId: link.toTaskId,
      toTaskId: link.fromTaskId,
      lagDays: -link.lagDays,
      finishLagDays: finish ? -finish.lagDays : undefined,
    });
    if (changed.has(link.id) || (finish && changed.has(finish.id))) {
      seededLinks.push(forward);
      anchors.add(link.fromTaskId);
    }
  }
  if (!changed.size && changes.dependencyTaskIds.length === 1)
    anchors.add(changes.dependencyTaskIds[0]);
  // The value marks dates changed by propagation that may need sharing.
  const pending = new Map<number, boolean>();
  // A synchronized link is already satisfied in both directions until
  // another movement changes either endpoint. Avoid a second round of SQL.
  const settled = new Set<number>();
  const affected = new Set<number>();
  const collect = ({ dateTaskIds, projectIds }: ScheduleEffects) => {
    for (const taskId of dateTaskIds) {
      pending.set(taskId, true);
      for (const link of outgoing.get(taskId) ?? []) settled.delete(link.id);
    }
    for (const projectId of projectIds) affected.add(projectId);
  };
  let steps = 0;
  const visits = new Map<number, number>();
  const cannotConverge = () =>
    blocked(
      "تعذر تثبيت الجدول الزمني. راجع علاقات المهام والمجموعات المشتركة."
    );
  const countStep = () => {
    if (++steps > 25_000) cannotConverge();
  };

  for (const taskId of new Set(changes.sharedTaskIds)) {
    countStep();
    collect(await synchronize(taskId, true));
  }
  for (const taskId of changes.dependencyTaskIds)
    if (!pending.has(taskId)) pending.set(taskId, false);
  const apply = async (link: ScheduleDependency) => {
    if (settled.has(link.id)) return;
    countStep();
    const result = await applyDependency(link);
    if (syncsEndpoints(link) && result.dateTaskIds.some(id => anchors.has(id)))
      blocked(
        "لا يمكن تثبيت الربط دون تغيير المهمة الأساسية. راجع تواريخ المهام المرتبطة."
      );
    collect(result);
    if (syncsEndpoints(link)) settled.add(link.id);
  };
  for (const link of seededLinks) await apply(link);

  while (pending.size) {
    const [taskId, syncSharedDates] = pending.entries().next().value!;
    pending.delete(taskId);
    const visit = (visits.get(taskId) ?? 0) + 1;
    if (visit > 64) cannotConverge();
    visits.set(taskId, visit);
    if (syncSharedDates) {
      countStep();
      collect(await synchronize(taskId, false));
    }
    for (const link of outgoing.get(taskId) ?? []) await apply(link);
  }
  return [...affected];
}

export async function propagateScheduleChanges(
  tx: Transaction,
  changes: ScheduleChanges,
  a: AccessContext
) {
  if (
    !changes.sharedTaskIds.length &&
    !changes.dependencyTaskIds.length &&
    !changes.dependencyLinkIds?.length
  )
    return [];
  const links = await tx
    .select()
    .from(s.ganttTaskLinks)
    .orderBy(s.ganttTaskLinks.id)
    .for("update");
  const executionDate = changes.executionDate ?? businessDate();
  let globalCalendar: ReturnType<typeof readGlobalWorkCalendar> | undefined;
  const calendarByProject = new Map<number, EditorCalendar>();
  const calendarForProject = async (
    projectId: number,
    startDate: string,
    useLocalFallback: boolean
  ) => {
    if (changes.editorCalendar?.projectId === projectId)
      return changes.editorCalendar;
    globalCalendar ??= readGlobalWorkCalendar(tx, true);
    const global = await globalCalendar;
    if (!global && !useLocalFallback) return undefined;
    const cached = calendarByProject.get(projectId);
    if (cached) return cached;
    const [local] = await tx
      .select()
      .from(s.ganttProjectSettings)
      .where(eq(s.ganttProjectSettings.projectId, projectId));
    const calendar: EditorCalendar = {
      projectId,
      mode: local?.mode === "free" ? "free" : "smart",
      calendar: new GanttCalendar(
        startDate,
        readGanttCalendarSettings(local, global)
      ),
    };
    calendarByProject.set(projectId, calendar);
    return calendar;
  };
  const before = new Map<number, TaskDates>();
  const projects = await propagateTaskChanges(
    changes,
    links,
    (taskId, includeStatusAndAssignees) =>
      synchronizeSharedTask(
        tx,
        taskId,
        a,
        includeStatusAndAssignees,
        executionDate,
        before
      ),
    link =>
      applyDependencyConstraint(tx, link, links, before, a, calendarForProject)
  );
  for (const projectId of projects)
    await enforceProjectBounds(tx, projectId, a, before);
  return projects;
}
