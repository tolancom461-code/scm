import { readFileSync } from "node:fs";
import vm from "node:vm";
import { describe, expect, it } from "vitest";
import {
  analyzeGantt,
  GanttCalendar,
  type GanttLink,
  type GanttMetric,
  type GanttTask,
} from "../../../shared/gantt";

const html = readFileSync(
  new URL("../../../client/public/gantt-studio/index.html", import.meta.url),
  "utf8"
);
const engine = html
  .split("<script>")[1]
  .split("/* Gantt Studio 2.4 — shared data")[0];
const studio = vm.runInNewContext(engine + "\nGanttEngine") as {
  analyze(state: unknown): {
    metrics: Map<string, GanttMetric>;
    earlyFinish: string;
    criticalLinks: Set<string>;
  };
};

const settings = {
  workingDays: [0, 1, 2, 3, 4, 6],
  hoursPerDay: 8,
  holidays: [],
};
const day = (n: number) => "2026-12-" + n;
const cal = new GanttCalendar(day(12), settings);
const A = 270166,
  B = 270162,
  C = 270165,
  D = 270164;
function task(
  id: number,
  start: number,
  duration: number,
  floor?: number
): GanttTask {
  return {
    id,
    name: "T" + id,
    startDate: day(start),
    endDate: cal.finish(day(start), duration),
    parentId: null,
    notBefore: floor ? day(floor) : null,
    isMilestone: duration === 0,
    statusCode: "not_started",
    level: 1,
    version: 0,
  };
}
function sync(type: "SS" | "FF", lagDays = 0): GanttLink {
  return {
    id: type === "SS" ? 1 : 2,
    type,
    fromTaskId: A,
    toTaskId: B,
    lagDays,
    syncEndpoints: true,
  };
}

// Run each case through both engines, including the code actually served in the iframe.
function check(tasks: GanttTask[], links: GanttLink[]) {
  const server = analyzeGantt(tasks, links, settings);
  const ui = studio.analyze({
    schemaVersion: 2,
    project: {
      name: "تجربة36",
      start: day(12),
      statusDate: day(12),
      mode: "smart",
    },
    calendar: settings,
    tasks: tasks.map(t => ({
      id: t.name,
      name: t.name,
      start: t.startDate,
      notBefore: t.notBefore,
      duration: cal.duration(t.startDate, t.endDate, t.isMilestone),
      owner: "",
      phase: "",
      notes: "",
      progress: 0,
    })),
    links: links.map(l => ({
      id: "L" + l.id,
      from: "T" + l.fromTaskId,
      to: "T" + l.toTaskId,
      type: l.type,
      lag: l.lagDays,
      syncEndpoints: l.syncEndpoints,
    })),
  });
  expect(ui.earlyFinish).toBe(server.finish);
  expect([...ui.criticalLinks]).toEqual(
    server.criticalLinkIds.map(id => "L" + id)
  );
  for (const t of tasks) {
    const { duration, ...metric } = server.metrics[t.id];
    expect(duration).toBe(cal.duration(t.startDate, t.endDate, t.isMilestone));
    expect(ui.metrics.get(t.name)).toMatchObject(metric);
  }
  return server;
}

describe("تجربة36 synchronized critical path", () => {
  it("applies a follower floor to both SS dates and shares total and free float", () => {
    const { metrics } = check(
      [task(A, 14, 3), task(B, 14, 1, 14), task(C, 12, 10)],
      [sync("SS")]
    );
    for (const id of [A, B]) {
      expect(metrics[id]).toMatchObject({
        earlyStart: day(14),
        lateStart: day(20),
        totalFloat: 5,
        freeFloat: 5,
      });
    }
    expect(metrics[A].earlyFinish).toBe(day(16));
    expect(metrics[B].earlyFinish).toBe(day(14));
  });

  it("keeps exact finish offsets across Friday, including a milestone", () => {
    const { metrics } = check(
      [task(A, 16, 3), task(B, 17, 0, 17), task(C, 12, 10)],
      [sync("FF", -1)]
    );
    expect(metrics[A]).toMatchObject({
      earlyStart: day(16),
      earlyFinish: day(19),
      lateFinish: day(22),
    });
    expect(metrics[B]).toMatchObject({
      earlyFinish: day(17),
      lateFinish: day(21),
    });
  });

  it("propagates external predecessors and successors across both endpoints", () => {
    const result = check(
      [task(A, 15, 3), task(D, 19, 4), task(C, 12, 4), task(B, 16, 2)],
      [
        sync("SS", 1),
        sync("FF"),
        { id: 3, type: "FS", fromTaskId: C, toTaskId: B, lagDays: 0 },
        { id: 4, type: "FS", fromTaskId: A, toTaskId: D, lagDays: 0 },
      ]
    );
    expect(result.finish).toBe(day(22));
    expect(result.criticalLinkIds).toEqual([1, 2, 3, 4]);
    expect(result.metrics[A].earlyStart).toBe(day(15));
    expect(result.metrics[D].earlyStart).toBe(day(19));
    expect(result.issues).toEqual([]);
  });

  it("limits the group's free float using the outgoing dependency of any member", () => {
    const { metrics } = check(
      [task(A, 12, 3), task(B, 12, 1), task(C, 15, 1, 15), task(D, 12, 10)],
      [
        sync("SS"),
        { id: 3, type: "FS", fromTaskId: B, toTaskId: C, lagDays: 0 },
      ]
    );
    for (const id of [A, B])
      expect(metrics[id]).toMatchObject({ totalFloat: 7, freeFloat: 2 });
  });

  it("retains one-way scheduling for legacy links", () => {
    const { metrics } = check(
      [task(A, 12, 3), task(B, 14, 1, 14)],
      [{ ...sync("SS"), syncEndpoints: false }]
    );
    expect(metrics[A].earlyStart).toBe(day(12));
    expect(metrics[B].earlyStart).toBe(day(14));
  });

  it("reports impossible manual offsets while preserving independent groups", () => {
    const result = check(
      [task(A, 12, 3), task(B, 12, 1), task(C, 14, 3), task(D, 14, 1, 14)],
      [
        sync("SS"),
        sync("FF"),
        { ...sync("SS"), id: 3, fromTaskId: C, toTaskId: D },
      ]
    );
    expect(result.issues).toEqual([2]);
    expect(result.metrics[C].earlyStart).toBe(day(14));
  });
});
