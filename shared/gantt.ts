import { z } from "zod";

export const ganttRelationTypes = ["FS", "SS", "FF", "SF"] as const;
export type GanttRelationType = (typeof ganttRelationTypes)[number];
export type GanttHoliday = { date: string; name: string };
export type GanttTask = {
  id: number;
  parentId: number | null;
  name: string;
  startDate: string;
  endDate: string;
  notBefore: string | null;
  isMilestone: boolean;
  statusCode: string;
  level: number;
  version: number;
};
export type GanttLink = {
  id: number;
  fromTaskId: number;
  toTaskId: number;
  type: GanttRelationType;
  lagDays: number;
  syncEndpoints?: boolean;
};
export type GanttCalendarSettings = {
  workingDays: number[];
  hoursPerDay: number;
  holidays: GanttHoliday[];
};
export const maxGlobalHolidayDays = 3660;
type ActualTaskDates = {
  actualStartDate: string | null;
  actualEndDate: string | null;
};
export type TaskExecutionStatus = "not_started" | "in_progress" | "completed";

export function taskExecutionStatus(statusCode: string): TaskExecutionStatus {
  if (statusCode === "done") return "completed";
  if (statusCode === "working") return "in_progress";
  return "not_started";
}

export function updateTaskExecutionDates(
  dates: ActualTaskDates | null | undefined,
  previousStatusCode: string | null | undefined,
  nextStatusCode: string,
  today: string
): ActualTaskDates {
  const actualStartDate = dates?.actualStartDate ?? null;
  const actualEndDate = dates?.actualEndDate ?? null;
  if (nextStatusCode === previousStatusCode || nextStatusCode === "cancelled")
    return { actualStartDate, actualEndDate };
  return {
    actualStartDate:
      nextStatusCode === "working"
        ? (actualStartDate ?? today)
        : actualStartDate,
    actualEndDate:
      nextStatusCode === "done"
        ? previousStatusCode === "cancelled"
          ? (actualEndDate ?? today)
          : today
        : previousStatusCode === "done" || previousStatusCode === "cancelled"
          ? null
          : actualEndDate,
  };
}

const DAY = 86_400_000;
export function ganttDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const time = Date.parse(value + "T00:00:00Z");
  return (
    Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value
  );
}
export function ganttEpoch(value: string) {
  if (!ganttDate(value)) throw new Error("Invalid Gantt date: " + value);
  return Date.parse(value + "T00:00:00Z") / DAY;
}
export function ganttIso(day: number) {
  return new Date(day * DAY).toISOString().slice(0, 10);
}

const firstCalendarDay = ganttEpoch("0000-01-01");
const lastCalendarDay = ganttEpoch("9999-12-31");

