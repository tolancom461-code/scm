import { randomUUID } from "node:crypto";
import type { SQL } from "drizzle-orm";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as s from "../../../drizzle/construction";
import { ganttLinkInput, ganttStudioStateInput } from "../../../shared/gantt";
import type { AccessContext } from "../../core/policy";
import { saveLink, saveStudioState } from "./service";

const statusCodes = ["not_started", "working", "done", "cancelled"];

const fixture = vi.hoisted(() => ({
  tasks: new Map<number, Partial<typeof s.projectTasks.$inferSelect>>(),
  settings: new Map<number, typeof s.ganttTaskSettings.$inferInsert>(),
  links: new Map<number, typeof s.ganttTaskLinks.$inferInsert>(),
  nextLinkId: 100,
  project: {
    actualStartDate: null as string | null,
    actualEndDate: null as string | null,
    version: 0,
  },
  studioVersion: 0,
  workCalendar: null as Pick<
    typeof s.pmWorkCalendar.$inferSelect,
    "weeklyDaysOff" | "holidays" | "version"
  > | null,
}));

function read(table: unknown, projection?: Record<string, unknown>) {
  if (table === s.constructionProjects)
    return [
      {
        id: 1,
        status: "active",
        number: "PRJ-1",
        name: "Project",
        description: "",
        plannedStartDate: "2026-11-16",
        plannedEndDate: "2026-11-19",
        ...fixture.project,
      },
    ];
  if (table === s.ganttStudioStates)
    return [{ version: fixture.studioVersion }];
  if (table === s.pmWorkCalendar)
    return fixture.workCalendar ? [fixture.workCalendar] : [];
  if (table === s.employees) return [{ id: 1, name: "Employee", active: true }];
  if (table === s.taskStatuses)
    return statusCodes.map((code, index) => ({
      id: index + 1,
      code,
    }));
  if (table === s.taskAssignees)
    return [...fixture.tasks.keys()].map(taskId => ({ taskId, employeeId: 1 }));
  if (table === s.ganttTaskSettings)
    return [...fixture.settings.values()].map(settings => ({ settings }));
  if (table === s.ganttTaskLinks) return [...fixture.links.values()];
  if (table === s.projectTasks)
    return [...fixture.tasks].map(([id, task]) => {
      const settings = fixture.settings.get(id);
      const dates = {
        actualStartDate: settings?.actualStartDate ?? null,
        actualEndDate: settings?.actualEndDate ?? null,
      };
      if (projection?.task)
        return { task, notBefore: settings?.notBefore ?? null, ...dates };
      if (projection?.settingsVersion)
        return {
          id,
          projectId: 1,
          parentId: task.parentId,
          statusCode: statusCodes[(task.statusId ?? 1) - 1],
          settingsVersion: settings?.version ?? null,
          ...dates,
        };
      return task;
    });
  return [];
}

vi.mock("../../core/database", () => ({
  database: async () => ({
    transaction: (run: (tx: unknown) => unknown) =>
      run({
        select: (projection?: Record<string, unknown>) => ({
          from: (table: unknown) => {
            const results = () => read(table, projection);
            const query = {
              innerJoin: () => query,
              leftJoin: () => query,
              where: () => query,
              orderBy: () => query,
              for: async () => results(),
              then: (resolve: (rows: unknown[]) => unknown) =>
                Promise.resolve(results()).then(resolve),
            };
            return query;
          },
        }),
        update: (table: unknown) => ({
          set: (values: Partial<typeof s.projectTasks.$inferSelect>) => ({
            where: (filter: SQL) => {
              const id = Number(
                new MySqlDialect().sqlToQuery(filter).params[0]
              );
              if (table === s.constructionProjects)
                Object.assign(fixture.project, values);
              if (table === s.projectTasks)
                fixture.tasks.set(id, { ...fixture.tasks.get(id), ...values });
              if (table === s.ganttTaskLinks)
                Object.assign(fixture.links.get(id)!, values);
            },
          }),
        }),
        delete: (table: unknown) => ({
          where: (filter: SQL) => {
            if (table === s.ganttTaskLinks)
              for (const id of new MySqlDialect().sqlToQuery(filter).params)
                fixture.links.delete(Number(id));
          },
        }),
        insert: (table: unknown) => ({
          values: (
            values:
              | typeof s.ganttTaskSettings.$inferInsert
              | typeof s.ganttTaskLinks.$inferInsert
          ) => {
            if ("fromTaskId" in values) {
              const id = values.id ?? fixture.nextLinkId++;
              if (fixture.links.has(id)) throw new Error("Duplicate link ID");
              fixture.links.set(id, {
                ...values,
                id,
                version: values.version ?? 0,
              });
              return [{ insertId: id }];
            }
            return {
              onDuplicateKeyUpdate: () => {
                if (table === s.ganttTaskSettings)
                  fixture.settings.set(values.taskId, {
                    ...fixture.settings.get(values.taskId),
                    ...values,
                  });
                if (table === s.ganttStudioStates)
                  fixture.studioVersion = values.version!;
              },
            };
          },
        }),
      }),
  }),
}));
vi.mock("../../core/idempotency", () => ({
  once: (
    _tx: unknown,
    _actor: unknown,
    _action: unknown,
    _key: unknown,
    _input: unknown,
    run: () => unknown
  ) => run(),
}));
vi.mock("../../core/policy", () => ({
  assertConstructionAccess: async () => {},
}));
vi.mock("../../core/audit", () => ({ recordChange: async () => {} }));
vi.mock("../material-requisitions/schedule-guards", () => ({
  assertDraftRequisitionSourceStarts: async () => {},
}));
vi.mock("./studio-state", () => ({ touchGanttStudioStates: async () => {} }));
vi.mock("./scheduling", async importOriginal => ({
  ...(await importOriginal<typeof import("./scheduling")>()),
  propagateScheduleChanges: async () => [],
}));

