import { TRPCError } from "@trpc/server";
import {
  and,
  asc,
  desc,
  eq,
  gte,
  inArray,
  like,
  lt,
  lte,
  or,
} from "drizzle-orm";
import {
  constructionProjects,
  ganttTaskSettings,
  materialRequisitions,
  projectTasks,
  projectWorkOrders as orders,
  taskStatuses,
  workOrderTasks as claims,
} from "../../../drizzle/construction";
import { documents } from "../../../drizzle/schema";
import type {
  WorkOrderDocument,
  WorkOrderKind,
  WorkOrderTask,
} from "../../../shared/work-orders";
import { recordChange } from "../../core/audit";
import { database, type Transaction } from "../../core/database";
import { DomainError } from "../../core/errors";
import { payloadHash } from "../../core/idempotency";
import {
  canAccess,
  constructionScope,
  documentScope,
  type AccessContext,
} from "../../core/policy";
import { displayItems, itemsFor } from "../material-requisitions/service";

type Target = { projectId: number; taskId: number; taskIds?: number[] };
type TaskRow = Pick<
  WorkOrderTask,
  "id" | "parentId" | "name" | "status" | "startDate" | "endDate"
> & {
  sourceStart: string;
};

function branch(root: TaskRow, tasks: TaskRow[]) {
  const children = new Map<number, TaskRow[]>();
  for (const task of tasks) {
    if (task.parentId === null) continue;
    const group = children.get(task.parentId) ?? [];
    group.push(task);
    children.set(task.parentId, group);
  }
  const scope: TaskRow[] = [];
  const seen = new Set<number>();
  function visit(task: TaskRow) {
    if (seen.has(task.id)) throw new DomainError("INVALID_REFERENCE");
    seen.add(task.id);
    scope.push(task);
    (children.get(task.id) ?? []).forEach(visit);
  }
  visit(root);
  return scope;
}

async function captureTasks(
  tx: Transaction,
  projectId: number,
  rows: TaskRow[]
) {
  const tasks = new Map(
    rows.map(({ sourceStart: _, ...row }) => [
      row.id,
      {
        ...row,
        requestNumbers: [],
        requestStatuses: {},
        materials: [],
        attachments: [],
        previousOrderNumber: null,
        totalCost: null,
      } as WorkOrderTask,
    ])
  );
  const ids = Array.from(tasks.keys());
  if (!ids.length) return tasks;
  const requests = await tx
    .select({
      id: materialRequisitions.id,
      taskId: materialRequisitions.taskId,
      number: materialRequisitions.number,
      status: materialRequisitions.status,
      approvedSnapshot: materialRequisitions.approvedSnapshot,
    })
    .from(materialRequisitions)
    .where(
      and(
        eq(materialRequisitions.projectId, projectId),
        inArray(materialRequisitions.taskId, ids)
      )
    )
    .orderBy(asc(materialRequisitions.id));
  const savedItems = await itemsFor(
    tx,
    requests.filter(r => !r.approvedSnapshot).map(r => r.id)
  );
  const starts = new Map(rows.map(t => [t.id, t.sourceStart]));
  for (const request of requests) {
    const task = tasks.get(request.taskId!)!;
    task.requestNumbers.push(request.number);
    task.requestStatuses[request.number] = request.status;
    const lines = displayItems(
      savedItems.filter(m => m.requisitionId === request.id),
      request.status,
      starts.get(task.id)!,
      request.approvedSnapshot
    );
    for (const m of lines) {
      task.materials.push({
        id: m.id,
        requestNumber: request.number,
        itemName: m.itemName,
        quantity: String(m.quantity),
        unit: m.unit.nameAr,
        needDate: m.needDate,
        unitCost: null,
        totalCost: null,
      });
    }
  }
  const attachments = await tx
    .select({
      id: documents.id,
      taskId: documents.entityId,
      fileName: documents.fileName,
      mimeType: documents.mimeType,
      url: documents.url,
    })
    .from(documents)
    .where(
      and(eq(documents.entityType, "pm_task"), inArray(documents.entityId, ids))
    )
    .orderBy(asc(documents.id));
  for (const { taskId, ...attachment } of attachments) {
    if (taskId !== null) tasks.get(taskId)?.attachments.push(attachment);
  }
  return tasks;
}

