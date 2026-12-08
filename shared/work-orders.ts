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
  rootTaskName: string;
  startDate: string | null;
  endDate: string | null;
  tasks: WorkOrderTask[];
  totalCost: number | null;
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
