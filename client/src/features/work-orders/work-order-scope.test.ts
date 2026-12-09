import { describe, expect, it } from "vitest";
import {
  scopeWorkOrderDocument,
  type WorkOrderDocument,
  type WorkOrderTask,
} from "@shared/work-orders";

function task(id: number, parentId: number | null): WorkOrderTask {
  return {
    id,
    parentId,
    name: `Frozen task ${id}`,
    startDate: `2026-12-${String(id).padStart(2, "0")}`,
    endDate: null,
    status: "Working",
    previousOrderNumber: null,
    requestNumbers: [],
    requestStatuses: {},
    materials: [],
    attachments: [],
    totalCost: null,
  };
}

function snapshot(): WorkOrderDocument {
  return {
    number: "WO-001-01",
    issuedAt: "2026-12-08T10:00:00Z",
    issuedBy: "Engineer",
    kind: "supplement",
    originalNumber: "WO-001",
    projectId: 7,
    projectName: "Frozen project",
    projectNumber: "PRJ-7",
    rootTaskId: 1,
    rootTaskName: "Frozen task 1",
    startDate: "2026-12-01",
    endDate: null,
    tasks: [
      task(1, null),
      task(2, 1),
      task(3, 2),
      task(4, 3),
      task(5, 4),
      task(6, 2),
      task(7, 1),
      task(8, null),
      task(9, 8),
    ],
    totalCost: null,
  };
}

describe("work order display scope", () => {
  it("groups selected main tasks with their direct children in the saved order", () => {
    const source = { ...snapshot(), displayTaskIds: [1, 8] };
    const original = structuredClone(source);
    const scoped = scopeWorkOrderDocument(source)!;
    expect(scoped.tasks.map(task => task.id)).toEqual([1, 2, 7, 8, 9]);
    expect(scoped.rootTaskName).toBe("Frozen task 1 / Frozen task 8");
    expect(scoped.displayTaskIds).toEqual([1, 8]);
    expect(source).toEqual(original);
    expect(
      scopeWorkOrderDocument(source, 8)!.tasks.map(task => task.id)
    ).toEqual([8, 9]);
    expect(
      scopeWorkOrderDocument(source, 2)!.tasks.map(task => task.id)
    ).toEqual([2]);
  });

  it("rejects missing, repeated and mixed non-root selections", () => {
    const source = snapshot();
    for (const ids of [[], [1, 1], [1, 999], [1, 2], [2, 3]]) {
      expect(scopeWorkOrderDocument(source, ids)).toBeNull();
    }
  });

  it("combines planned dates and costs only from selected scopes", () => {
    const source = snapshot();
    source.totalCost = 999;
    for (const id of [1, 2, 7, 8, 9]) {
      const row = source.tasks.find(task => task.id === id)!;
      row.totalCost = 10;
      row.endDate = row.startDate;
    }
    source.tasks.find(task => task.id === 1)!.endDate = "2026-12-07";
    source.tasks.find(task => task.id === 8)!.endDate = "2026-12-12";
    const scoped = scopeWorkOrderDocument(source, [1, 8])!;
    expect(scoped.totalCost).toBe(50);
    expect(scoped.startDate).toBe("2026-12-01");
    expect(scoped.endDate).toBe("2026-12-12");
  });

  it("shows the selected top-level task and its immediate children only", () => {
    const source = snapshot();
    const scoped = scopeWorkOrderDocument(source, 1)!;
    expect(scoped.tasks.map(task => task.id)).toEqual([1, 2, 7]);
    expect(
      scopeWorkOrderDocument(source, 8)!.tasks.map(task => task.id)
    ).toEqual([8, 9]);
  });

  it.each([2, 3, 4, 5, 6, 7, 9])(
    "shows only selected non-root task %i at any depth",
    selectedId => {
      const scoped = scopeWorkOrderDocument(snapshot(), selectedId)!;
      expect(scoped.tasks.map(task => task.id)).toEqual([selectedId]);
      expect(scoped).toMatchObject({
        displayTaskId: selectedId,
        rootTaskId: selectedId,
        rootTaskName: `Frozen task ${selectedId}`,
        startDate: `2026-12-${String(selectedId).padStart(2, "0")}`,
        endDate: null,
        number: "WO-001-01",
        originalNumber: "WO-001",
        kind: "supplement",
      });
    }
  );

  it("uses the persisted selection for archived supplements and allows task context to override it", () => {
    const source = { ...snapshot(), displayTaskId: 4 };
    expect(scopeWorkOrderDocument(source)!.tasks.map(task => task.id)).toEqual([
      4,
    ]);
    expect(
      scopeWorkOrderDocument(source, 1)!.tasks.map(task => task.id)
    ).toEqual([1, 2, 7]);
  });

  it("falls back to the frozen root for historical snapshots without a persisted selection", () => {
    const source = snapshot();
    expect(source.displayTaskId).toBeUndefined();
    expect(scopeWorkOrderDocument(source)!.tasks.map(task => task.id)).toEqual([
      1, 2, 7,
    ]);
    source.rootTaskId = 3;
    expect(scopeWorkOrderDocument(source)!.tasks.map(task => task.id)).toEqual([
      3,
    ]);
  });

  it("returns null when the requested frozen task is missing", () => {
    const source = snapshot();
    expect(scopeWorkOrderDocument(source, 999)).toBeNull();
    expect(
      scopeWorkOrderDocument({ ...source, displayTaskId: 999 })
    ).toBeNull();
    expect(scopeWorkOrderDocument({ ...source, tasks: [] })).toBeNull();
  });

  it("keeps all frozen source rows and evidence unchanged", () => {
    const source = snapshot();
    source.tasks[2].materials.push({
      id: 11,
      requestNumber: "MR-11",
      itemName: "Frozen material",
      quantity: "2",
      unit: "L",
      needDate: "2026-12-03",
      unitCost: null,
      totalCost: null,
    });
    source.tasks[2].attachments.push({
      id: 12,
      fileName: "frozen.pdf",
      mimeType: "application/pdf",
      url: "/documents/files/12",
    });
    const original = structuredClone(source);
    for (const row of source.tasks) Object.freeze(row);
    Object.freeze(source.tasks);
    Object.freeze(source);
    const scoped = scopeWorkOrderDocument(source, 3)!;
    expect(scoped).not.toBe(source);
    expect(scoped.tasks).not.toBe(source.tasks);
    expect(scoped.tasks[0]).toEqual(original.tasks[2]);
    expect(source).toEqual(original);
  });

  it("recalculates known totals for visible newly issued tasks only", () => {
    const source = snapshot();
    source.totalCost = 900;
    source.tasks[0].totalCost = 10;
    source.tasks[1].totalCost = 20;
    source.tasks[6].totalCost = 70;
    source.tasks[6].previousOrderNumber = "WO-001";
    expect(scopeWorkOrderDocument(source, 1)!.totalCost).toBe(30);
    expect(scopeWorkOrderDocument(source, 2)!.totalCost).toBe(20);
    source.tasks[6].totalCost = null;
    expect(scopeWorkOrderDocument(source, 1)!.totalCost).toBe(30);
  });

  it("keeps totals unknown if the order or any visible current task has no known total", () => {
    const source = snapshot();
    source.tasks[1].totalCost = 20;
    expect(scopeWorkOrderDocument(source, 2)!.totalCost).toBeNull();
    source.totalCost = 900;
    expect(scopeWorkOrderDocument(source, 1)!.totalCost).toBeNull();
    source.tasks[1].totalCost = null;
    expect(scopeWorkOrderDocument(source, 2)!.totalCost).toBeNull();
  });
});