async function visibleAttachmentIds(
  tx: Transaction,
  a: AccessContext,
  doc: WorkOrderDocument
) {
  const ids = doc.tasks.flatMap(t => t.attachments.map(f => f.id));
  const visible =
    ids.length && canAccess(a, "documents.view")
      ? await tx
          .select({ id: documents.id })
          .from(documents)
          .where(and(inArray(documents.id, ids), documentScope(a)))
      : [];
  return new Set(visible.map(f => f.id));
}

// Recheck document and draft-MR visibility on every read, including reprints.
async function visibleDocument(
  tx: Transaction,
  a: AccessContext,
  doc: WorkOrderDocument
) {
  const allowed = await visibleAttachmentIds(tx, a, doc);
  return {
    ...doc,
    tasks: doc.tasks.map(t => {
      const requestNumbers = t.requestNumbers.filter(
        n =>
          t.requestStatuses[n] === "approved" ||
          canAccess(a, "materialRequisitions.view")
      );
      return {
        ...t,
        requestNumbers,
        requestStatuses: Object.fromEntries(
          requestNumbers.map(n => [n, t.requestStatuses[n]])
        ),
        materials: t.materials.filter(m =>
          requestNumbers.includes(m.requestNumber)
        ),
        attachments: t.attachments.filter(f => allowed.has(f.id)),
      };
    }),
  };
}