export class GanttCalendar {
  readonly days: Set<number>;
  readonly holidays: Set<number>;
  readonly origin: number;
  private readonly weekdayHolidays: number[];
  constructor(start: string, settings: GanttCalendarSettings) {
    if (!settings.workingDays.length) throw new Error("No working days");
    this.days = new Set(settings.workingDays);
    this.holidays = new Set(
      settings.holidays.map(item => ganttEpoch(item.date))
    );
    this.weekdayHolidays = [...this.holidays]
      .filter(day => this.days.has(this.weekday(day)))
      .sort((a, b) => a - b);
    this.origin = this.snap(ganttEpoch(start), 1);
  }
  private weekday(day: number) {
    return (((day + 4) % 7) + 7) % 7;
  }
  isWorkday(day: number) {
    return this.days.has(this.weekday(day)) && !this.holidays.has(day);
  }
  snap(day: number, direction: 1 | -1) {
    let guard = 0;
    const limit = (this.holidays.size + 1) * 7;
    while (!this.isWorkday(day)) {
      day += direction;
      if (++guard > limit) throw new Error("No workday in calendar range");
    }
    if (day < firstCalendarDay || day > lastCalendarDay)
      throw new Error("Date outside the supported calendar range");
    return day;
  }
  /** Count working days through day, with cost independent of the date span. */
  private workdaysThrough(day: number) {
    const length = day - firstCalendarDay + 1;
    let total = Math.floor(length / 7) * this.days.size;
    for (let offset = 0; offset < length % 7; offset++) {
      if (this.days.has(this.weekday(firstCalendarDay + offset))) total++;
    }
    let low = 0;
    let high = this.weekdayHolidays.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (this.weekdayHolidays[middle] <= day) low = middle + 1;
      else high = middle;
    }
    return total - low;
  }
  index(date: string, direction: 1 | -1 = 1) {
    const target = this.snap(ganttEpoch(date), direction);
    return this.workdaysThrough(target) - this.workdaysThrough(this.origin);
  }
  date(index: number) {
    if (!Number.isSafeInteger(index))
      throw new Error("Invalid calendar offset");
    if (index === 0) return ganttIso(this.origin);
    const ordinal = this.workdaysThrough(this.origin) + index;
    if (ordinal < 1 || ordinal > this.workdaysThrough(lastCalendarDay))
      throw new Error("Date outside the supported calendar range");
    let low = index < 0 ? firstCalendarDay : this.origin + 1;
    let high = index < 0 ? this.origin - 1 : lastCalendarDay;
    while (low < high) {
      const middle = low + Math.floor((high - low) / 2);
      if (this.workdaysThrough(middle) < ordinal) low = middle + 1;
      else high = middle;
    }
    return ganttIso(low);
  }
  duration(start: string, end: string, milestone = false) {
    if (milestone) return 0;
    const first = this.snap(ganttEpoch(start), 1);
    const last = this.snap(ganttEpoch(end), -1);
    if (last < first) return 1;
    return Math.max(
      1,
      this.workdaysThrough(last) - this.workdaysThrough(first - 1)
    );
  }
  workingDaysAfter(start: string, through: string) {
    if (through <= start) return 0;
    return (
      this.workdaysThrough(ganttEpoch(through)) -
      this.workdaysThrough(ganttEpoch(start))
    );
  }
  finish(start: string, duration: number) {
    const at = this.index(start);
    return this.date(at + Math.max(0, duration - 1));
  }
  shift(date: string, amount: number) {
    return this.date(this.index(date) + amount);
  }
}

export function taskExecutionMetrics(
  task: ActualTaskDates & {
    startDate: string;
    endDate: string;
    executionStatus: TaskExecutionStatus;
  },
  settings: GanttCalendarSettings,
  today: string
) {
  const calendar = new GanttCalendar(task.startDate, settings);
  const completed = task.executionStatus === "completed";
  const start =
    task.actualStartDate ??
    (task.executionStatus === "not_started" ? today : null);
  const end = task.actualEndDate ?? (completed ? null : today);
  return {
    startDelayDays:
      start === null ? null : calendar.workingDaysAfter(task.startDate, start),
    endDelayDays:
      end === null ? null : calendar.workingDaysAfter(task.endDate, end),
    progress: completed ? (100 as const) : null,
  };
}

function relationWeight(
  link: GanttLink,
  fromDuration: number,
  toDuration: number
) {
  // With exact finishes, a milestone shares the last visible workday.
  if (link.syncEndpoints && link.type === "FF")
    return (
      link.lagDays + Math.max(0, fromDuration - 1) - Math.max(0, toDuration - 1)
    );
  return (
    link.lagDays +
    (link.type[0] === "F" ? fromDuration : 0) -
    (link.type[1] === "F" ? toDuration : 0)
  );
}

export type GanttMetric = {
  earlyStart: string;
  earlyFinish: string;
  lateStart: string;
  lateFinish: string;
  totalFloat: number;
  freeFloat: number;
  critical: boolean;
  duration: number;
};

type CpmConstraint = {
  from: number;
  to: number;
  delta: number;
  exact: boolean;
};

type CpmGroup = {
  es: number;
  span: number;
  ls: number;
  freeFloat: number;
};

