import { describe, expect, it } from "vitest";
import { GanttCalendar } from "../../../shared/gantt";
import {
  calendarDays,
  dependencyDateMovement,
  dependencyTargetMovement,
  lockedTaskDateChanged,
  planDependencyMovement,
  propagateTaskChanges,
  shiftIso,
} from "./scheduling";

describe("project schedule date movement", () => {
  it("keeps the duration while shifting from planned to actual start", () => {
    const delta = calendarDays("2026-10-01", "2026-10-03");
    expect(delta).toBe(2);
    expect(shiftIso("2026-10-01", delta)).toBe("2026-10-03");
    expect(shiftIso("2026-10-10", delta)).toBe("2026-10-12");
  });

  it("calculates extension days from the original planned finish", () => {
    expect(calendarDays("2026-10-20", "2026-10-27")).toBe(7);
  });

  it("blocks changes only to the locked task endpoint", () => {
    const dates = { startDate: "2026-10-01", endDate: "2026-10-05" };
    const nextStart = { ...dates, startDate: "2026-10-02" };
    const nextEnd = { ...dates, endDate: "2026-10-06" };
    const startLock = { startLocked: true, endLocked: false };
    const endLock = { startLocked: false, endLocked: true };
    expect(lockedTaskDateChanged(dates, nextStart, startLock)).toBe(true);
    expect(lockedTaskDateChanged(dates, nextEnd, startLock)).toBe(false);
    expect(lockedTaskDateChanged(dates, nextStart, endLock)).toBe(false);
    expect(lockedTaskDateChanged(dates, nextEnd, endLock)).toBe(true);
  });
});

describe("Studio dependency calendars", () => {
  const calendar = new GanttCalendar("2026-10-29", {
    workingDays: [1, 2, 3, 4, 5],
    hoursPerDay: 8,
    holidays: [{ date: "2026-11-02", name: "Office closure" }],
  });
  const fs = { type: "FS", lagDays: 0 };
  const predecessor = {
    projectId: 1,
    startDate: "2026-10-29",
    endDate: "2026-10-30",
    isMilestone: false,
  };
  const successor = {
    ...predecessor,
    startDate: "2026-10-30",
    endDate: "2026-11-03",
  };

  it("leaves internal dependencies manual in free mode and still moves cross-project successors", () => {
    const editor = { projectId: 1, mode: "free" as const, calendar };
    expect(
      dependencyDateMovement(fs, predecessor, successor, editor)
    ).toBeNull();
    const external = { ...successor, projectId: 2 };
    const move = dependencyDateMovement(fs, predecessor, external, editor);
    expect(move?.(external, false)).toEqual({
      startDate: "2026-10-31",
      endDate: "2026-11-04",
    });
  });

  it("moves smart-mode successors by working days and preserves their working duration", () => {
    const editor = { projectId: 1, mode: "smart" as const, calendar };
    const move = dependencyDateMovement(fs, predecessor, successor, editor);
    expect(move?.(successor, false)).toEqual({
      startDate: "2026-11-03",
      endDate: "2026-11-04",
    });
  });

  it("keeps a milestone and its smart-mode finish-to-start successor on the same day", () => {
    const editor = { projectId: 1, mode: "smart" as const, calendar };
    const milestone = {
      ...predecessor,
      startDate: predecessor.endDate,
      isMilestone: true,
    };
    expect(dependencyDateMovement(fs, milestone, successor, editor)).toBeNull();
  });
});

describe("task-centered cross-project dependency movement", () => {
  const from = {
    task: {
      id: 1,
      name: "Drawings",
      parentId: null,
      projectId: 1,
      startDate: "2026-11-01",
      endDate: "2026-11-05",
    },
    status: "done",
    settings: null,
  };
  const to = {
    task: {
      id: 2,
      name: "Install",
      parentId: null,
      projectId: 2,
      startDate: "2026-11-04",
      endDate: "2026-11-08",
    },
    status: "not_started",
    settings: null,
  };
  const child = {
    ...to,
    task: {
      ...to.task,
      id: 3,
      parentId: to.task.id,
      name: "Equipment",
      startDate: "2026-11-07",
    },
  };

  it("computes the dates to write without modifying the source schedule", () => {
    const move = dependencyTargetMovement({ type: "FS", lagDays: 1 }, from, to);
    const planned = planDependencyMovement(to.task.id, [to, child], move!);

    expect(planned.movingIds).toEqual([2, 3]);
    expect(planned.movingTasks.map(row => row.dates)).toEqual([
      { startDate: "2026-11-07", endDate: "2026-11-11" },
      { startDate: "2026-11-10", endDate: "2026-11-11" },
    ]);
    expect(to.task.startDate).toBe("2026-11-04");
    expect(child.task.startDate).toBe("2026-11-07");
  });

  it("uses the same started-task and descendant lock guards for preview and save", () => {
    const link = { type: "FS", lagDays: 0 };
    const started = { ...to, status: "working" };
    expect(() => dependencyTargetMovement(link, from, started)).toThrow(
      "Install"
    );
    expect(
      dependencyTargetMovement({ ...link, lagDays: -2 }, from, started)
    ).toBeNull();

    const move = dependencyTargetMovement(link, from, to);
    const locked = {
      ...child,
      settings: { isMilestone: false, startLocked: false, endLocked: true },
    };
    expect(() =>
      planDependencyMovement(to.task.id, [to, locked], move!)
    ).toThrow("Equipment");
  });
});

