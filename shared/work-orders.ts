export type WorkOrderKind = "original" | "supplement";

export interface WorkOrderAttachment {
  id: number;
  fileName: string;
  mimeType: string;
  url: string;
}

export interface WorkOrderMaterial {
  id: number;
  requestNumber: string;
  itemName: string;
  quantity: string;
  unit: string;
  needDate: string;
  unitCost: number | null;
  totalCost: number | null;
}

export interface WorkOrderTask {
  id: number;
  parentId: number | null;
  name: string;
  startDate: string | null;
  endDate: string | null;
  status: string;
  previousOrderNumber: string | null;
  requestNumbers: string[];
  requestStatuses: Record<string, string>;
  materials: WorkOrderMaterial[];
  attachments: WorkOrderAttachment[];
  totalCost: number | null;
}

export interface WorkOrderDocument {
  number: string | null;
  issuedAt: string | null;
  issuedBy: string;
  kind: WorkOrderKind;
  originalNumber: string | null;
  projectId: number;
  projectName: string;
  projectNumber: string;
  rootTaskId: number;
  displayTaskId?: number;
  displayTaskIds?: number[];
  issuanceFingerprint?: string;
  rootTaskName: string;
  startDate: string | null;
  endDate: string | null;
  tasks: WorkOrderTask[];
  totalCost: number | null;
}

// Project the frozen snapshot for display without changing its issuance scope.
export function scopeWorkOrderDocument(
  document: WorkOrderDocument,
  taskId: number | readonly number[] = document.displayTaskIds ??
    document.displayTaskId ??
    document.rootTaskId
): WorkOrderDocument | null {
  const taskIds = typeof taskId === "number" ? [taskId] : [...taskId];
  if (!taskIds.length || new Set(taskIds).size !== taskIds.length) return null;
  const selected = taskIds.map(id =>
    document.tasks.find(task => task.id === id)
  );
  if (
    selected.some(task => !task) ||
    (selected.length > 1 && selected.some(task => task?.parentId !== null))
  )
    return null;
  const roots = selected as WorkOrderTask[];
  const first = roots[0];
  const tasks = roots.flatMap(task =>
    task.parentId === null
      ? [task, ...document.tasks.filter(child => child.parentId === task.id)]
      : [task]
  );
  const currentTasks = tasks.filter(task => !task.previousOrderNumber);
  const totalCost =
    document.totalCost !== null &&
    currentTasks.every(task => task.totalCost !== null)
      ? currentTasks.reduce((total, task) => total + task.totalCost!, 0)
      : null;
  return {
    ...document,
    displayTaskId: first.id,
    displayTaskIds: taskIds,
    rootTaskId: first.id,
    rootTaskName: roots.map(task => task.name).join(" / "),
    startDate: roots.every(task => task.startDate !== null)
      ? roots.map(task => task.startDate!).sort()[0]
      : null,
    endDate: roots.every(task => task.endDate !== null)
      ? roots
          .map(task => task.endDate!)
          .sort()
          .at(-1)!
      : null,
    tasks,
    totalCost,
  };
}

export interface WorkOrderListRow {
  id: number;
  number: string;
  kind: WorkOrderKind;
  projectId: number;
  projectNumber: string;
  projectName: string;
  rootTaskName: string;
  issuedAt: string;
  originalNumber: string | null;
}