afterEach(() => vi.useRealTimers());
beforeEach(() => {
  fixture.tasks.clear();
  fixture.settings.clear();
  fixture.links.clear();
  fixture.nextLinkId = 100;
  Object.assign(fixture.project, {
    actualStartDate: null,
    actualEndDate: null,
    version: 0,
  });
  fixture.studioVersion = 0;
  fixture.workCalendar = null;
});

it("rolls up descendant execution dates and excludes cancelled tasks from ancestors and the project", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const plannedStart = "2026-11-16";
  const plannedEnd = "2026-11-19";
  for (const [id, parentId, name, level] of [
    [1, null, "Parent", 1],
    [2, 1, "Nested parent", 2],
    [3, 2, "Child", 3],
    [4, 2, "Cancelled sibling", 3],
  ] as const) {
    fixture.tasks.set(id, {
      id,
      parentId,
      name,
      statusId: 1,
      startDate: plannedStart,
      endDate: plannedEnd,
      priority: "medium",
      workCrews: [
        { teamId: 1, teamName: "سباكة", members: [{ id: 11, name: "عامل" }] },
      ],
      level,
      version: 0,
    });
  }
  const save = (
    status: "in_progress" | "completed",
    now: string,
    { edited = false, cancelled = false, duration = 4 } = {}
  ) => {
    vi.setSystemTime(new Date(now));
    return saveStudioState(
      ganttStudioStateInput.parse({
        key: randomUUID(),
        projectId: 1,
        version: fixture.studioVersion,
        state: {
          schemaVersion: 2,
          completionModel: "leaf-count-v1",
          project: {
            id: "PRJ-1",
            name: "Project",
            description: "",
            start: plannedStart,
            statusDate: plannedStart,
            deadline: null,
            mode: "smart",
          },
          calendar: {
            workingDays: [0, 1, 2, 3, 4],
            hoursPerDay: 8,
            holidays: [],
          },
          links: [],
          activity: [],
          tasks: [...fixture.tasks].map(([id, task]) => ({
            id: `T${id}`,
            parentId: task.parentId ? `T${task.parentId}` : null,
            name: id === 3 && edited ? "Renamed child" : task.name,
            duration: id === 3 ? duration : 4,
            phase: "Implementation",
            owner: "Employee",
            progress: 0,
            start: plannedStart,
            notBefore: null,
            notes: "",
            executionStatus: id === 3 ? status : "not_started",
            status:
              id === 3
                ? status
                : id === 4
                  ? "not_started"
                  : cancelled
                    ? "completed"
                    : "in_progress",
            pmStatusCode: id === 4 && cancelled ? "cancelled" : undefined,
            pmVersion: task.version,
            actualStart: "2020-01-01",
            actualEnd: "2020-01-02",
          })),
        },
      }),
      { user: { id: 1 } } as AccessContext
    );
  };

  const started = await save("in_progress", "2026-11-16T21:15:00Z");
  for (const task of started.state.tasks.slice(0, 3)) {
    expect(task.actualStart).toBe("2026-11-17");
    expect(task.actualEnd).toBeNull();
  }
  expect(fixture.project.actualStartDate).toBe("2026-11-17");
  const edited = await save("in_progress", "2026-11-18T12:00:00Z", {
    edited: true,
  });
  expect(edited.state.tasks[2].name).toBe("Renamed child");
  expect(fixture.tasks.get(3)?.workCrews).toEqual([
    { teamId: 1, teamName: "سباكة", members: [{ id: 11, name: "عامل" }] },
  ]);
  for (const task of edited.state.tasks.slice(0, 3))
    expect(task.actualStart).toBe("2026-11-17");

  const pending = await save("completed", "2026-11-22T12:00:00Z");
  expect(pending.state.tasks.map(task => task.actualEnd)).toEqual([
    null,
    null,
    "2026-11-22",
    null,
  ]);
  expect(fixture.project.actualEndDate).toBeNull();
  for (const timestamp of ["2026-11-24T12:00:00Z", "2026-11-25T12:00:00Z"]) {
    const completed = await save("completed", timestamp, { cancelled: true });
    for (const task of completed.state.tasks.slice(0, 3)) {
      expect(task.actualStart).toBe("2026-11-17");
      expect(task.actualEnd).toBe("2026-11-22");
      expect(task.progress).toBe(100);
    }
    expect(completed.state.tasks[3].pmStatusCode).toBe("cancelled");
    expect(fixture.project.actualEndDate).toBe("2026-11-22");
  }

  const version = fixture.studioVersion;
  const parentSettings = fixture.settings.get(1)!;
  fixture.settings.set(1, { ...parentSettings, endLocked: true });
  await expect(
    save("completed", "2026-11-26T12:00:00Z", {
      cancelled: true,
      duration: 5,
    })
  ).rejects.toThrow("لا يمكن تمديد نهاية المهمة الأم «Parent» لأنها مقفلة");
  expect(fixture.studioVersion).toBe(version);
  expect(fixture.tasks.get(1)?.endDate).toBe(plannedEnd);
  expect(fixture.tasks.get(2)?.endDate).toBe(plannedEnd);
  expect(fixture.tasks.get(3)?.endDate).toBe(plannedEnd);
});