async function prepare(
  tx: Transaction,
  target: Target,
  a: AccessContext,
  lock: boolean
) {
  // Lock before any consistent reads so a waiting issuer sees the committed claim.
  const projectQuery = tx
    .select({
      id: constructionProjects.id,
      name: constructionProjects.name,
      number: constructionProjects.number,
    })
    .from(constructionProjects)
    .where(
      and(
        eq(constructionProjects.id, target.projectId),
        constructionScope(a, constructionProjects.id)
      )
    );
  const [project] = await (lock ? projectQuery.for("update") : projectQuery);
  if (!project) throw new DomainError("NOT_FOUND");
  const raw = await tx
    .select({
      id: projectTasks.id,
      parentId: projectTasks.parentId,
      name: projectTasks.name,
      status: taskStatuses.name,
      start: projectTasks.startDate,
      plannedStart: ganttTaskSettings.plannedStartDate,
      plannedEnd: ganttTaskSettings.plannedEndDate,
    })
    .from(projectTasks)
    .innerJoin(taskStatuses, eq(taskStatuses.id, projectTasks.statusId))
    .leftJoin(ganttTaskSettings, eq(ganttTaskSettings.taskId, projectTasks.id))
    .where(eq(projectTasks.projectId, project.id))
    .orderBy(asc(projectTasks.id));
  const all: TaskRow[] = raw.map(t => ({
    id: t.id,
    parentId: t.parentId,
    name: t.name,
    status: t.status,
    sourceStart: t.start,
    startDate: t.plannedStart,
    endDate: t.plannedEnd,
  }));
  const byId = new Map(all.map(t => [t.id, t]));
  const selected = byId.get(target.taskId);
  if (!selected) throw new DomainError("NOT_FOUND");
  const requestedIds = target.taskIds;
  if (
    requestedIds &&
    (!requestedIds.length ||
      new Set(requestedIds).size !== requestedIds.length ||
      requestedIds.some(id => byId.get(id)?.parentId !== null))
  )
    throw new DomainError("INVALID_REFERENCE");
  // The project's existing task order is also the stable order of selected roots.
  const selectedRoots = requestedIds
    ? all.filter(task => requestedIds.includes(task.id))
    : [selected];
  const coverage = await tx
    .select({
      taskId: claims.taskId,
      orderId: orders.id,
      number: orders.number,
      original: orders.originalNumber,
    })
    .from(claims)
    .innerJoin(orders, eq(claims.orderId, orders.id))
    .where(eq(orders.projectId, project.id));
  const covered = new Map(coverage.map(c => [c.taskId, c]));
  function familyOf(task: TaskRow) {
    let current: TaskRow | undefined = task;
    const visited = new Set<number>();
    while (current) {
      const claim = covered.get(current.id);
      if (claim) return claim.original ?? claim.number;
      if (visited.has(current.id)) throw new DomainError("INVALID_REFERENCE");
      visited.add(current.id);
      current =
        current.parentId === null ? undefined : byId.get(current.parentId);
    }
    return null;
  }
  const taskChoices = all
    .filter(task => task.parentId === null)
    .map(task => ({
      id: task.id,
      name: task.name,
      originalNumber: familyOf(task),
    }));
  const families = new Set(
    selectedRoots.flatMap(task => {
      const family = familyOf(task);
      return family ? [family] : [];
    })
  );
  if (families.size > 1)
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message:
        "المهام المختارة مرتبطة بأوامر عمل أساسية مختلفة؛ اختر مهام من أمر أساسي واحد مع المهام غير المصدرة. / The selected tasks belong to different base work orders. Select tasks from one base order together with unissued tasks. / منتخب کام مختلف بنیادی ورک آرڈرز سے منسلک ہیں۔ ایک بنیادی آرڈر کے کاموں کے ساتھ غیر جاری شدہ کام منتخب کریں۔",
    });
  // A separately issued child branch owns its additions, even when opened from its parent.
  // Entirely fresh roots may join the selected family's supplement without moving old claims.
  const originalNumber = families.values().next().value ?? null;
  const within = selectedRoots.flatMap(root => branch(root, all));
  const withinIds = new Set(within.map(task => task.id));
  const fresh = within.filter(
    t =>
      !covered.has(t.id) &&
      (familyOf(t) === originalNumber ||
        (requestedIds !== undefined && familyOf(t) === null))
  );
  const previous = within.flatMap(t => {
    const claim = covered.get(t.id);
    if (
      !claim ||
      (!requestedIds &&
        originalNumber &&
        (claim.original ?? claim.number) !== originalNumber)
    )
      return [];
    return [claim];
  });
  if (!fresh.length) {
    const candidateIds = [
      ...new Set(
        previous
          .filter(
            claim =>
              !originalNumber ||
              (claim.original ?? claim.number) === originalNumber
          )
          .map(claim => claim.orderId)
      ),
    ].sort((left, right) => right - left);
    let existing: { id: number; snapshot: WorkOrderDocument } | undefined;
    if (!requestedIds && candidateIds.length) {
      const existingId = candidateIds[0];
      const [order] = await tx
        .select({ snapshot: orders.snapshot })
        .from(orders)
        .where(eq(orders.id, existingId));
      if (order) existing = { id: existingId, snapshot: order.snapshot };
    } else {
      for (
        let index = 0;
        index < candidateIds.length && !existing;
        index += 50
      ) {
        const candidates = await tx
          .select({ id: orders.id, snapshot: orders.snapshot })
          .from(orders)
          .where(
            and(
              eq(orders.projectId, project.id),
              inArray(orders.id, candidateIds.slice(index, index + 50))
            )
          )
          .orderBy(desc(orders.id));
        existing = candidates.find(order =>
          selectedRoots.every(root =>
            order.snapshot.tasks.some(task => task.id === root.id)
          )
        );
      }
    }
    if (existing) {
      return {
        document: existing.snapshot,
        existingId: existing.id,
        fingerprint: payloadHash(existing.snapshot),
        fresh,
        taskChoices,
      };
    }
    throw new TRPCError({
      code: "CONFLICT",
      message:
        "لا يوجد أمر عمل محفوظ يجمع جميع المهام المختارة؛ أعد فتح أمر العمل لكل مجموعة مهام. / No saved work order contains all selected tasks. Reopen the existing order for each task group. / تمام منتخب کاموں پر مشتمل محفوظ ورک آرڈر موجود نہیں۔ ہر کام کے گروپ کا موجودہ آرڈر دوبارہ کھولیں۔",
    });
  }
  const priorNumbers = new Set(previous.map(c => c.number));
  const prior =
    originalNumber || priorNumbers.size
      ? await tx
          .select({
            snapshot: orders.snapshot,
            number: orders.number,
          })
          .from(orders)
          .where(
            and(
              eq(orders.projectId, project.id),
              or(
                originalNumber
                  ? eq(orders.originalNumber, originalNumber)
                  : undefined,
                originalNumber ? eq(orders.number, originalNumber) : undefined,
                priorNumbers.size
                  ? inArray(orders.number, [...priorNumbers])
                  : undefined
              )
            )
          )
          .orderBy(asc(orders.id))
      : [];
  const original = prior.find(p => p.number === originalNumber)?.snapshot;
  const rootId = original?.rootTaskId ?? selectedRoots[0].id;
  const root = byId.get(rootId) ?? selectedRoots[0];
  const captured = await captureTasks(tx, project.id, fresh);
  const comparison = new Map<number, WorkOrderTask>();
  for (const issuance of prior) {
    for (const task of issuance.snapshot.tasks) {
      if (
        task.previousOrderNumber ||
        covered.get(task.id)?.number !== issuance.number
      )
        continue;
      if (
        (!originalNumber ||
          (requestedIds &&
            (covered.get(task.id)?.original ?? covered.get(task.id)?.number) !==
              originalNumber)) &&
        !withinIds.has(task.id)
      )
        continue;
      comparison.set(task.id, {
        ...task,
        previousOrderNumber: issuance.number,
        materials: [],
        attachments: [],
      });
    }
  }
  // Previously issued tasks keep their frozen names and dates in the comparison.
  const tasks = [...comparison.values(), ...captured.values()];
  const document: WorkOrderDocument = {
    number: null,
    issuedAt: null,
    issuedBy: a.user.name || a.user.username || String(a.user.id),
    kind: originalNumber ? "supplement" : "original",
    originalNumber,
    projectId: project.id,
    projectName: project.name,
    projectNumber: project.number,
    rootTaskId: rootId,
    ...(requestedIds
      ? selectedRoots.length > 1
        ? { displayTaskIds: selectedRoots.map(task => task.id) }
        : { displayTaskId: selectedRoots[0].id }
      : {}),
    rootTaskName: root.name,
    startDate: root.startDate,
    endDate: root.endDate,
    tasks,
    totalCost: null,
  };
  return {
    document,
    existingId: null,
    fingerprint: payloadHash(document),
    fresh,
    taskChoices,
  };
}