const noChanges = { dateTaskIds: [], projectIds: [] };
const edge = (fromTaskId: number, toTaskId: number, lagDays = 0) => ({
  id: fromTaskId * 100 + toTaskId,
  fromTaskId,
  toTaskId,
  type: "SS",
  lagDays,
});

describe("opt-in endpoint synchronization", () => {
  const calendar = new GanttCalendar("2026-10-29", {
    workingDays: [0, 1, 2, 3, 4],
    hoursPerDay: 8,
    holidays: [{ date: "2026-11-01", name: "Closure" }],
  });
  const editor = { projectId: 1, mode: "smart" as const, calendar };
  function row(
    id: number,
    start: number,
    end: number,
    parentId: number | null = null
  ) {
    return {
      task: {
        id,
        parentId,
        projectId: 1,
        name: `Task ${id}`,
        startDate: calendar.date(start),
        endDate: calendar.date(end),
      },
      status: "not_started",
      settings: { startLocked: false, endLocked: false, isMilestone: false },
    };
  }
  const ss = { ...edge(1, 2), syncEndpoints: true };
  const ff = { ...ss, id: 202, type: "FF" };
  const dates = (item: ReturnType<typeof row>) => [
    calendar.index(item.task.startDate),
    calendar.index(item.task.endDate),
  ];
  async function run(
    rows: ReturnType<typeof row>[],
    links: Parameters<typeof propagateTaskChanges>[1],
    dependencyTaskIds: number[],
    dependencyLinkIds: number[] = []
  ) {
    const writes: number[] = [];
    await propagateTaskChanges(
      { sharedTaskIds: [], dependencyTaskIds, dependencyLinkIds },
      links,
      async () => noChanges,
      async link => {
        const from = rows.find(row => row.task.id === link.fromTaskId)!;
        const to = rows.find(row => row.task.id === link.toTaskId)!;
        const move = dependencyTargetMovement(link, from, to, editor);
        if (!move) return noChanges;
        const { movingTasks, movingIds } = planDependencyMovement(
          link.toTaskId,
          rows,
          move,
          link.syncEndpoints
            ? { fromTaskId: link.fromTaskId, links, editor }
            : undefined
        );
        for (const { task, dates } of movingTasks) Object.assign(task, dates);
        writes.push(...movingIds);
        return { dateTaskIds: movingIds, projectIds: [1] };
      }
    );
    return writes;
  }

  it("uses the drag origin even when pulling the target earlier, then follows edits in reverse", async () => {
    const a = row(1, 0, 2);
    const b = row(2, 4, 4);
    const links = [{ ...ss, lagDays: 1 }, edge(3, 4)];
    // An unrelated broken schedule is intentionally not present in the loaded rows.
    expect(await run([a, b], links, [], [ss.id])).toEqual([2]);
    expect(b.task.startDate).toBe("2026-11-02");
    expect(dates(a)).toEqual([0, 2]);
    expect(dates(b)).toEqual([1, 1]);
    const edited = row(2, 3, 3);
    expect(await run([a, edited], links, [2])).toEqual([1]);
    expect(dates(a)).toEqual([2, 4]);
    expect(await run([a, edited], links, [1, 2])).toEqual([]);
  });

  it("aligns a visible finish in either direction, including a milestone and a negative lag", async () => {
    const a = row(1, 1, 4);
    const b = row(2, 7, 7);
    b.settings.isMilestone = true;
    const links = [{ ...ff, lagDays: -1 }];
    expect(await run([a, b], links, [], [ff.id])).toEqual([2]);
    expect(dates(b)).toEqual([3, 3]);
    b.task.startDate = b.task.endDate = calendar.date(1);
    expect(await run([a, b], links, [2])).toEqual([1]);
    expect(dates(a)).toEqual([-1, 2]);
  });

  it("applies SS + FF to the same target once, regardless of save order", async () => {
    const a = row(1, 0, 2);
    const b = row(2, 6, 6);
    expect(await run([a, b], [ff, ss], [], [ss.id, ff.id])).toEqual([2]);
    expect(dates(b)).toEqual([0, 2]);
    expect(dates(a)).toEqual([0, 2]);
    const edited = row(2, 1, 6);
    expect(await run([a, edited], [ss, ff], [2])).toEqual([1]);
    expect(dates(a)).toEqual([1, 6]);
  });

  it("keeps the two lags independent and rejects impossible dates", async () => {
    const a = row(1, 0, 2);
    const b = row(2, 0, 0);
    const pair = [
      { ...ss, lagDays: -2 },
      { ...ff, lagDays: 1 },
    ];
    await run([a, b], pair, [], [ff.id]);
    expect(dates(b)).toEqual([-2, 3]);
    await run([a, row(2, 0, 6)], pair, [2]);
    expect(dates(a)).toEqual([2, 5]);
    await expect(run([a, b], [{ ...ss, lagDays: 5 }, ff], [1])).rejects.toThrow(
      "فاصل"
    );
    await expect(
      run([a, b], [ss, { ...ff, lagDays: 1999 }], [1])
    ).rejects.toThrow("2000");
    b.settings.isMilestone = true;
    await expect(run([a, b], [ss, ff], [1])).rejects.toThrow("مدة");
  });

  it("follows a chain in either direction, leaving legacy SS, FF and other relations directional", async () => {
    const a = row(1, 0, 2);
    const b = row(2, 0, 0);
    const c = row(3, 4, 4);
    const links = [ss, { ...edge(2, 3), syncEndpoints: true }];
    expect(await run([a, b, c], links, [3])).toEqual([2, 1]);
    expect(dates(a)).toEqual([4, 6]);
    for (const link of [
      edge(1, 2),
      { ...ff, syncEndpoints: false },
      { ...ss, type: "FS" },
    ]) {
      expect(await run([a, row(2, 0, 0)], [link], [2])).toEqual([]);
      expect(await run([a, row(2, 9, 9)], [link], [1])).toEqual([]);
    }
  });

  it("keeps manual mode and cross-project calendar behavior", () => {
    const from = row(1, 0, 2);
    const to = row(2, 5, 6);
    expect(
      dependencyTargetMovement(ss, from, to, { ...editor, mode: "free" })
    ).toBeNull();
    to.task.projectId = 2;
    expect(dependencyTargetMovement(ss, from, to, editor)).toBeNull();
  });

  it("checks existing local predecessors only when the affected endpoint would move earlier", async () => {
    const rows = [row(1, 0, 2), row(2, 5, 5), row(3, 1, 3)];
    const predecessor = { ...edge(3, 2), type: "FS" };
    await expect(run(rows, [ss, predecessor], [], [ss.id])).rejects.toThrow(
      "Task 3"
    );
    expect(await run(rows, [ss, edge(3, 4)], [], [ss.id])).toEqual([2]);
  });

  it("rejects contradictory exact paths rather than undoing a change to the anchor", async () => {
    const rows = [row(1, 0, 0), row(2, 1, 1), row(3, 1, 1)];
    const links = [
      ss,
      { ...edge(1, 3), syncEndpoints: true },
      { ...edge(2, 3, 1), syncEndpoints: true },
    ];
    await expect(run(rows, links, [1])).rejects.toThrow("المهمة الأساسية");
  });

  it("preserves a child anchor and its siblings when adjusting a parent, and refuses to displace the anchor", async () => {
    const parent = row(2, 0, 5);
    const child = row(1, 2, 4, 2);
    const sibling = row(3, 3, 5, 2);
    expect(await run([parent, child, sibling], [ss], [], [ss.id])).toEqual([2]);
    expect(dates(parent)).toEqual([2, 7]);
    expect(dates(child)).toEqual([2, 4]);
    await expect(
      run([parent, child, sibling], [ss, ff], [], [ff.id])
    ).rejects.toThrow("Task 3");
    await expect(
      run([row(1, 0, 4), row(2, 1, 3, 1)], [{ ...ss, lagDays: -1 }], [1])
    ).rejects.toThrow("Task 1");
  });

  it("guards started descendants, locked endpoints and explicit earliest starts", () => {
    const a = row(1, 0, 2);
    const b = row(2, 2, 5);
    const child = row(3, 3, 4, 2);
    const move = dependencyTargetMovement(ss, a, b, editor)!;
    for (const settings of [
      { ...child.settings, actualStartDate: child.task.startDate },
      { ...child.settings, endLocked: true },
      { ...child.settings, notBefore: calendar.date(2) },
    ]) {
      expect(() =>
        planDependencyMovement(2, [b, { ...child, settings }], move, {
          fromTaskId: 1,
          links: [ss],
          editor,
        })
      ).toThrow("Task 3");
    }
    const implicit = {
      ...child,
      settings: { ...child.settings, notBefore: child.task.startDate },
    };
    expect(
      planDependencyMovement(2, [b, implicit], move, {
        fromTaskId: 1,
        links: [ss],
        editor,
      }).movingIds
    ).toEqual([2, 3]);
  });

  it("skips cancelled children and guards actual dates even on a downstream legacy link", async () => {
    const cancelled = { ...row(3, 5, 9, 2), status: "cancelled" };
    const rows = [row(1, 0, 2), row(2, 4, 5), cancelled];
    expect(await run(rows, [ss], [], [ss.id])).toEqual([2]);
    expect(dates(cancelled)).toEqual([5, 9]);
    const target = row(4, 0, 0);
    const move = dependencyTargetMovement(
      edge(2, 4),
      row(2, 4, 5),
      target,
      editor
    )!;
    const started = {
      ...target,
      settings: { ...target.settings, actualEndDate: target.task.endDate },
    };
    expect(() => planDependencyMovement(4, [started], move)).toThrow("Task 4");
  });

  it("visits each affected sync link once in a long chain, skipping every unrelated branch", async () => {
    const chain = Array.from({ length: 482 }, (_, i) => ({
      ...edge(i + 1, i + 2),
      syncEndpoints: true,
    }));
    let visits = 0;
    await propagateTaskChanges(
      { sharedTaskIds: [], dependencyTaskIds: [483] },
      [...chain, edge(700, 701)],
      async () => noChanges,
      async link => {
        visits++;
        return { dateTaskIds: [link.toTaskId], projectIds: [1] };
      }
    );
    expect(visits).toBe(482);
  });
});

