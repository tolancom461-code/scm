import { readFileSync } from "node:fs";
import vm from "node:vm";
import { describe, expect, it } from "vitest";
import type { z } from "zod";
import type { ganttStudioStateInput } from "@shared/gantt";

type State = z.infer<typeof ganttStudioStateInput>["state"];
type Task = State["tasks"][number];
type Link = State["links"][number];

// Execute the scheduler shipped in the iframe, without the DOM, host or save queue.
const html = readFileSync(
  new URL("../../../public/gantt-studio/index.html", import.meta.url),
  "utf8"
);
const engine = html
  .split("<script>")[1]
  .split("/* Gantt Studio 2.4 — shared data")[0];
const E = vm.runInNewContext(engine + "\nGanttEngine") as {
  editedLink(
    previous: Link | undefined,
    fields: Pick<Link, "id" | "from" | "to" | "type" | "lag">
  ): Link;
  normalizeCalendar(state: State): State;
  schedule(state: State): State;
  scheduleEdit(previous: State, next: State, repack?: boolean): State;
  shiftTasks(state: State, ids: string[], offset: number): { state: State };
};

const day = (n: number) => `2026-11-${String(n).padStart(2, "0")}`;

function task(id: string, start: number, duration = 1): Task {
  return {
    id,
    name: id,
    start: day(start),
    duration,
    parentId: null,
    notBefore: null,
    executionStatus: "not_started",
    progress: 0,
    phase: "",
    notes: "",
    owner: "",
  };
}

function board(startA = 2, startB = 4): State {
  return {
    schemaVersion: 2,
    completionModel: "leaf-count-v1",
    project: {
      id: "TEST",
      name: "Test",
      description: "",
      start: day(1),
      statusDate: day(1),
      mode: "smart",
      deadline: null,
    },
    // Thu 5 is followed by Sun 8. Fri 6 is off and Sat 7 is a holiday.
    calendar: {
      workingDays: [0, 1, 2, 3, 4, 6],
      holidays: [{ date: day(7), name: "Holiday" }],
      hoursPerDay: 8,
    },
    tasks: [
      task("A", startA, 3),
      task("B", startB),
      { ...task("unrelated", 17, 2), endLocked: true },
    ],
    links: [],
    baseline: null,
    activity: [],
  };
}

function sync(type: "SS" | "FF", lag = 0, from = "A", to = "B"): Link {
  return { id: from + type + to, from, to, type, lag, syncEndpoints: true };
}

function add(state: State, ...links: Link[]) {
  const next = structuredClone(state);
  next.links.push(...links);
  return E.scheduleEdit(state, next);
}

function spans(state: State) {
  return state.tasks.slice(0, 2).map(t => [t.start, t.duration]);
}

function drag(state: State, id: string, offset: number) {
  return E.shiftTasks(state, [id], offset).state;
}

function repack(state: State) {
  const next = structuredClone(state);
  next.project.mode = "smart";
  for (const t of next.tasks) t.notBefore = null;
  return E.scheduleEdit(state, E.schedule(E.normalizeCalendar(next)), true);
}