it("keeps approved dates and schedules edits with the current central calendar", async () => {
  fixture.workCalendar = {
    version: 2,
    weeklyDaysOff: [5, 6],
    holidays: [
      {
        name: "Annual holiday",
        startDate: "2026-11-17",
        endDate: "2026-11-17",
      },
    ],
  };
  fixture.tasks.set(1, {
    id: 1,
    parentId: null,
    name: "Task",
    statusId: 1,
    startDate: "2026-11-16",
    endDate: "2026-11-19",
    priority: "medium",
    level: 1,
    version: 0,
  });

  const save = (duration: number, calendarRevision?: number) =>
    saveStudioState(
      ganttStudioStateInput.parse({
        key: randomUUID(),
        projectId: 1,
        version: fixture.studioVersion,
        calendarRevision,
        state: {
          schemaVersion: 2,
          completionModel: "leaf-count-v1",
          project: {
            id: "PRJ-1",
            name: "Project",
            description: "",
            start: "2026-11-16",
            statusDate: "2026-11-16",
            deadline: null,
            mode: "smart",
          },
          calendar: {
            workingDays: [0, 1, 2, 3, 4],
            hoursPerDay: 6,
            holidays: [],
          },
          tasks: [
            {
              id: "T1",
              parentId: null,
              name: "Task",
              duration,
              phase: "Implementation",
              owner: "Employee",
              progress: 0,
              start: "2026-11-16",
              notBefore: null,
              notes: "",
              executionStatus: "not_started",
              pmVersion: fixture.tasks.get(1)?.version,
            },
          ],
          links: [],
          activity: [],
        },
      }),
      { user: { id: 1 } } as AccessContext
    );

  await expect(save(2)).rejects.toMatchObject({ code: "CONFLICT" });
  expect(fixture.studioVersion).toBe(0);
  await expect(save(3, 2)).resolves.toMatchObject({
    state: {
      calendar: {
        hoursPerDay: 6,
        holidays: [{ date: "2026-11-17", name: "Annual holiday" }],
      },
      tasks: [{ start: "2026-11-16", duration: 3 }],
    },
  });
  expect(fixture.tasks.get(1)?.endDate).toBe("2026-11-19");
  await save(2, 2);
  expect(fixture.tasks.get(1)?.endDate).toBe("2026-11-18");
});

