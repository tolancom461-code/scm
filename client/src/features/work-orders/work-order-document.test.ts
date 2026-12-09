import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import {
  scopeWorkOrderDocument,
  type WorkOrderDocument as Snapshot,
  type WorkOrderTask,
} from "@shared/work-orders";
import { WorkOrderDocument } from "./WorkOrderDocument";
import { scopedAttachments, workOrderMarkup } from "./print-layout";

const task = (
  id: number,
  parentId: number | null,
  name: string
): WorkOrderTask => ({
  id,
  parentId,
  name,
  startDate: "2026-12-08",
  endDate: null,
  status: "Working",
  previousOrderNumber: null,
  requestNumbers: [],
  requestStatuses: {},
  materials: [],
  attachments: [
    {
      id: id + 100,
      fileName: name + ".pdf",
      mimeType: "application/pdf",
      url: "/documents/files/" + (id + 100),
    },
  ],
  totalCost: null,
});

function snapshot(): Snapshot {
  return {
    number: "WO-PRJ-7-001",
    issuedAt: "2026-12-08T09:00:00Z",
    issuedBy: "Engineer",
    kind: "original",
    originalNumber: null,
    projectId: 7,
    projectNumber: "PRJ-7",
    projectName: "Project",
    rootTaskId: 1,
    rootTaskName: "Electrical",
    startDate: "2026-12-08",
    endDate: null,
    tasks: [
      task(1, null, "Electrical"),
      task(2, 1, "Lighting"),
      task(3, 2, "Lamp installation"),
      task(4, 3, "Lamp testing"),
      task(5, 1, "Cabling"),
    ],
    totalCost: null,
  };
}

beforeEach(() => vi.stubGlobal("React", React));
afterEach(() => vi.unstubAllGlobals());

