import { beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkOrderDocument } from "../../../shared/work-orders";
import type { AccessContext } from "../../core/policy";
import { get, issue, preview } from "./service";

const database = vi.hoisted(() => vi.fn());
const allocate = vi.hoisted(() => vi.fn());
vi.mock("../../core/database", () => ({ database }));
vi.mock("../../core/numbering", () => ({ allocateDocumentNumber: allocate }));
vi.mock("../../core/audit", () => ({ recordChange: vi.fn() }));

const user: AccessContext = {
  user: {
    id: 1,
    name: "Engineer",
    username: "engineer",
    email: null,
    passwordHash: null,
    active: true,
    preferredLocale: "ar",
    createdAt: new Date(0),
    updatedAt: new Date(0),
    lastSignedIn: new Date(0),
    role: "user",
    permissionCodes: ["pm.view", "pm.tasks.manage"],
  },
  scope: {
    allProjects: false,
    constructionProjectIds: [7],
    projectIds: [],
    template: "custom",
    version: 0,
  },
};
const target = { projectId: 7, taskId: 1 };
const fileViewer: AccessContext = {
  ...user,
  user: {
    ...user.user,
    permissionCodes: [...user.user.permissionCodes, "documents.view"],
  },
};
const start = "2026-12-01";
const end = "2026-12-12";
const task = (id: number, parentId: number | null) => [
  id,
  parentId,
  "Task " + id,
  "Working",
  start,
  null,
  null,
];

async function fixture() {
  const { drizzle } = await import("drizzle-orm/mysql-proxy");
  const tasks = [
    task(1, null),
    task(2, 1),
    task(3, 1),
    task(4, 1),
    task(6, null),
  ];
  const documents = new Map<number, WorkOrderDocument>();
  const files: { id: number; taskId: number; name: string }[] = [];
  const visibleFileIds = new Set<number>();
  const claims = new Map<number, number>();
  let number = 0;
  allocate.mockImplementation(() => "WO-" + ++number);
  const db = drizzle(async (sql, params) => {
    if (sql.includes("from `documents`")) {
      if (sql.includes("order by")) {
        return {
          rows: files
            .filter(f => params.slice(1).includes(f.taskId))
            .map(f => [
              f.id,
              f.taskId,
              f.name,
              "application/pdf",
              "/uploads/" + f.id,
            ]),
        };
      }
      return {
        rows: files
          .filter(f => params.includes(f.id) && visibleFileIds.has(f.id))
          .map(f => [f.id]),
      };
    }
    if (sql.includes("from `pm_projects`")) {
      return {
        rows:
          params[0] === 7 && params.slice(1).includes(7)
            ? [[7, "Boats", "PRJ-7"]]
            : [],
      };
    }
    if (sql.includes("from `pm_tasks`")) return { rows: tasks };
    if (sql.includes("from `pm_work_order_tasks`")) {
      return {
        rows: [...claims].map(([taskId, id]) => {
          const doc = documents.get(id)!;
          return [taskId, id, doc.number, doc.originalNumber];
        }),
      };
    }
    if (sql.includes("from `pm_material_requisitions`")) {
      const requested = params.slice(1) as number[];
      const items = [
        {
          id: 11,
          itemName: "Paint",
          unit: { nameAr: "L" },
          quantity: 4,
          needDate: start,
        },
      ];
      return {
        rows: requested.includes(2)
          ? [[10, 2, "MR-10", "approved", JSON.stringify({ items })]]
          : [],
      };
    }
    if (sql.includes("from `pm_work_orders`")) {
      if (sql.includes("order by")) {
        return {
          rows: [...documents.values()]
            .filter(
              d =>
                params.includes(d.number) || params.includes(d.originalNumber)
            )
            .map(d => [d, d.number]),
        };
      }
      const doc = documents.get(params[0] as number);
      const permitted = params.length === 1 || params.slice(1).includes(7);
      return { rows: doc && permitted ? [[doc]] : [] };
    }
    if (sql.startsWith("insert into `pm_work_orders`")) {
      const id = documents.size + 1;
      const encoded = params.find(
        p => typeof p === "string" && p.startsWith("{")
      );
      documents.set(id, JSON.parse(encoded as string));
      return { rows: [{ insertId: id, affectedRows: 1 }] };
    }
    if (sql.startsWith("insert into `pm_work_order_tasks`")) {
      for (let i = 0; i < params.length; i += 2) {
        expect(claims.has(params[i])).toBe(false);
        claims.set(params[i], params[i + 1]);
      }
      return { rows: [{ affectedRows: params.length / 2 }] };
    }
    throw new Error("Unexpected work-order query: " + sql);
  });
  database.mockResolvedValue({
    transaction: (run: (tx: typeof db) => unknown) => run(db),
  });
  return { tasks, documents, claims, files, visibleFileIds };
}