const actor = { user: { id: 1 } } as AccessContext;
const start = "2026-11-16";
function linkTasks() {
  for (const id of [1, 2])
    fixture.tasks.set(id, {
      id,
      projectId: 1,
      parentId: null,
      name: `Task ${id}`,
      statusId: 1,
      startDate: start,
      endDate: start,
      priority: "medium",
      level: 1,
      version: 0,
    });
}
function saveLinks(
  links: unknown[],
  shiftedTask?: number,
  durations: Record<number, number> = {}
) {
  return saveStudioState(
    ganttStudioStateInput.parse({
      key: randomUUID(),
      projectId: 1,
      version: fixture.studioVersion,
      state: {
        schemaVersion: 2,
        completionModel: "leaf-count-v1",
        project: {
          id: "PRJ-1",
          name: "Project",
          description: "",
          start,
          statusDate: start,
          deadline: null,
          mode: "smart",
        },
        calendar: {
          workingDays: [0, 1, 2, 3, 4],
          hoursPerDay: 8,
          holidays: [],
        },
        activity: [],
        links,
        tasks: [...fixture.tasks].map(([id, task]) => ({
          id: `T${id}`,
          parentId: task.parentId ? `T${task.parentId}` : null,
          name: task.name,
          duration: durations[id] ?? 1,
          phase: "Implementation",
          owner: "Employee",
          progress: 0,
          start: shiftedTask === id ? "2026-11-17" : task.startDate,
          notBefore: null,
          notes: "",
          executionStatus: "not_started",
          pmVersion: task.version,
        })),
      },
    }),
    actor
  );
}

it("keeps legacy links during lag edits and opts in after an explicit same-batch recreation", async () => {
  linkTasks();
  fixture.links.set(7, {
    id: 7,
    projectId: 1,
    fromTaskId: 1,
    toTaskId: 2,
    type: "SS",
    lagDays: 0,
    syncEndpoints: false,
    version: 0,
    createdBy: 1,
  });
  const edited = await saveLinks([
    {
      id: "L7",
      pmLinkId: 7,
      from: "T1",
      to: "T2",
      type: "SS",
      lag: 2,
      syncEndpoints: true,
    },
  ]);
  expect(edited.state.links[0]).toMatchObject({
    pmLinkId: 7,
    syncEndpoints: false,
    lag: 2,
  });
  expect(fixture.links.get(7)).toMatchObject({
    syncEndpoints: false,
    lagDays: 2,
    version: 1,
  });

  const recreated = await saveLinks([
    {
      id: "L_new",
      from: "T1",
      to: "T2",
      type: "SS",
      lag: -1,
      syncEndpoints: true,
    },
    {
      id: "L_finish",
      from: "T1",
      to: "T2",
      type: "FF",
      lag: 3,
      syncEndpoints: true,
    },
    {
      id: "L_fs",
      from: "T1",
      to: "T2",
      type: "FS",
      lag: 1,
      syncEndpoints: true,
    },
    {
      id: "L_sf",
      from: "T1",
      to: "T2",
      type: "SF",
      lag: 0,
      syncEndpoints: true,
    },
  ]);
  expect(fixture.links.has(7)).toBe(false);
  expect(recreated.state.links.map(link => link.syncEndpoints)).toEqual([
    true,
    true,
    false,
    false,
  ]);
  expect(recreated.state.links[0]).toMatchObject({
    id: "L100",
    pmLinkId: 100,
    lag: -1,
  });
  const next = await saveLinks(
    recreated.state.links.map(link => ({ ...link, syncEndpoints: false }))
  );
  expect(next.state.links).toEqual(recreated.state.links);
  expect(fixture.links.get(100)).toMatchObject({
    syncEndpoints: true,
    version: 0,
    lagDays: -1,
  });
  await saveLinks([]);
  const restored = await saveLinks([
    { ...edited.state.links[0], pmLinkId: undefined },
  ]);
  expect(restored.state.links[0].syncEndpoints).toBe(false);
});