// Mirror the standalone Studio engine. An SS/FF equality fixes each member's
// start relative to its group, including nonzero lags and different durations.
function cpmBounds(
  floors: Map<number, number>,
  duration: Map<number, number>,
  constraints: CpmConstraint[]
) {
  const peers = new Map<number, { id: number; delta: number }[]>();
  for (const { from, to, delta, exact } of constraints) {
    if (!exact) continue;
    if (!peers.has(from)) peers.set(from, []);
    if (!peers.has(to)) peers.set(to, []);
    peers.get(from)!.push({ id: to, delta });
    peers.get(to)!.push({ id: from, delta: -delta });
  }
  const members = new Map<number, { group: CpmGroup; offset: number }>();
  const groups: CpmGroup[] = [];
  for (const root of floors.keys()) {
    if (members.has(root)) continue;
    const group = { es: 0, span: 0, ls: 0, freeFloat: 0 };
    groups.push(group);
    members.set(root, { group, offset: 0 });
    const stack = [root];
    while (stack.length) {
      const id = stack.pop()!;
      const { offset } = members.get(id)!;
      group.es = Math.max(group.es, floors.get(id)! - offset);
      group.span = Math.max(group.span, duration.get(id)! + offset);
      for (const peer of peers.get(id) ?? []) {
        const next = offset + peer.delta;
        const seen = members.get(peer.id);
        if (seen) {
          if (seen.offset !== next) return null;
        } else {
          members.set(peer.id, { group, offset: next });
          stack.push(peer.id);
        }
      }
    }
  }

  const edges = [];
  for (const link of constraints) {
    const a = members.get(link.from)!;
    const b = members.get(link.to)!;
    const delta = link.delta + a.offset - b.offset;
    if (a.group === b.group) {
      if (delta > 0) return null;
      continue;
    }
    edges.push({ from: a.group, to: b.group, delta });
  }

  // The original edges are topologically ordered. Contracting synchronized
  // tasks can introduce new paths in either order, even feasible zero cycles.
  for (let pass = 0; pass < groups.length; pass++) {
    let changed = false;
    for (const { from, to, delta } of edges) {
      if (from.es + delta <= to.es) continue;
      to.es = from.es + delta;
      changed = true;
    }
    if (!changed) break;
    if (pass === groups.length - 1) return null;
  }
  const finish = groups.reduce((end, g) => Math.max(end, g.es + g.span), 0);
  for (const group of groups) {
    group.ls = finish - group.span;
    group.freeFloat = group.ls - group.es;
  }
  for (const { from, to, delta } of edges)
    from.freeFloat = Math.min(from.freeFloat, to.es - from.es - delta);
  edges.reverse();
  for (let pass = 0; pass < groups.length; pass++) {
    let changed = false;
    for (const { from, to, delta } of edges) {
      if (to.ls - delta >= from.ls) continue;
      from.ls = to.ls - delta;
      changed = true;
    }
    if (!changed) break;
  }
  return { members, finish };
}