describe("scoped Gantt scheduling", () => {
  it("does not reschedule on a notes edit or on removing a link", () => {
    const before = board();
    before.links.push({ id: "old", from: "A", to: "B", type: "SS", lag: 0 });
    const after = structuredClone(before);
    after.tasks[1].notes = "New note";
    expect(E.scheduleEdit(before, after).tasks).toEqual(after.tasks);
    const removed = { ...after, links: [] };
    expect(E.scheduleEdit(after, removed).tasks).toEqual(after.tasks);
  });

  it("keeps unrelated and locked dates intact in a 483-task chart", () => {
    const before = board();
    for (let i = 0; i < 480; i++)
      before.tasks.push(task(`T${i}`, 10 + (i % 12)));
    const previous = structuredClone(before);
    const next = structuredClone(before);
    next.links.push({ id: "FS", from: "A", to: "B", type: "FS", lag: 0 });
    const proposed = structuredClone(next);
    const result = E.scheduleEdit(before, next);
    expect(result.tasks[1].start).toBe(day(5));
    expect(result.tasks.slice(2)).toEqual(previous.tasks.slice(2));
    expect(before).toEqual(previous);
    expect(next).toEqual(proposed);
  });

  it("repacks only on explicit reschedule and still protects locked dates", () => {
    const before = board();
    before.tasks[0].notBefore = day(2);
    const linked = add(before, sync("SS"), sync("FF"));
    const snapshot = structuredClone(linked);
    expect(() => repack(linked)).toThrow();
    expect(linked).toEqual(snapshot);
    linked.tasks[2].endLocked = false;
    const result = repack(linked);
    expect(result.tasks.map(t => t.start)).toEqual([day(1), day(1), day(1)]);
    expect(result.tasks[1].duration).toBe(3);
    expect(result.links).toEqual(linked.links);
  });

  it.each([undefined, false])(
    "keeps legacy links directional and preserves slack (flag %s)",
    flag => {
      const before = board();
      const legacy: Link = {
        id: "old",
        from: "A",
        to: "B",
        type: "SS",
        lag: 0,
      };
      if (flag !== undefined) legacy.syncEndpoints = flag;
      before.links.push(legacy);
      expect(spans(drag(before, "A", 1))).toEqual([
        [day(3), 3],
        [day(4), 1],
      ]);
      expect(spans(drag(before, "A", 3))).toEqual([
        [day(5), 3],
        [day(5), 1],
      ]);
      expect(spans(drag(before, "B", 1))).toEqual([
        [day(2), 3],
        [day(5), 1],
      ]);
    }
  );

  it("does not move the legacy FF predecessor when the successor finishes later", () => {
    const before = board();
    before.links.push({ id: "old", from: "A", to: "B", type: "FF", lag: 0 });
    expect(spans(drag(before, "B", 1))).toEqual([
      [day(2), 3],
      [day(5), 1],
    ]);
  });
});