it("keeps a studio link ID while converting SF to SS, then FF and back to FS", async () => {
  linkTasks();
  const first = await saveLinks([
    { id: "L_new", from: "T1", to: "T2", type: "SF", lag: 0 },
  ]);
  const link = first.state.links[0];
  for (const [type, syncEndpoints, version] of [
    ["SS", true, 1],
    ["FF", true, 2],
    ["FS", false, 3],
  ] as const) {
    const saved = await saveLinks([
      { ...link, type, syncEndpoints: !syncEndpoints },
    ]);
    expect(saved.state.links).toEqual([{ ...link, type, syncEndpoints }]);
    expect(fixture.links.get(100)).toMatchObject({
      type,
      syncEndpoints,
      version,
    });
    expect(fixture.links.size).toBe(1);
  }
});

it("keeps both IDs and opts in the changed types when swapping legacy SS and FF", async () => {
  linkTasks();
  const common = {
    projectId: 1,
    fromTaskId: 1,
    toTaskId: 2,
    lagDays: 0,
    syncEndpoints: false,
    version: 3,
    createdBy: 5,
  };
  fixture.links.set(7, { ...common, id: 7, type: "SS" });
  fixture.links.set(8, { ...common, id: 8, type: "FF" });
  const swapped = await saveLinks([
    { id: "L7", from: "T1", to: "T2", type: "FF", lag: 0 },
    { id: "L8", from: "T1", to: "T2", type: "SS", lag: 0 },
  ]);
  expect(swapped.state.links.map(link => link.pmLinkId)).toEqual([7, 8]);
  expect(fixture.links.size).toBe(2);
  for (const [id, type] of [
    [7, "FF"],
    [8, "SS"],
  ] as const) {
    expect(fixture.links.get(id)).toEqual({
      ...common,
      id,
      type,
      syncEndpoints: true,
      version: 4,
    });
  }
});

it("does not reuse the converted ID for a second link taking its old type", async () => {
  linkTasks();
  const first = await saveLinks([
    { id: "L_new", from: "T1", to: "T2", type: "FS", lag: 0 },
  ]);
  const converted = await saveLinks([
    { id: "L_other", from: "T1", to: "T2", type: "FS", lag: -1 },
    { ...first.state.links[0], type: "SS" },
  ]);
  expect(converted.state.links).toMatchObject([
    { pmLinkId: 101, type: "FS", syncEndpoints: false },
    { pmLinkId: 100, type: "SS", syncEndpoints: true },
  ]);
  expect(fixture.links.size).toBe(2);
});

it("does not bypass started-task guards on a type-only conversion", async () => {
  linkTasks();
  const first = await saveLinks([
    { id: "L_new", from: "T1", to: "T2", type: "SF", lag: 0 },
  ]);
  fixture.settings.set(2, { taskId: 2, actualStartDate: start });
  await expect(
    saveLinks([{ ...first.state.links[0], type: "SS" }], 2)
  ).rejects.toThrow("بدأت فعليًا");
  expect(fixture.links.get(100)?.type).toBe("SF");
});

it("keeps a source parent's finish when aligning its child to the parent's start", async () => {
  linkTasks();
  Object.assign(fixture.tasks.get(1)!, { endDate: "2026-11-19" });
  Object.assign(fixture.tasks.get(2)!, {
    parentId: 1,
    level: 2,
    startDate: "2026-11-19",
    endDate: "2026-11-19",
  });
  const result = await saveLinks(
    [{ id: "L_new", from: "T1", to: "T2", type: "SS", lag: 1, syncEndpoints: true }],
    2,
    { 1: 4 }
  );
  expect(result.state.tasks.map(task => task.duration)).toEqual([4, 1]);
  expect(fixture.tasks.get(1)?.endDate).toBe("2026-11-19");
  expect(fixture.tasks.get(2)?.startDate).toBe("2026-11-17");
});

it("recomputes the latest active child through two ancestors on save", async () => {
  linkTasks();
  const generous = "2026-11-19";
  Object.assign(fixture.tasks.get(1)!, { endDate: generous });
  Object.assign(fixture.tasks.get(2)!, {
    parentId: 1,
    level: 2,
    endDate: generous,
  });
  for (const id of [3, 4, 5])
    fixture.tasks.set(id, {
      ...fixture.tasks.get(2),
      id,
      level: 3,
      parentId: 2,
      statusId: id === 5 ? 4 : 1,
      endDate: id === 4 ? "2026-11-18" : generous,
    });
  const submitted = { 1: 4, 2: 4, 3: 1, 4: 3, 5: 4 };
  const result = await saveLinks([], undefined, submitted);
  expect(result.state.tasks.map(task => task.duration)).toEqual([3, 3, 1, 3, 4]);
  expect(fixture.tasks.get(1)?.endDate).toBe("2026-11-18");
  expect(fixture.tasks.get(2)?.endDate).toBe("2026-11-18");
  fixture.settings.set(1, { ...fixture.settings.get(1)!, endLocked: true });
  await saveLinks([], undefined, { ...submitted, 1: 3, 2: 3, 4: 2 });
  expect(fixture.tasks.get(1)?.endDate).toBe("2026-11-18");
  expect(fixture.tasks.get(2)?.endDate).toBe("2026-11-17");
});