beforeEach(() => {
  allocate.mockReset();
  database.mockReset();
});
describe("project work order issuance", () => {
  it("freezes just the selected branch, reprints it and issues only the new fourth child", async () => {
    const f = await fixture();
    f.tasks[1][5] = "2026-11-30";
    f.tasks[2][6] = end;
    const first = await preview(target, user);
    expect(first.document.kind).toBe("original");
    expect(first.document).toMatchObject({ startDate: null, endDate: null });
    expect(first.document.tasks[0]).toMatchObject({
      startDate: null,
      endDate: null,
    });
    expect(first.document.tasks[2]).toMatchObject({
      startDate: null,
      endDate: end,
    });
    expect(first.document.tasks.map(t => t.id)).toEqual([1, 2, 3, 4]);
    expect(first.document.tasks[1]).toMatchObject({
      startDate: "2026-11-30",
      endDate: null,
      materials: [
        { itemName: "Paint", unit: "L", unitCost: null, totalCost: null },
      ],
    });
    const original = await issue(
      { ...target, fingerprint: first.fingerprint },
      user
    );
    f.tasks[1][2] = "Changed after issue";
    expect((await get(original.id, user)).tasks[1].name).toBe("Task 2");
    expect((await preview(target, user)).existingId).toBe(original.id);
    expect(
      await issue({ ...target, fingerprint: first.fingerprint }, user)
    ).toEqual(original);
    f.tasks.push(task(5, 1));
    const added = { ...target, taskId: 5 };
    const next = await preview(added, user);
    expect(next.existingId).toBeNull();
    expect(next.document).toMatchObject({
      kind: "supplement",
      rootTaskId: 1,
      originalNumber: "WO-1",
    });
    expect(next.document.tasks.map(t => [t.id, t.previousOrderNumber])).toEqual(
      [
        [1, "WO-1"],
        [2, "WO-1"],
        [3, "WO-1"],
        [4, "WO-1"],
        [5, null],
      ]
    );
    expect(next.document.tasks[1]).toMatchObject({
      name: "Task 2",
      materials: [],
    });
    const supplemental = await issue(
      { ...added, fingerprint: next.fingerprint },
      user
    );
    expect((await preview(target, user)).existingId).toBe(supplemental.id);
    expect(f.claims.size).toBe(5);
    expect(f.documents.size).toBe(2);
  });
  it("freezes only selected visible files of newly issued tasks and reprints that selection", async () => {
    const f = await fixture();
    f.files.push(
      { id: 200, taskId: 2, name: "drawing.pdf" },
      { id: 201, taskId: 2, name: "warehouse-manual.pdf" },
      { id: 202, taskId: 3, name: "restricted.pdf" },
      { id: 203, taskId: 6, name: "other-branch.pdf" }
    );
    for (const id of [200, 201, 203]) f.visibleFileIds.add(id);
    const fileIds = (doc: WorkOrderDocument) =>
      doc.tasks.flatMap(t => t.attachments.map(f => f.id));
    const first = await preview(target, fileViewer);
    expect(fileIds(first.document)).toEqual([200, 201]);
    const data = { ...target, fingerprint: first.fingerprint };
    await expect(issue(data, fileViewer)).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
    });
    for (const id of [202, 203]) {
      await expect(
        issue({ ...data, selectedAttachmentIds: [id] }, fileViewer)
      ).rejects.toMatchObject({ domainCode: "INVALID_REFERENCE" });
    }
    await expect(
      issue({ ...data, selectedAttachmentIds: [200] }, user)
    ).rejects.toMatchObject({ domainCode: "INVALID_REFERENCE" });
    expect(f.documents.size).toBe(0);
    const selected = { ...data, selectedAttachmentIds: [200] };
    const original = await issue(selected, fileViewer);
    expect(fileIds(f.documents.get(original.id)!)).toEqual([200]);
    expect(f.documents.get(original.id)!.tasks[1].materials[0].itemName).toBe(
      "Paint"
    );
    f.files.push({ id: 204, taskId: 2, name: "attached-later.pdf" });
    f.visibleFileIds.add(204);
    expect(fileIds(await get(original.id, fileViewer))).toEqual([200]);
    expect(fileIds(await get(original.id, user))).toEqual([]);
    expect(await issue(selected, fileViewer)).toEqual(original);
    await expect(
      issue({ ...data, selectedAttachmentIds: [] }, fileViewer)
    ).rejects.toMatchObject({ domainCode: "CONFLICT" });
    await expect(
      issue({ ...data, selectedAttachmentIds: [] }, user)
    ).rejects.toMatchObject({ domainCode: "CONFLICT" });

    f.tasks.push(task(5, 1));
    f.files.push({ id: 205, taskId: 5, name: "new-task.pdf" });
    f.visibleFileIds.add(205);
    const supplement = await preview(target, fileViewer);
    expect(fileIds(supplement.document)).toEqual([205]);
    const nextData = { ...target, fingerprint: supplement.fingerprint };
    await expect(
      issue({ ...nextData, selectedAttachmentIds: [200] }, fileViewer)
    ).rejects.toMatchObject({ domainCode: "INVALID_REFERENCE" });
    const omitted = await issue(
      { ...nextData, selectedAttachmentIds: [] },
      fileViewer
    );
    expect(fileIds(await get(omitted.id, fileViewer))).toEqual([]);
    expect(fileIds(await get(original.id, fileViewer))).toEqual([200]);
  });

  it("rejects an edited branch after preview and checks project access on reprint", async () => {
    const f = await fixture();
    const before = await preview(target, user);
    f.tasks[1][2] = "Changed before issue";
    await expect(
      issue({ ...target, fingerprint: before.fingerprint }, user)
    ).rejects.toMatchObject({ domainCode: "CONFLICT" });
    expect(f.documents.size).toBe(0);
    const changed = await preview(target, user);
    const issued = await issue(
      { ...target, fingerprint: changed.fingerprint },
      user
    );
    const viewer = {
      ...user,
      scope: { ...user.scope, constructionProjectIds: [8] },
    };
    await expect(get(issued.id, viewer)).rejects.toMatchObject({
      domainCode: "NOT_FOUND",
    });
    await expect(preview(target, viewer)).rejects.toMatchObject({
      domainCode: "NOT_FOUND",
    });
  });
});