describe("schedule change propagation", () => {
  it("starts with only the explicitly saved link, then follows resulting changes", async () => {
    const checked: number[] = [];
    const selected = edge(1, 3);
    await propagateTaskChanges(
      {
        sharedTaskIds: [],
        dependencyTaskIds: [],
        dependencyLinkIds: [selected.id],
      },
      [edge(1, 2), selected, edge(3, 4)],
      async () => noChanges,
      async link => {
        checked.push(link.toTaskId);
        return { dateTaskIds: [link.toTaskId], projectIds: [1] };
      }
    );
    expect(checked).toEqual([3, 4]);
  });

  it("revisits successors after a longer predecessor path changes the dates", async () => {
    const starts = new Map([[1, 10]]);
    await propagateTaskChanges(
      { sharedTaskIds: [], dependencyTaskIds: [1] },
      [edge(1, 2), edge(1, 4), edge(2, 3), edge(4, 5), edge(5, 2, 3)],
      async () => noChanges,
      async ({ fromTaskId, toTaskId, lagDays }) => {
        const required = starts.get(fromTaskId)! + lagDays;
        if ((starts.get(toTaskId) ?? 0) >= required) return noChanges;
        starts.set(toTaskId, required);
        return { dateTaskIds: [toTaskId], projectIds: [1] };
      }
    );
    expect(starts.get(3)).toBe(13);
  });

  it("follows date changes from shared peers, descendants and rolled-up ancestors", async () => {
    const checked: number[] = [];
    const affected = await propagateTaskChanges(
      { sharedTaskIds: [1], dependencyTaskIds: [] },
      [edge(2, 3), edge(4, 7), edge(5, 8), edge(6, 9)],
      async (taskId, includeStatusAndAssignees) => {
        if (taskId === 1 && includeStatusAndAssignees)
          return { dateTaskIds: [2], projectIds: [10] };
        if (taskId === 4 && !includeStatusAndAssignees)
          return { dateTaskIds: [6], projectIds: [30] };
        return noChanges;
      },
      async ({ fromTaskId, toTaskId }) => {
        checked.push(fromTaskId);
        return fromTaskId === 2
          ? { dateTaskIds: [toTaskId, 4, 5], projectIds: [20] }
          : noChanges;
      }
    );
    expect(checked).toEqual([2, 4, 5, 6]);
    expect(affected).toEqual([10, 20, 30]);
  });

  it("rejects schedule effects that keep changing each other", async () => {
    await expect(
      propagateTaskChanges(
        { sharedTaskIds: [], dependencyTaskIds: [1] },
        [edge(1, 2)],
        async taskId =>
          taskId === 2 ? { dateTaskIds: [1], projectIds: [1] } : noChanges,
        async () => ({ dateTaskIds: [2], projectIds: [2] })
      )
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
});