describe("new endpoint synchronization in Gantt Studio", () => {
  it("preserves stored link identity and synchronization mode on dialog edits", () => {
    const fields = {
      id: "link",
      from: "A",
      to: "B",
      type: "SS",
      lag: 0,
    } as const;
    const legacy = { ...fields, pmLinkId: 41 };
    const marked = { ...legacy, syncEndpoints: true };
    const changed = { ...fields, type: "FF", lag: 2 } as const;
    expect(E.editedLink(marked, changed)).toMatchObject({
      ...changed,
      pmLinkId: 41,
      syncEndpoints: true,
    });
    expect(marked).toEqual({ ...fields, pmLinkId: 41, syncEndpoints: true });
    const retained = E.editedLink(legacy, { ...fields, lag: 1 });
    expect(retained.pmLinkId).toBe(41);
    expect(retained.syncEndpoints).not.toBe(true);
    expect(E.editedLink(undefined, fields).syncEndpoints).toBe(true);
    expect(E.editedLink(undefined, changed).syncEndpoints).toBe(true);
  });

  it("anchors the dragged-from task, even when the target was positioned manually", () => {
    const before = board();
    before.tasks[1].notBefore = day(4);
    expect(spans(add(before, sync("SS")))).toEqual([
      [day(2), 3],
      [day(2), 1],
    ]);
    const reverse = add(board(), sync("SS", 0, "B", "A"));
    expect(spans(reverse)).toEqual([
      [day(4), 3],
      [day(4), 1],
    ]);
  });

  it.each(["A", "B"])(
    "moves both starts when dragging %s later and earlier",
    id => {
      const linked = add(board(), sync("SS"));
      const later = drag(linked, id, 1);
      expect(spans(later)).toEqual([
        [day(3), 3],
        [day(3), 1],
      ]);
      const earlier = drag(later, id === "A" ? "B" : "A", -2);
      expect(spans(earlier)).toEqual([
        [day(1), 3],
        [day(1), 1],
      ]);
      expect(earlier.tasks[2]).toEqual(linked.tasks[2]);
      expect(earlier.links).toHaveLength(1);
    }
  );

  it.each(["A", "B"])(
    "moves both finishes without resizing when dragging %s",
    id => {
      const linked = add(board(2, 9), sync("FF"));
      expect(spans(linked)).toEqual([
        [day(2), 3],
        [day(4), 1],
      ]);
      expect(spans(drag(linked, id, 1))).toEqual([
        [day(3), 3],
        [day(5), 1],
      ]);
      expect(spans(drag(linked, id, -1))).toEqual([
        [day(1), 3],
        [day(3), 1],
      ]);
    }
  );

  it.each([
    { type: "SS", start: 5, lag: 1, target: 8, shift: -1, a: 4, b: 5 },
    { type: "SS", start: 9, lag: -2, target: 5, shift: 1, a: 10, b: 8 },
    { type: "FF", start: 3, lag: 1, target: 8, shift: -1, a: 2, b: 5 },
    { type: "FF", start: 5, lag: -2, target: 5, shift: 1, a: 8, b: 8 },
  ] as const)(
    "keeps $type lag $lag across days off in both directions",
    row => {
      const linked = add(board(row.start), sync(row.type, row.lag));
      expect(spans(linked)).toEqual([
        [day(row.start), 3],
        [day(row.target), 1],
      ]);
      expect(spans(drag(linked, "B", row.shift))).toEqual([
        [day(row.a), 3],
        [day(row.b), 1],
      ]);
    }
  );

  it.each(["SS", "FF"] as const)(
    "matches duration when combining endpoints, %s first",
    first => {
      const linked = add(
        add(board(), sync(first)),
        sync(first === "SS" ? "FF" : "SS")
      );
      expect(spans(linked)).toEqual([
        [day(2), 3],
        [day(2), 3],
      ]);
      const resize = structuredClone(linked);
      resize.tasks[1].duration = 5;
      expect(spans(E.scheduleEdit(linked, resize))).toEqual([
        [day(2), 5],
        [day(2), 5],
      ]);
    }
  );

  it("propagates across a chain without creating reverse edges", () => {
    const before = board();
    before.tasks.push(task("C", 8));
    const linked = add(add(before, sync("SS")), sync("FF", 1, "B", "C"));
    const result = drag(linked, "C", 1);
    expect(result.tasks.map(t => t.start)).toEqual([
      day(3),
      day(3),
      day(17),
      day(4),
    ]);
    expect(result.links).toEqual(linked.links);
  });

  it("edits either lag after both endpoints are linked, preserving the other endpoint", () => {
    const linked = add(board(), sync("SS"), sync("FF"));
    const first = structuredClone(linked);
    first.links[1].lag = 2;
    const longer = E.scheduleEdit(linked, first);
    expect(spans(longer)).toEqual([
      [day(2), 3],
      [day(2), 5],
    ]);
    const second = structuredClone(longer);
    second.links[0].lag = 1;
    const later = E.scheduleEdit(longer, second);
    expect(spans(later)).toEqual([
      [day(2), 3],
      [day(3), 4],
    ]);
    expect(spans(drag(later, "B", 1))).toEqual([
      [day(3), 3],
      [day(4), 4],
    ]);
  });

  it("honors the manual scheduling switch when moving a linked task", () => {
    const linked = add(board(), sync("SS"));
    linked.project.mode = "free";
    expect(spans(drag(linked, "B", 1))).toEqual([
      [day(2), 3],
      [day(3), 1],
    ]);
  });

  it.each([
    { type: "FS", initial: 3, after: 8 },
    { type: "SF", initial: 1, after: 4 },
    { type: "SS", initial: 2, after: 5 },
  ] as const)("updates a legacy $type downstream only when required", row => {
    const before = board(2, 2);
    before.tasks.push(task("C", row.initial));
    before.links.push({
      id: "old",
      from: "B",
      to: "C",
      type: row.type,
      lag: 0,
    });
    const linked = add(before, sync("SS"));
    const later = drag(linked, "A", 3);
    expect(later.tasks[3].start).toBe(day(row.after));
    const earlier = drag(later, "A", -1);
    expect(earlier.tasks[3].start).toBe(day(row.after));
    expect(drag(later, "C", 1).tasks.slice(0, 2)).toEqual(
      later.tasks.slice(0, 2)
    );
  });

  it("respects an independent not-before date on the follower", () => {
    const before = board();
    before.tasks[1].notBefore = day(3);
    expect(() => add(before, sync("SS"))).toThrow();
    const linked = add(before, sync("SS", 1));
    expect(linked.tasks[1].start).toBe(day(3));
  });

  it.each(["actualStart", "actualEnd"] as const)(
    "does not automatically move a follower with %s recorded",
    field => {
      const before = board();
      before.tasks[1][field] = day(4);
      expect(() => add(before, sync("SS"))).toThrow();
    }
  );

  it("does not let legacy dependencies displace an already started successor", () => {
    const before = board(2, 2);
    before.tasks.push({ ...task("C", 3), actualStart: day(3) });
    before.links.push({ id: "old", from: "B", to: "C", type: "FS", lag: 0 });
    const linked = add(before, sync("SS"));
    expect(() => drag(linked, "A", 1)).toThrow();
  });

  it("moves the synchronized subtree together and rejects a shorter interval that loses its child", () => {
    const before = board();
    before.tasks[1].duration = 4;
    before.tasks.push(
      { ...task("child", 8, 2), parentId: "B" },
      { ...task("leaf", 9), parentId: "child" }
    );
    const linked = add(before, sync("SS"));
    expect(linked.tasks.map(t => t.start)).toEqual([
      day(2),
      day(2),
      day(17),
      day(4),
      day(5),
    ]);
    expect(() => add(linked, sync("FF"))).toThrow();
  });

  it("rejects shrinking a synchronized parent below its own child", () => {
    const before = board();
    before.tasks.push({ ...task("child", 4), parentId: "A" });
    const linked = add(before, sync("SS"), sync("FF"));
    const resize = structuredClone(linked);
    resize.tasks[0].duration = 2;
    expect(() => E.scheduleEdit(linked, resize)).toThrow();
  });

  it("cannot push a synchronized child past a locked ancestor", () => {
    const before = board(5, 2);
    before.tasks[1].parentId = "parent";
    before.tasks.push(
      { ...task("parent", 2, 2), parentId: "root" },
      { ...task("root", 1, 4), endLocked: true }
    );
    const snapshot = structuredClone(before);
    expect(() => add(before, sync("SS"))).toThrow();
    expect(before).toEqual(snapshot);
  });

  it("rejects locked endpoint changes without modifying either input", () => {
    const before = board();
    before.tasks[1].startLocked = true;
    const snapshot = structuredClone(before);
    expect(() => add(before, sync("SS"))).toThrow();
    expect(before).toEqual(snapshot);
    const linked = add(board(), sync("FF"));
    linked.tasks[0].endLocked = true;
    const original = structuredClone(linked);
    expect(() => drag(linked, "B", 1)).toThrow();
    expect(linked).toEqual(original);
  });

  it("reports a conflicting old finish without converting the old link", () => {
    const before = board();
    before.links.push({ id: "old", from: "A", to: "B", type: "FF", lag: 0 });
    expect(() => add(before, sync("SS"))).toThrow(/FF/);
    expect(spans(before)).toEqual([
      [day(2), 3],
      [day(4), 1],
    ]);
    expect(before.links[0].syncEndpoints).toBeUndefined();
  });

  it("allows an unlocked parent to start earlier with a moved child", () => {
    const before = board();
    before.tasks[1].parentId = "summary";
    before.tasks.push({ ...task("summary", 4), notBefore: day(4) });
    const result = add(before, sync("SS"));
    expect(result.tasks[3]).toMatchObject({
      start: day(2),
      notBefore: day(2),
      duration: 3,
    });
  });

  it("leaves a cancelled follower in place for both link policies", () => {
    const before = board();
    before.tasks[1].pmStatusCode = "cancelled";
    const linked = add(before, sync("SS"));
    expect(linked.tasks).toEqual(before.tasks);
    expect(
      add(before, { id: "old", from: "A", to: "B", type: "FS", lag: 0 }).tasks
    ).toEqual(before.tasks);
  });

  it("rejects duplicates and explicit reverse edges", () => {
    const linked = add(board(), sync("SS"));
    expect(() => add(linked, { ...sync("SS"), id: "duplicate" })).toThrow();
    expect(() => add(linked, sync("SS", 0, "B", "A"))).toThrow();
  });
});