it("does not expand or block an unrelated locked parent on a link-only save", async () => {
  linkTasks();
  fixture.tasks.set(3, { ...fixture.tasks.get(1), id: 3, name: "Locked" });
  fixture.tasks.set(4, {
    ...fixture.tasks.get(2),
    id: 4,
    parentId: 3,
    level: 2,
    startDate: "2026-11-18",
    endDate: "2026-11-18",
  });
  fixture.settings.set(3, { taskId: 3, endLocked: true });
  await saveLinks([{ id: "L_new", from: "T1", to: "T2", type: "FF", lag: 0 }]);
  expect(fixture.tasks.get(3)?.endDate).toBe(start);
});

it("blocks pre-shifted started descendants before saving a new synchronized link", async () => {
  linkTasks();
  fixture.tasks.set(3, {
    ...fixture.tasks.get(2),
    id: 3,
    parentId: 2,
    level: 2,
  });
  fixture.settings.set(3, { taskId: 3, actualStartDate: start });
  await expect(
    saveLinks([{ id: "L_new", from: "T1", to: "T2", type: "SS", lag: 1 }], 3)
  ).rejects.toThrow("بدأت فعليًا");
  expect(fixture.links.size).toBe(0);
});

it("ignores a cancelled child when checking its parent's locked finish", async () => {
  linkTasks();
  fixture.tasks.set(3, {
    ...fixture.tasks.get(2),
    id: 3,
    statusId: 4,
    parentId: 2,
    level: 2,
  });
  fixture.settings.set(2, { taskId: 2, endLocked: true });
  await saveLinks([], 3);
  expect(fixture.tasks.get(2)?.endDate).toBe(start);
});

it.each(["status", "actual date"])(
  "blocks a pre-shifted legacy successor with a started %s",
  async reason => {
    linkTasks();
    fixture.tasks.set(3, {
      ...fixture.tasks.get(2),
      id: 3,
      name: "Successor",
      statusId: reason === "status" ? 2 : 1,
    });
    if (reason === "actual date")
      fixture.settings.set(3, { taskId: 3, actualStartDate: start });
    fixture.links.set(7, {
      id: 7,
      projectId: 1,
      fromTaskId: 2,
      toTaskId: 3,
      type: "FS",
      lagDays: 0,
      syncEndpoints: false,
      version: 0,
      createdBy: 1,
    });
    await expect(
      saveLinks(
        [
          { id: "L_new", from: "T1", to: "T2", type: "SS", lag: 0 },
          { id: "L7", pmLinkId: 7, from: "T2", to: "T3", type: "FS", lag: 0 },
        ],
        3
      )
    ).rejects.toThrow("بدأت فعليًا");
    expect(fixture.links.size).toBe(1);
  }
);

it("applies the same policy to standalone saves and excludes cross-project links", async () => {
  linkTasks();
  const save = (type: string, fields = {}) =>
    saveLink(
      ganttLinkInput.parse({
        key: randomUUID(),
        projectId: 1,
        fromTaskId: 1,
        toTaskId: 2,
        type,
        lagDays: 2,
        syncEndpoints: true,
        ...fields,
      }),
      actor
    );
  await save("SS");
  expect(fixture.links.get(100)?.syncEndpoints).toBe(true);
  fixture.links.clear();
  await save("FS");
  expect(fixture.links.get(101)?.syncEndpoints).toBe(false);
  await save("FF", { id: 101, lagDays: -2 });
  expect(fixture.links.get(101)).toMatchObject({
    type: "FF",
    lagDays: -2,
    syncEndpoints: true,
  });
  fixture.links.clear();
  fixture.tasks.get(1)!.projectId = 2;
  await save("FF");
  expect(fixture.links.get(102)?.syncEndpoints).toBe(false);
  await save("SS", { id: 102 });
  expect(fixture.links.get(102)?.syncEndpoints).toBe(false);
});
