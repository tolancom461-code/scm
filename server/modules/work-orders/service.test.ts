import { beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkOrderDocument } from "../../../shared/work-orders";
import type { AccessContext } from "../../core/policy";
import { get, issue, preview } from "./service";

const database = vi.hoisted(() => vi.fn());
vi.mock("../../core/database", () => ({ database }));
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
  const projects = new Map([
    [7, { name: "Boats", number: "PRJ-26-12-0090", tasks }],
    [8, { name: "Dining", number: "PRJ-26-12-0091", tasks: [task(20, null)] }],
  ]);
  const documents = new Map<number, WorkOrderDocument>();
  const files: { id: number; taskId: number; name: string }[] = [];
  const visibleFileIds = new Set<number>();
  const claims = new Map<number, number>();
  const queries: { sql: string; params: unknown[] }[] = [];
  const db = drizzle(async (sql, params) => {
    queries.push({ sql, params });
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
      const projectId = Number(params[0]);
      const project = projects.get(projectId);
      return {
        rows:
          project && params.slice(1).includes(projectId)
            ? [[projectId, project.name, project.number]]
            : [],
      };
    }
    if (sql.includes("from `pm_tasks`"))
      return { rows: projects.get(Number(params[0]))?.tasks ?? [] };
    if (sql.includes("from `pm_work_order_tasks`")) {
      return {
        rows: [...claims]
          .filter(([, id]) => documents.get(id)?.projectId === params[0])
          .map(([taskId, id]) => {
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
      if (sql.startsWith("select `id`, `snapshot`")) {
        return {
          rows: [...documents]
            .filter(
              ([id, doc]) =>
                doc.projectId === params[0] && params.slice(1).includes(id)
            )
            .sort(([left], [right]) => right - left)
            .map(([id, doc]) => [id, doc]),
        };
      }
      if (sql.startsWith("select `number` from")) {
        const [projectId, kind, originalNumber] = params;
        return {
          rows: [...documents.values()]
            .filter(
              d =>
                d.projectId === projectId &&
                d.kind === kind &&
                (kind === "original" || d.originalNumber === originalNumber)
            )
            .map(d => [d.number]),
        };
      }
      if (sql.includes("order by")) {
        return {
          rows: [...documents.values()]
            .filter(
              d =>
                d.projectId === params[0] &&
                (params.includes(d.number) || params.includes(d.originalNumber))
            )
            .map(d => [d, d.number]),
        };
      }
      const doc = documents.get(params[0] as number);
      const permitted =
        params.length === 1 || params.slice(1).includes(doc?.projectId);
      return { rows: doc && permitted ? [[doc]] : [] };
    }
    if (sql.startsWith("insert into `pm_work_orders`")) {
      const id = documents.size + 1;
      const encoded = params.find(
        p => typeof p === "string" && p.startsWith("{")
      );
      const saved: WorkOrderDocument = JSON.parse(encoded as string);
      expect([...documents.values()].some(d => d.number === saved.number)).toBe(
        false
      );
      documents.set(id, saved);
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
  return { tasks, documents, claims, files, visibleFileIds, queries };
}

beforeEach(() => {
  database.mockReset();
});
describe("project work order issuance", () => {
  it("issues selected main branches under one number in project order and freezes their recursive scope", async () => {
    const f = await fixture();
    f.tasks.push(task(7, 6), task(8, 7), task(9, 2));
    f.files.push({ id: 200, taskId: 7, name: "second-main.pdf" });
    f.visibleFileIds.add(200);
    const selected = { ...target, taskIds: [6, 1] };
    const before = await preview(selected, fileViewer);
    expect(before.taskChoices).toEqual([
      { id: 1, name: "Task 1", originalNumber: null },
      { id: 6, name: "Task 6", originalNumber: null },
    ]);
    expect(before.document.displayTaskIds).toEqual([1, 6]);
    expect(before.document.tasks.map(t => t.id)).toEqual([
      1, 2, 9, 3, 4, 6, 7, 8,
    ]);
    const request = {
      ...selected,
      fingerprint: before.fingerprint,
      selectedAttachmentIds: [200],
    };
    const issued = await issue(request, fileViewer);
    const frozen = structuredClone(f.documents.get(issued.id)!);
    expect(frozen).toMatchObject({
      number: "WO-PRJ-26-12-0090-001",
      displayTaskId: 1,
      displayTaskIds: [1, 6],
    });
    expect(f.claims.size).toBe(8);
    expect(new Set(f.claims.values())).toEqual(new Set([issued.id]));
    expect(await issue(request, fileViewer)).toEqual(issued);
    const reordered = await preview(
      { ...selected, taskIds: [1, 6] },
      fileViewer
    );
    expect(reordered.existingId).toBe(issued.id);
    f.tasks.find(t => t[0] === 7)![2] = "Renamed after issue";
    expect(await get(issued.id, fileViewer)).toEqual(frozen);
    expect(
      (await preview({ ...target, taskId: 6 }, fileViewer)).existingId
    ).toBe(issued.id);
  });

  it("adds a fresh selected main branch to one existing family and keeps independent child claims", async () => {
    const f = await fixture();
    const child = { ...target, taskId: 2 };
    const childBefore = await preview(child, user);
    const childIssued = await issue(
      { ...child, fingerprint: childBefore.fingerprint },
      user
    );
    f.tasks.push(task(9, 2));
    const baseBefore = await preview(target, user);
    const base = await issue(
      { ...target, fingerprint: baseBefore.fingerprint },
      user
    );
    const baseSnapshot = structuredClone(f.documents.get(base.id)!);
    f.tasks.push(task(7, 6), task(10, 1));
    const selected = { ...target, taskIds: [1, 6] };
    const addition = await preview(selected, user);
    expect(addition.document).toMatchObject({
      kind: "supplement",
      originalNumber: baseSnapshot.number,
      displayTaskIds: [1, 6],
    });
    expect(
      addition.document.tasks.filter(t => !t.previousOrderNumber).map(t => t.id)
    ).toEqual([10, 6, 7]);
    expect(addition.document.tasks.some(t => t.id === 9)).toBe(false);
    expect(addition.document.tasks.find(t => t.id === 2)).toMatchObject({
      name: "Task 2",
      previousOrderNumber: f.documents.get(childIssued.id)!.number,
      materials: [],
      attachments: [],
    });
    const supplement = await issue(
      { ...selected, fingerprint: addition.fingerprint },
      user
    );
    expect(f.claims.get(2)).toBe(childIssued.id);
    expect(f.claims.has(9)).toBe(false);
    expect(f.claims.get(6)).toBe(supplement.id);
    expect(f.documents.get(base.id)).toEqual(baseSnapshot);
    expect((await preview(selected, user)).existingId).toBe(supplement.id);
    expect(
      (await preview(selected, user)).taskChoices.map(t => t.originalNumber)
    ).toEqual([baseSnapshot.number, baseSnapshot.number]);
    f.tasks.push(task(8, 7), task(11, 1));
    const next = await preview(selected, user);
    expect(next.document.originalNumber).toBe(baseSnapshot.number);
    expect(
      next.document.tasks.filter(t => !t.previousOrderNumber).map(t => t.id)
    ).toEqual([11, 8]);
    const second = await issue(
      { ...selected, fingerprint: next.fingerprint },
      user
    );
    expect(f.documents.get(second.id)?.number).toBe(
      baseSnapshot.number + "-02"
    );
  });

  it("rejects incompatible existing base families without returning an unrelated reprint", async () => {
    const f = await fixture();
    for (const taskId of [1, 6]) {
      const single = { ...target, taskId };
      const before = await preview(single, user);
      await issue({ ...single, fingerprint: before.fingerprint }, user);
    }
    const selected = { ...target, taskIds: [1, 6] };
    await expect(preview(selected, user)).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
    });
    f.tasks.push(task(7, 6));
    await expect(preview(selected, user)).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
    });
    expect(f.documents.size).toBe(2);
    expect(f.claims.has(7)).toBe(false);
  });

  it("requires a saved snapshot covering every selected root before reprinting a combined scope", async () => {
    const f = await fixture();
    const combined = { ...target, taskIds: [1, 6] };
    const first = await preview(combined, user);
    const issued = await issue(
      { ...combined, fingerprint: first.fingerprint },
      user
    );
    const snapshot = f.documents.get(issued.id)!;
    f.documents.set(issued.id, {
      ...snapshot,
      tasks: snapshot.tasks.filter(t => t.id !== 6),
    });
    f.documents.set(2, {
      ...snapshot,
      number: snapshot.number + "-01",
      kind: "supplement",
      originalNumber: snapshot.number,
      tasks: snapshot.tasks.filter(t => t.id === 6),
    });
    f.claims.set(6, 2);
    await expect(preview(combined, user)).rejects.toMatchObject({
      code: "CONFLICT",
    });
    expect((await preview(target, user)).existingId).toBe(issued.id);
    expect((await preview({ ...target, taskId: 6 }, user)).existingId).toBe(2);
  });

  it("validates explicit main selections and binds their scope to the fingerprint", async () => {
    const f = await fixture();
    for (const taskIds of [[], [1, 1], [1, 2], [1, 20], [999]]) {
      await expect(preview({ ...target, taskIds }, user)).rejects.toMatchObject(
        {
          domainCode: "INVALID_REFERENCE",
        }
      );
    }
    const first = await preview({ ...target, taskIds: [1, 6] }, user);
    expect(
      (await preview({ ...target, taskIds: [6, 1] }, user)).fingerprint
    ).toBe(first.fingerprint);
    await expect(
      issue({ ...target, taskIds: [6], fingerprint: first.fingerprint }, user)
    ).rejects.toMatchObject({ domainCode: "CONFLICT" });
    f.tasks.find(t => t[0] === 6)![2] = "Changed second main";
    await expect(
      issue(
        { ...target, taskIds: [1, 6], fingerprint: first.fingerprint },
        user
      )
    ).rejects.toMatchObject({ domainCode: "CONFLICT" });
    expect(f.documents.size).toBe(0);
    const onlySecond = await preview({ ...target, taskIds: [6] }, user);
    expect(onlySecond.document.tasks.map(t => t.id)).toEqual([6]);
    const second = await issue(
      { ...target, taskIds: [6], fingerprint: onlySecond.fingerprint },
      user
    );
    expect(f.documents.get(second.id)?.displayTaskId).toBe(6);
    expect(f.claims.has(1)).toBe(false);
  });

  it("rejects a stale grouped preview when another issuer saves changed evidence, while accepting exact retries and saved previews", async () => {
    const f = await fixture();
    const selected = { ...target, taskIds: [1, 6] };
    const before = await preview(selected, user);
    f.tasks.find(t => t[0] === 6)![2] = "Changed while confirmation was open";
    const changed = await preview(selected, user);
    const changedRequest = { ...selected, fingerprint: changed.fingerprint };
    const issued = await issue(changedRequest, user);
    expect(f.documents.get(issued.id)?.issuanceFingerprint).toBe(
      changed.fingerprint
    );
    await expect(
      issue({ ...selected, fingerprint: before.fingerprint }, user)
    ).rejects.toMatchObject({ domainCode: "CONFLICT" });
    expect(await issue(changedRequest, user)).toEqual(issued);
    const saved = await preview(selected, user);
    expect(
      await issue({ ...selected, fingerprint: saved.fingerprint }, user)
    ).toEqual(issued);
    expect(f.documents.size).toBe(1);
  });

  it("rejects a stale grouped preview when another issuer claims only one selected branch", async () => {
    const f = await fixture();
    const selected = { ...target, taskIds: [1, 6] };
    const before = await preview(selected, user);
    const independent = await preview(target, user);
    const issued = await issue(
      { ...target, fingerprint: independent.fingerprint },
      user
    );
    await expect(
      issue({ ...selected, fingerprint: before.fingerprint }, user)
    ).rejects.toMatchObject({ domainCode: "CONFLICT" });
    expect(f.claims.get(1)).toBe(issued.id);
    expect(f.claims.has(6)).toBe(false);
    expect(f.documents.size).toBe(1);
  });

  it("looks up covering saved scopes in bounded batches instead of one read per issuance", async () => {
    const f = await fixture();
    const selected = { ...target, taskIds: [1, 6] };
    const before = await preview(selected, user);
    const original = await issue(
      { ...selected, fingerprint: before.fingerprint },
      user
    );
    const snapshot = f.documents.get(original.id)!;
    for (let index = 0; index < 55; index++) {
      const taskId = 100 + index;
      const orderId = 2 + index;
      f.tasks.push(task(taskId, 1));
      const child = { ...snapshot.tasks[0], id: taskId, parentId: 1 };
      f.documents.set(orderId, {
        ...snapshot,
        number: snapshot.number + "-" + String(index + 1).padStart(2, "0"),
        kind: "supplement",
        originalNumber: snapshot.number,
        tasks: [child],
      });
      f.claims.set(taskId, orderId);
    }
    f.queries.length = 0;
    expect((await preview(selected, user)).existingId).toBe(original.id);
    const batches = f.queries.filter(query =>
      query.sql.startsWith("select `id`, `snapshot`")
    );
    expect(batches).toHaveLength(2);
    expect(batches.map(query => query.params.length - 1)).toEqual([50, 6]);
    expect(
      f.queries.some(query => query.sql.startsWith("select `snapshot`"))
    ).toBe(false);
  });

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
    const basicNumber = "WO-PRJ-26-12-0090-001";
    expect((await get(original.id, user)).number).toBe(basicNumber);
    expect((await get(original.id, user)).displayTaskId).toBe(1);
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
      originalNumber: basicNumber,
    });
    expect(next.document.tasks.map(t => [t.id, t.previousOrderNumber])).toEqual(
      [
        [1, basicNumber],
        [2, basicNumber],
        [3, basicNumber],
        [4, basicNumber],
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
    expect((await get(supplemental.id, user)).number).toBe(basicNumber + "-01");
    expect((await get(supplemental.id, user)).displayTaskId).toBe(5);
    expect((await preview(target, user)).existingId).toBe(supplemental.id);
    expect(f.claims.size).toBe(5);
    expect(f.documents.size).toBe(2);
  });

  it("numbers base orders per project and all supplements directly under their own base", async () => {
    const f = await fixture();
    const engineer = {
      ...user,
      scope: { ...user.scope, constructionProjectIds: [7, 8] },
    };
    async function issueTask(projectId: number, taskId: number) {
      const selected = { projectId, taskId };
      const { fingerprint } = await preview(selected, engineer);
      const request = { ...selected, fingerprint, selectedAttachmentIds: [] };
      const result = await issue(request, engineer);
      expect(await issue(request, engineer)).toEqual(result);
      return get(result.id, engineer);
    }

    const base1 = "WO-PRJ-26-12-0090-001";
    const base2 = "WO-PRJ-26-12-0090-002";
    expect(await issueTask(7, 1)).toMatchObject({
      number: base1,
      originalNumber: null,
    });
    f.tasks.push(task(9, 2));
    expect(await issueTask(7, 9)).toMatchObject({
      number: base1 + "-01",
      originalNumber: base1,
    });
    expect((await issueTask(8, 20)).number).toBe("WO-PRJ-26-12-0091-001");
    expect((await issueTask(7, 6)).number).toBe(base2);
    f.tasks.push(task(10, 6), task(11, 9));
    expect(await issueTask(7, 10)).toMatchObject({
      number: base2 + "-01",
      originalNumber: base2,
    });
    expect(await issueTask(7, 11)).toMatchObject({
      number: base1 + "-02",
      originalNumber: base1,
      rootTaskId: 1,
    });
    expect(f.documents.size).toBe(6);
  });

  it("keeps the independently issued child and parent in separate order families", async () => {
    const f = await fixture();
    const childTarget = { ...target, taskId: 2 };
    const childPreview = await preview(childTarget, user);
    const childBase = await issue(
      { ...childTarget, fingerprint: childPreview.fingerprint },
      user
    );
    const childNumber = (await get(childBase.id, user)).number!;

    // This grandchild already belongs to the child's family when the parent is issued.
    f.tasks.push(task(9, 2));
    const parentPreview = await preview(target, user);
    expect(parentPreview.document.kind).toBe("original");
    expect(parentPreview.document.tasks.map(t => t.id)).not.toContain(9);
    const parentBase = await issue(
      { ...target, fingerprint: parentPreview.fingerprint },
      user
    );
    const parentNumber = (await get(parentBase.id, user)).number!;
    expect(parentNumber).not.toBe(childNumber);
    expect((await preview(target, user)).existingId).toBe(parentBase.id);

    f.tasks.push(task(10, 1));
    const parentChange = await preview(target, user);
    expect(
      parentChange.document.tasks
        .filter(t => !t.previousOrderNumber)
        .map(t => t.id)
    ).toEqual([10]);
    const parentSupplement = await issue(
      { ...target, fingerprint: parentChange.fingerprint },
      user
    );
    expect(await get(parentSupplement.id, user)).toMatchObject({
      number: parentNumber + "-01",
      originalNumber: parentNumber,
    });
    const childChange = await preview(childTarget, user);
    expect(
      childChange.document.tasks
        .filter(t => !t.previousOrderNumber)
        .map(t => t.id)
    ).toEqual([9]);
    const childSupplement = await issue(
      { ...childTarget, fingerprint: childChange.fingerprint },
      user
    );
    expect(await get(childSupplement.id, user)).toMatchObject({
      number: childNumber + "-01",
      originalNumber: childNumber,
    });
    expect((await preview(target, user)).existingId).toBe(parentSupplement.id);
    expect((await preview(childTarget, user)).existingId).toBe(
      childSupplement.id
    );
  });

  it("branches from legacy numbers while preserving historical base and supplement records", async () => {
    const f = await fixture();
    const legacyNumber = "WO-26-12-0007";
    const legacySupplement = "WO-26-12-0013";
    const before = (await preview(target, user)).document;
    const original = {
      ...before,
      number: legacyNumber,
      issuedAt: "2026-12-01T09:00:00Z",
    };
    f.documents.set(1, original);
    for (const t of original.tasks) f.claims.set(t.id, 1);
    f.tasks.push(task(5, 1));
    const addition = (await preview({ ...target, taskId: 5 }, user)).document;
    const historical = {
      ...addition,
      number: legacySupplement,
      issuedAt: "2026-12-02T09:00:00Z",
    };
    f.documents.set(2, historical);
    f.claims.set(5, 2);

    f.tasks.push(task(9, 5));
    const selected = { ...target, taskId: 9 };
    const { fingerprint } = await preview(selected, user);
    const next = await issue({ ...selected, fingerprint }, user);
    expect(await get(next.id, user)).toMatchObject({
      number: legacyNumber + "-02",
      originalNumber: legacyNumber,
    });
    const independent = { ...target, taskId: 6 };
    const upcoming = await preview(independent, user);
    const nextBase = await issue(
      { ...independent, fingerprint: upcoming.fingerprint },
      user
    );
    expect((await get(nextBase.id, user)).number).toBe("WO-PRJ-26-12-0090-002");
    expect(await get(1, user)).toEqual(original);
    expect(await get(2, user)).toEqual(historical);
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