describe("work order preview and print use the selected task", () => {
  it("prints several selected main tasks with independent hierarchical numbers", () => {
    const source = snapshot();
    source.tasks.push(
      task(6, null, "Plumbing"),
      task(7, 6, "Water line"),
      task(8, 7, "Valve inspection")
    );
    source.displayTaskIds = [1, 6];
    const scoped = scopeWorkOrderDocument(source)!;
    const markup = workOrderMarkup(scoped);
    expect(markup).toContain(
      "<h2>المهام الرئيسية · Electrical / Plumbing</h2>"
    );
    expect(markup).toContain('<td><bdi dir="ltr">1</bdi> ـ Electrical');
    expect(markup).toContain('<td><bdi dir="ltr">1.1</bdi> ـ Lighting');
    expect(markup).toContain('<td><bdi dir="ltr">1.2</bdi> ـ Cabling');
    expect(markup).toContain('<td><bdi dir="ltr">2</bdi> ـ Plumbing');
    expect(markup).toContain('<td><bdi dir="ltr">2.1</bdi> ـ Water line');
    expect(markup).not.toContain("Valve inspection");
    expect(markup).not.toContain("Lamp installation");
    expect(scopedAttachments(scoped).map(row => row.file.id)).toEqual([
      101, 102, 105, 106, 107,
    ]);
    const archived = renderToStaticMarkup(
      React.createElement(WorkOrderDocument, { snapshot: source })
    );
    expect(archived).toContain("Plumbing");
    expect(archived).toContain("&gt;2.1&lt;/bdi&gt; ـ Water line");
    expect(archived).not.toContain("Valve inspection");
    const fromSingleTask = renderToStaticMarkup(
      React.createElement(WorkOrderDocument, { snapshot: source, taskId: 7 })
    );
    expect(fromSingleTask).toContain("Water line");
    expect(fromSingleTask).not.toContain("Plumbing");
    expect(fromSingleTask).not.toContain("Lighting");
  });

  it("shows the main task and direct children, including an empty main-task row", () => {
    const source = snapshot();
    const scoped = scopeWorkOrderDocument(source, 1)!;
    const markup = workOrderMarkup(scoped);
    expect(markup).toContain('<td><bdi dir="ltr">1</bdi> ـ Electrical');
    expect(markup).toContain('<td><bdi dir="ltr">1.1</bdi> ـ Lighting');
    expect(markup).toContain('<td><bdi dir="ltr">1.2</bdi> ـ Cabling');
    expect(markup).toContain("<h2>المهمة الرئيسية · Electrical</h2>");
    expect(markup).toContain("Lighting");
    expect(markup).toContain("Cabling");
    expect(markup).not.toContain("Lamp installation");
    expect(markup).not.toContain("Lamp testing");
    expect(scopedAttachments(scoped).map(row => row.file.id)).toEqual([
      101, 102, 105,
    ]);
    const rendered = renderToStaticMarkup(
      React.createElement(WorkOrderDocument, { snapshot: source, taskId: 1 })
    );
    expect(rendered).toContain("Lighting");
    expect(rendered).not.toContain("Lamp installation");
  });

  it.each([
    [2, "Lighting"],
    [3, "Lamp installation"],
    [4, "Lamp testing"],
  ])(
    "opens task %i alone even when its saved order belongs to an ancestor",
    (taskId, name) => {
      const source = snapshot();
      const rendered = renderToStaticMarkup(
        React.createElement(WorkOrderDocument, {
          snapshot: source,
          taskId: Number(taskId),
        })
      );
      expect(rendered).toContain(name);
      expect(
        workOrderMarkup(scopeWorkOrderDocument(source, Number(taskId))!)
      ).toContain('<td><bdi dir="ltr">1</bdi> ـ ' + name);
      expect(
        workOrderMarkup(scopeWorkOrderDocument(source, Number(taskId))!)
      ).toContain("<h2>المهمة · " + name + "</h2>");
      for (const row of source.tasks.filter(row => row.id !== taskId)) {
        expect(rendered).not.toContain(row.name);
      }
      expect(
        scopedAttachments(scopeWorkOrderDocument(source, Number(taskId))!).map(
          row => row.file.id
        )
      ).toEqual([Number(taskId) + 100]);
    }
  );

  it("reopens a newly issued child supplement from its frozen selection", () => {
    const source: Snapshot = {
      ...snapshot(),
      displayTaskId: 3,
      kind: "supplement",
      originalNumber: "WO-PRJ-7-001",
    };
    const rendered = renderToStaticMarkup(
      React.createElement(WorkOrderDocument, { snapshot: source })
    );
    expect(rendered).toContain("Lamp installation");
    expect(rendered).not.toContain("Lighting");
    expect(rendered).not.toContain("Lamp testing");
    const fromMain = renderToStaticMarkup(
      React.createElement(WorkOrderDocument, { snapshot: source, taskId: 1 })
    );
    expect(fromMain).toContain("Lighting");
    expect(fromMain).not.toContain("Lamp installation");
  });

  it("uses hierarchical numbers for every frozen task in a historical archive", () => {
    const source = snapshot();
    const original = structuredClone(source);
    const rendered = renderToStaticMarkup(
      React.createElement(WorkOrderDocument, { snapshot: source })
    );
    expect(rendered).toContain("Lighting");
    expect(rendered).toContain("Lamp installation");
    expect(rendered).toContain("Lamp testing");
    expect(source.displayTaskId).toBeUndefined();
    const markup = workOrderMarkup(source);
    expect(markup).toContain('<td><bdi dir="ltr">1</bdi> ـ Electrical');
    expect(markup).toContain('<td><bdi dir="ltr">1.1</bdi> ـ Lighting');
    expect(markup).toContain(
      '<td><bdi dir="ltr">1.1.1</bdi> ـ Lamp installation'
    );
    expect(markup).toContain('<td><bdi dir="ltr">1.1.1.1</bdi> ـ Lamp testing');
    expect(markup).toContain('<td><bdi dir="ltr">1.2</bdi> ـ Cabling');
    expect(rendered).toContain("&gt;1.1.1&lt;/bdi&gt; ـ Lamp installation");
    expect(scopedAttachments(source).map(row => row.file.id)).toEqual([
      101, 102, 103, 104, 105,
    ]);
    expect(source).toEqual(original);
  });

  it("keeps the newly added deep task and comparison rows in a historical supplement", () => {
    const source = snapshot();
    source.kind = "supplement";
    source.originalNumber = "WO-ORIGINAL";
    source.tasks[0].previousOrderNumber = "WO-ORIGINAL";
    source.tasks[1].previousOrderNumber = "WO-ORIGINAL";
    const main = source.tasks.shift()!;
    source.tasks.push(main);
    const original = structuredClone(source);
    const markup = workOrderMarkup(source);
    expect(markup).toContain('<td><bdi dir="ltr">1</bdi> ـ Electrical');
    expect(markup).toContain('<td><bdi dir="ltr">1.1</bdi> ـ Lighting');
    expect(markup).toContain(
      '<td><bdi dir="ltr">1.1.1</bdi> ـ Lamp installation'
    );
    expect(markup.indexOf("ـ Electrical")).toBeLessThan(
      markup.indexOf("ـ Lighting")
    );
    expect(markup.indexOf("ـ Lighting")).toBeLessThan(
      markup.indexOf("ـ Lamp installation")
    );
    expect(markup).toContain("WO-ORIGINAL");
    expect(source).toEqual(original);
  });

  it("numbers the main task first even when a child was issued before it", () => {
    const source = snapshot();
    const main = source.tasks.shift()!;
    source.tasks[0].previousOrderNumber = "WO-PRJ-7-000";
    source.tasks.push(main);
    const scoped = scopeWorkOrderDocument(source, 1)!;
    const markup = workOrderMarkup(scoped);
    expect(scoped.tasks.map(row => row.id)).toEqual([1, 2, 5]);
    expect(markup).toContain('<td><bdi dir="ltr">1</bdi> ـ Electrical');
    expect(markup).toContain('<td><bdi dir="ltr">1.1</bdi> ـ Lighting');
    expect(markup).toContain('<td><bdi dir="ltr">1.2</bdi> ـ Cabling');
    expect(markup.indexOf("ـ Electrical")).toBeLessThan(
      markup.indexOf("ـ Lighting")
    );
    expect(source.tasks[source.tasks.length - 1]).toBe(main);
  });

  it("reports a missing frozen task instead of displaying another task", () => {
    const rendered = renderToStaticMarkup(
      React.createElement(WorkOrderDocument, {
        snapshot: snapshot(),
        taskId: 999,
      })
    );
    expect(rendered).toContain('role="alert"');
    expect(rendered).not.toContain("<iframe");
    expect(rendered).not.toContain("Lighting");
  });
});