export function analyzeGantt(
  tasks: GanttTask[],
  links: GanttLink[],
  settings: GanttCalendarSettings
) {
  if (!tasks.length)
    return {
      finish: null as string | null,
      metrics: {} as Record<number, GanttMetric>,
      criticalTaskIds: [] as number[],
      criticalLinkIds: [] as number[],
      issues: [] as number[],
    };
  const start = tasks.map(task => task.startDate).sort()[0];
  const calendar = new GanttCalendar(start, settings);
  const byId = new Map(tasks.map(task => [task.id, task]));
  const incoming = new Map(tasks.map(task => [task.id, [] as GanttLink[]]));
  const outgoing = new Map(tasks.map(task => [task.id, [] as GanttLink[]]));
  for (const link of links) {
    if (
      link.fromTaskId === link.toTaskId ||
      !byId.has(link.fromTaskId) ||
      !byId.has(link.toTaskId)
    )
      throw new Error("Invalid Gantt dependency");
    incoming.get(link.toTaskId)!.push(link);
    outgoing.get(link.fromTaskId)!.push(link);
  }
  const indegree = new Map(
    tasks.map(task => [task.id, incoming.get(task.id)!.length])
  );
  const queue = tasks
    .filter(task => indegree.get(task.id) === 0)
    .map(t => t.id);
  const order: number[] = [];
  for (let i = 0; i < queue.length; i++) {
    const id = queue[i];
    order.push(id);
    for (const link of outgoing.get(id)!) {
      const count = indegree.get(link.toTaskId)! - 1;
      indegree.set(link.toTaskId, count);
      if (!count) queue.push(link.toTaskId);
    }
  }
  if (order.length !== tasks.length) throw new Error("Dependency cycle");
  const duration = new Map(
    tasks.map(task => [
      task.id,
      calendar.duration(task.startDate, task.endDate, task.isMilestone),
    ])
  );
  const floors = new Map<number, number>();
  const constraints: CpmConstraint[] = [];
  for (const id of order) {
    const task = byId.get(id)!;
    floors.set(
      id,
      task.notBefore ? Math.max(0, calendar.index(task.notBefore)) : 0
    );
    for (const link of outgoing.get(id)!)
      constraints.push({
        from: id,
        to: link.toTaskId,
        delta: relationWeight(
          link,
          duration.get(id)!,
          duration.get(link.toTaskId)!
        ),
        exact:
          !!link.syncEndpoints && (link.type === "SS" || link.type === "FF"),
      });
  }
  // An impossible set of offsets in a manual schedule must not break other
  // groups. The subset satisfied by the displayed dates is always feasible.
  const { members, finish: projectFinish } =
    cpmBounds(floors, duration, constraints) ??
    cpmBounds(
      floors,
      duration,
      constraints.filter(({ from, to, delta, exact }) => {
        const gap =
          calendar.index(byId.get(to)!.startDate) -
          calendar.index(byId.get(from)!.startDate) -
          delta;
        return exact ? gap === 0 : gap >= 0;
      })
    )!;
  const metrics: Record<number, GanttMetric> = {};
  const criticalTaskIds: number[] = [];
  for (const task of tasks) {
    const { group, offset } = members.get(task.id)!;
    const es = group.es + offset;
    const d = duration.get(task.id)!;
    const ls = group.ls + offset;
    const freeFloat = group.freeFloat;
    const totalFloat = ls - es;
    const critical = totalFloat === 0;
    if (critical) criticalTaskIds.push(task.id);
    const span = Math.max(0, d - 1);
    metrics[task.id] = {
      earlyStart: calendar.date(es),
      earlyFinish: calendar.date(es + span),
      lateStart: calendar.date(ls),
      lateFinish: calendar.date(ls + span),
      totalFloat,
      freeFloat,
      critical,
      duration: d,
    };
  }
  const critical = new Set(criticalTaskIds);
  const criticalLinkIds = links
    .filter(link => {
      if (!critical.has(link.fromTaskId) || !critical.has(link.toTaskId))
        return false;
      const a = members.get(link.fromTaskId)!;
      const b = members.get(link.toTaskId)!;
      return (
        b.group.es + b.offset ===
        a.group.es +
          a.offset +
          relationWeight(
            link,
            duration.get(link.fromTaskId)!,
            duration.get(link.toTaskId)!
          )
      );
    })
    .map(link => link.id);
  const issues = links
    .filter(link => {
      const from = byId.get(link.fromTaskId)!;
      const to = byId.get(link.toTaskId)!;
      const required =
        calendar.index(from.startDate) +
        relationWeight(link, duration.get(from.id)!, duration.get(to.id)!);
      const actual = calendar.index(to.startDate);
      return link.syncEndpoints && (link.type === "SS" || link.type === "FF")
        ? actual !== required
        : actual < required;
    })
    .map(link => link.id);
  return {
    finish: calendar.date(Math.max(0, projectFinish - 1)),
    metrics,
    criticalTaskIds,
    criticalLinkIds,
    issues,
  };
}