export async function preview(target: Target, a: AccessContext) {
  return (await database()).transaction(async tx => {
    const { document, existingId, fingerprint, taskChoices } = await prepare(
      tx,
      target,
      a,
      false
    );
    return {
      document: await visibleDocument(tx, a, document),
      existingId,
      fingerprint,
      taskChoices,
    };
  });
}

// Issuance already holds the project row lock. The next number is calculated
// only on issue, so previews and retries do not consume a sequence number.
async function nextWorkOrderNumber(tx: Transaction, doc: WorkOrderDocument) {
  const siblings = await tx
    .select({ number: orders.number })
    .from(orders)
    .where(
      and(
        eq(orders.projectId, doc.projectId),
        eq(orders.kind, doc.kind),
        doc.originalNumber
          ? eq(orders.originalNumber, doc.originalNumber)
          : undefined
      )
    );
  const prefix = (doc.originalNumber ?? `WO-${doc.projectNumber}`) + "-";
  // Older orders have annual numbers. They still count as past issuances
  // within this project or, for supplements, within the same basic order.
  let last = siblings.length;
  for (const { number } of siblings) {
    if (!number.startsWith(prefix)) continue;
    const suffix = number.slice(prefix.length);
    if (/^\d+$/.test(suffix)) last = Math.max(last, Number(suffix));
  }
  const next = last + 1;
  if (!Number.isSafeInteger(next)) throw new DomainError("INVALID_REFERENCE");
  const width = doc.kind === "supplement" ? 2 : 3;
  return prefix + String(next).padStart(width, "0");
}

