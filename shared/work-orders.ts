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
  rootTaskName: string;
  startDate: string | null;
  endDate: string | null;
  tasks: WorkOrderTask[];
  totalCost: number | null;
}

// Project the frozen snapshot for display without changing its issuance scope.
export function scopeWorkOrderDocument(
  document: WorkOrderDocument,
  taskId = document.displayTaskId ?? document.rootTaskId
): WorkOrderDocument | null {
  const selected = document.tasks.find(task => task.id === taskId);
  if (!selected) return null;
  const tasks =
    selected.parentId === null
      ? document.tasks.filter(
          task => task.id === selected.id || task.parentId === selected.id
        )
      : [selected];
  const currentTasks = tasks.filter(task => !task.previousOrderNumber);
  const totalCost =
    document.totalCost !== null &&
    currentTasks.every(task => task.totalCost !== null)
      ? currentTasks.reduce((total, task) => total + task.totalCost!, 0)
      : null;
  return {
    ...document,
    displayTaskId: selected.id,
    rootTaskId: selected.id,
    rootTaskName: selected.name,
    startDate: selected.startDate,
    endDate: selected.endDate,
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