export function ganttProgress(tasks: GanttTask[]) {
  const parents = new Set(tasks.map(task => task.parentId).filter(Boolean));
  const leaves = tasks.filter(task => !parents.has(task.id));
  const done = leaves.filter(task => task.statusCode === "done").length;
  return {
    done,
    total: leaves.length,
    percent: leaves.length
      ? done === leaves.length
        ? 100
        : Math.min(99, Math.round((done * 100) / leaves.length))
      : 0,
  };
}

const dateField = z.string().refine(ganttDate, "Invalid date");
const key = z.string().uuid();
const distinctHolidayDates = (holidays: { date: string }[]) =>
  new Set(holidays.map(holiday => holiday.date)).size === holidays.length;
export const ganttSettingsInput = z.object({
  key,
  projectId: z.number().int().positive(),
  version: z.number().int().nonnegative().default(0),
  workingDays: z
    .array(z.number().int().min(0).max(6))
    .min(1)
    .max(7)
    .transform(v => [...new Set(v)]),
  hoursPerDay: z.number().int().min(1).max(24),
  holidays: z
    .array(
      z.object({ date: dateField, name: z.string().trim().min(2).max(150) })
    )
    .max(366)
    .refine(distinctHolidayDates, "Duplicate holiday date"),
  mode: z.enum(["smart", "free"]),
  statusDate: dateField.nullable(),
  deadline: dateField.nullable(),
});
export const ganttLinkInput = z.object({
  key,
  projectId: z.number().int().positive(),
  id: z.number().int().positive().optional(),
  version: z.number().int().nonnegative().default(0),
  action: z.enum(["save", "delete"]).default("save"),
  fromTaskId: z.number().int().positive(),
  toTaskId: z.number().int().positive(),
  type: z.enum(ganttRelationTypes),
  lagDays: z.number().int().min(-2000).max(2000),
  syncEndpoints: z.boolean().optional(),
  portfolio: z.boolean().optional(),
});
export const ganttScheduleInput = z.object({
  key,
  projectId: z.number().int().positive(),
  updates: z
    .array(
      z.object({
        taskId: z.number().int().positive(),
        version: z.number().int().nonnegative(),
        startDate: dateField,
        endDate: dateField,
        notBefore: dateField.nullable(),
        isMilestone: z.boolean(),
      })
    )
    .min(1)
    .max(500),
});
export const ganttBaselineInput = z.object({
  key,
  projectId: z.number().int().positive(),
  name: z.string().trim().min(2).max(160),
});

export const ganttProjectScheduleInput = z
  .object({
    key,
    projectId: z.number().int().positive(),
    version: z.number().int().nonnegative(),
    action: z.enum(["configure", "start", "extend", "lock"]),
    plannedStartDate: dateField.nullable().optional(),
    plannedEndDate: dateField.nullable().optional(),
    actualStartDate: dateField.optional(),
    extensionEndDate: dateField.optional(),
    extensionDays: z.number().int().min(0).max(10000).optional(),
    reason: z.string().trim().max(2000).default(""),
    startLocked: z.boolean().optional(),
    endLocked: z.boolean().optional(),
  })
  .superRefine((value, ctx) => {
    if (value.action === "start" && !value.actualStartDate)
      ctx.addIssue({
        code: "custom",
        path: ["actualStartDate"],
        message: "حدد تاريخ البدء الفعلي",
      });
    if (
      value.action === "extend" &&
      !value.extensionEndDate &&
      value.extensionDays === undefined
    )
      ctx.addIssue({
        code: "custom",
        path: ["extensionDays"],
        message: "حدد تاريخ النهاية الجديد أو مدة التمديد",
      });
  });

export const ganttSharedGroupInput = z.object({
  key,
  id: z.number().int().positive().optional(),
  version: z.number().int().nonnegative().default(0),
  action: z.enum(["save", "delete"]).default("save"),
  name: z.string().trim().min(2).max(255),
  taskIds: z
    .array(z.number().int().positive())
    .min(2)
    .max(100)
    .transform(v => [...new Set(v)]),
  syncDates: z.boolean().default(true),
  syncStatus: z.boolean().default(true),
  syncAssignees: z.boolean().default(false),
});