export async function issue(
  input: Target & { fingerprint: string; selectedAttachmentIds?: number[] },
  a: AccessContext
) {
  if (!canAccess(a, "pm.view")) throw new TRPCError({ code: "FORBIDDEN" });
  return (await database()).transaction(async tx => {
    const { document, existingId, fingerprint, fresh } = await prepare(
      tx,
      input,
      a,
      true
    );
    if (existingId === null && fingerprint !== input.fingerprint)
      throw new DomainError("CONFLICT");
    const selected = new Set(input.selectedAttachmentIds);
    const allowed = await visibleAttachmentIds(tx, a, document);
    if (existingId !== null) {
      if (
        input.taskIds &&
        document.issuanceFingerprint !== input.fingerprint &&
        fingerprint !== input.fingerprint
      )
        throw new DomainError("CONFLICT");
      // A parallel issuer may have confirmed a different selection.
      if (input.selectedAttachmentIds) {
        const stored = document.tasks.flatMap(t =>
          t.attachments.map(f => f.id)
        );
        if (
          selected.size !== stored.length ||
          stored.some(id => !selected.has(id) || !allowed.has(id))
        )
          throw new DomainError("CONFLICT");
      }
      return { id: existingId };
    }
    if (!input.selectedAttachmentIds && allowed.size)
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message:
          "حدّث الصفحة لاختيار مرفقات الأمر. / Reload to select the order attachments. / منسلکات منتخب کرنے کے لیے صفحہ تازہ کریں۔",
      });
    if ([...selected].some(id => !allowed.has(id)))
      throw new DomainError("INVALID_REFERENCE");
    const now = new Date();
    const number = await nextWorkOrderNumber(tx, document);
    const issued = {
      ...document,
      displayTaskId:
        document.displayTaskIds?.[0] ?? document.displayTaskId ?? input.taskId,
      ...(input.taskIds ? { issuanceFingerprint: fingerprint } : {}),
      number,
      issuedAt: now.toISOString(),
      tasks: document.tasks.map(task => ({
        ...task,
        attachments: task.attachments.filter(file => selected.has(file.id)),
      })),
    };
    const [inserted] = await tx.insert(orders).values({
      number,
      projectId: document.projectId,
      projectName: document.projectName,
      projectNumber: document.projectNumber,
      rootTaskId: document.rootTaskId,
      rootTaskName: document.rootTaskName,
      kind: document.kind,
      issuedBy: a.user.id,
      issuedAt: now,
      originalNumber: document.originalNumber,
      snapshot: issued,
    });
    const id = Number(inserted.insertId);
    await tx
      .insert(claims)
      .values(fresh.map(t => ({ taskId: t.id, orderId: id })));
    await recordChange(tx, {
      actorId: a.user.id,
      action: "pm.work_order.issue",
      entityType: "pm_work_order",
      entityId: id,
      after: {
        number,
        projectId: document.projectId,
        taskIds: fresh.map(t => t.id),
      },
    });
    return { id };
  });
}

export async function get(id: number, a: AccessContext) {
  return (await database()).transaction(async tx => {
    const [row] = await tx
      .select({ snapshot: orders.snapshot })
      .from(orders)
      .where(and(eq(orders.id, id), constructionScope(a, orders.projectId)));
    if (!row) throw new DomainError("NOT_FOUND");
    return visibleDocument(tx, a, row.snapshot);
  });
}

export async function list(
  input: {
    q?: string;
    kind?: WorkOrderKind;
    from?: string;
    to?: string;
    beforeId?: number;
  },
  a: AccessContext
) {
  const query = input.q ? "%" + input.q + "%" : null;
  const rows = await (
    await database()
  )
    .select({
      id: orders.id,
      number: orders.number,
      kind: orders.kind,
      projectId: orders.projectId,
      projectName: orders.projectName,
      projectNumber: orders.projectNumber,
      rootTaskName: orders.rootTaskName,
      issuedAt: orders.issuedAt,
      originalNumber: orders.originalNumber,
    })
    .from(orders)
    .where(
      and(
        constructionScope(a, orders.projectId),
        input.beforeId ? lt(orders.id, input.beforeId) : undefined,
        input.kind ? eq(orders.kind, input.kind) : undefined,
        input.from
          ? gte(orders.issuedAt, new Date(input.from + "T00:00:00+03:00"))
          : undefined,
        input.to
          ? lte(orders.issuedAt, new Date(input.to + "T23:59:59+03:00"))
          : undefined,
        query
          ? or(
              like(orders.number, query),
              like(orders.projectName, query),
              like(orders.projectNumber, query),
              like(orders.rootTaskName, query)
            )
          : undefined
      )
    )
    .orderBy(desc(orders.id))
    .limit(50);
  return rows.map(r => ({ ...r, issuedAt: r.issuedAt.toISOString() }));
}