const studioTask = z
  .object({
    id: z.string().regex(/^[A-Za-z0-9_-]{1,50}$/),
    name: z.string().trim().min(1).max(255),
    duration: z.number().int().min(0).max(2000),
    phase: z.string().max(2000),
    owner: z.string().max(2000),
    progress: z.number().int().min(0).max(100),
    start: dateField,
    notBefore: dateField.nullable(),
    notes: z.string().max(2000),
    parentId: z
      .string()
      .regex(/^[A-Za-z0-9_-]{1,50}$/)
      .nullable(),
    executionStatus: z.enum(["not_started", "in_progress", "completed"]),
    status: z.enum(["not_started", "in_progress", "completed"]).optional(),
    pmTaskId: z.number().int().positive().optional(),
    pmVersion: z.number().int().nonnegative().optional(),
    pmStatusId: z.number().int().positive().optional(),
    pmStatusCode: z.string().max(60).optional(),
    pmPriority: z.enum(["critical", "high", "medium", "low"]).optional(),
    pmEmployeeIds: z.array(z.number().int().positive()).max(50).optional(),
    startLocked: z.boolean().optional(),
    endLocked: z.boolean().optional(),
    plannedStart: dateField.nullable().optional(),
    plannedEnd: dateField.nullable().optional(),
    actualStart: dateField.nullable().optional(),
    actualEnd: dateField.nullable().optional(),
  })
  .passthrough();

export const ganttStudioStateInput = z.object({
  key,
  projectId: z.number().int().positive(),
  version: z.number().int().nonnegative(),
  calendarRevision: z.number().int().nonnegative().optional(),
  state: z
    .object({
      schemaVersion: z.literal(2),
      completionModel: z.literal("leaf-count-v1"),
      project: z
        .object({
          id: z.string().max(50),
          name: z.string().trim().min(1).max(255),
          description: z.string().max(10000),
          start: dateField,
          statusDate: dateField,
          deadline: dateField.nullable(),
          mode: z.enum(["smart", "free"]),
        })
        .passthrough(),
      calendar: z
        .object({
          workingDays: z
            .array(z.number().int().min(0).max(6))
            .min(1)
            .max(7)
            .refine(
              days => new Set(days).size === days.length,
              "Duplicate working day"
            ),
          hoursPerDay: z.number().int().min(1).max(24),
          holidays: z
            .array(
              z
                .object({ date: dateField, name: z.string().max(150) })
                .passthrough()
            )
            .max(maxGlobalHolidayDays)
            .refine(distinctHolidayDates, "Duplicate holiday date"),
        })
        .passthrough(),
      tasks: z.array(studioTask).max(500),
      links: z
        .array(
          z
            .object({
              id: z.string().regex(/^[A-Za-z0-9_-]{1,50}$/),
              from: z.string().regex(/^[A-Za-z0-9_-]{1,50}$/),
              to: z.string().regex(/^[A-Za-z0-9_-]{1,50}$/),
              type: z.enum(ganttRelationTypes),
              lag: z.number().int().min(-2000).max(2000),
              syncEndpoints: z.boolean().optional(),
              pmLinkId: z.number().int().positive().optional(),
            })
            .passthrough()
        )
        .max(3000),
      baseline: z
        .object({
          tasks: z
            .array(
              z
                .object({
                  id: z.string(),
                  start: dateField,
                  finish: dateField,
                  duration: z.number().int().min(0).max(2000),
                })
                .passthrough()
                .refine(
                  task => task.start <= task.finish,
                  "Invalid baseline dates"
                )
            )
            .max(500)
            .refine(
              tasks =>
                new Set(tasks.map(task => task.id)).size === tasks.length,
              "Duplicate baseline task"
            ),
        })
        .passthrough()
        .nullable()
        .default(null),
      activity: z
        .array(
          z
            .object({
              action: z.string().max(500),
              at: z
                .string()
                .max(50)
                .refine(
                  value => Number.isFinite(Date.parse(value)),
                  "Invalid activity date"
                ),
            })
            .passthrough()
        )
        .max(100),
    })
    .passthrough(),
});
