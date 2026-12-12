import {
  int,
  mysqlTable,
  varchar,
  text,
  mediumtext,
  timestamp,
  index,
  uniqueIndex,
  boolean,
  decimal,
  double,
  json,
  foreignKey,
  type AnyMySqlColumn,
} from "drizzle-orm/mysql-core";
import type { GanttPaletteId } from "../shared/gantt-colors";
import type { HolidayRange } from "../shared/work-calendar";
import type { WorkOrderDocument, WorkOrderKind } from "../shared/work-orders";
import type { TaskWorkCrew } from "../shared/work-crews";
import type { DraftPricingState } from "../shared/draft-pricing";
import { users } from "./schema";
export const constructionProjects = mysqlTable(
  "pm_projects",
  {
    id: int("id").autoincrement().primaryKey(),
    number: varchar("number", { length: 50 }).notNull().unique(),
    name: varchar("name", { length: 255 }).notNull(),
    site: varchar("site", { length: 500 }).notNull().default(""),
    cmmsSiteId: int("cmms_site_id"),
    cmmsSiteName: varchar("cmms_site_name", { length: 255 }),
    cmmsSectionId: int("cmms_section_id"),
    cmmsSectionName: varchar("cmms_section_name", { length: 255 }),
    cmmsAssetId: int("cmms_asset_id"),
    cmmsAssetName: varchar("cmms_asset_name", { length: 255 }),
    directLatitude: double("direct_latitude"),
    directLongitude: double("direct_longitude"),
    description: text("description").notNull(),
    requirements: text("requirements").notNull(),
    plannedStartDate: varchar("planned_start_date", { length: 10 }),
    plannedEndDate: varchar("planned_end_date", { length: 10 }),
    actualStartDate: varchar("actual_start_date", { length: 10 }),
    forecastEndDate: varchar("forecast_end_date", { length: 10 }),
    actualEndDate: varchar("actual_end_date", { length: 10 }),
    startLocked: boolean("start_locked").notNull().default(false),
    endLocked: boolean("end_locked").notNull().default(false),
    extensionDays: int("extension_days").notNull().default(0),
    extensionReason: text("extension_reason"),
    ganttPalette: varchar("gantt_palette", {
      length: 24,
    }).$type<GanttPaletteId>(),
    ganttColor: varchar("gantt_color", { length: 7 }),
    status: varchar("status", { length: 20 }).notNull().default("draft"),
    version: int("version").notNull().default(0),
    createdBy: int("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
    startedAt: timestamp("started_at"),
  },
  t => [index("pm_projects_status_idx").on(t.status)]
);
export const projectWorkOrders = mysqlTable("pm_work_orders", {
  id: int("id").autoincrement().primaryKey(),
  number: varchar("number", { length: 50 }).notNull().unique(),
  projectId: int("project_id").notNull().references(() => constructionProjects.id),
  projectNumber: varchar("project_number", { length: 50 }).notNull(),
  projectName: varchar("project_name", { length: 255 }).notNull(),
  rootTaskId: int("root_task_id").notNull(),
  rootTaskName: varchar("root_task_name", { length: 255 }).notNull(),
  kind: varchar("kind", { length: 16 }).$type<WorkOrderKind>().notNull(),
  originalNumber: varchar("original_number", { length: 50 }),
  issuedBy: int("issued_by").notNull().references(() => users.id),
  issuedAt: timestamp("issued_at").notNull().defaultNow(),
  snapshot: json("snapshot").$type<WorkOrderDocument>().notNull(),
}, t => [index("pm_wo_project_idx").on(t.projectId, t.id)]);

// Keep claims after scheduling changes, including removal of a task.
export const workOrderTasks = mysqlTable("pm_work_order_tasks", {
  taskId: int("task_id").primaryKey(),
  orderId: int("order_id").notNull().references(() => projectWorkOrders.id),
}, t => [index("pm_wo_tasks_order_idx").on(t.orderId)]);

export const projectEvents = mysqlTable(
  "pm_project_events",
  {
    id: int("id").autoincrement().primaryKey(),
    projectId: int("project_id")
      .notNull()
      .references(() => constructionProjects.id),
    action: varchar("action", { length: 30 }).notNull(),
    comment: text("comment").notNull(),
    actorId: int("actor_id")
      .notNull()
      .references(() => users.id),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  t => [index("pm_event_project_idx").on(t.projectId)]
);
export const employees = mysqlTable("pm_employees", {
  id: int("id").autoincrement().primaryKey(),
  name: varchar("name", { length: 200 }).notNull(),
  jobTitle: varchar("job_title", { length: 200 }).notNull().default(""),
  active: boolean("active").notNull().default(true),
  version: int("version").notNull().default(0),
});
export const taskStatuses = mysqlTable("pm_task_statuses", {
  id: int("id").autoincrement().primaryKey(),
  code: varchar("code", { length: 60 }).notNull().unique(),
  name: varchar("name", { length: 100 }).notNull().unique(),
  version: int("version").notNull().default(0),
});
export const projectTasks = mysqlTable(
  "pm_tasks",
  {
    id: int("id").autoincrement().primaryKey(),
    projectId: int("project_id")
      .notNull()
      .references(() => constructionProjects.id),
    parentId: int("parent_id").references(
      (): AnyMySqlColumn => projectTasks.id
    ),
    name: varchar("name", { length: 255 }).notNull(),
    statusId: int("status_id")
      .notNull()
      .references(() => taskStatuses.id),
    startDate: varchar("start_date", { length: 10 }).notNull(),
    endDate: varchar("end_date", { length: 10 }).notNull(),
    priority: varchar("priority", { length: 20 }).notNull().default("medium"),
    workCrews: json("work_crews").$type<TaskWorkCrew[]>(),
    ganttColor: varchar("gantt_color", { length: 7 }),
    level: int("level").notNull(),
    version: int("version").notNull().default(0),
    createdBy: int("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  t => [index("pm_tasks_project_idx").on(t.projectId)]
);
export const taskAssignees = mysqlTable(
  "pm_task_assignees",
  {
    id: int("id").autoincrement().primaryKey(),
    taskId: int("task_id")
      .notNull()
      .references(() => projectTasks.id),
    employeeId: int("employee_id")
      .notNull()
      .references(() => employees.id),
  },
  t => [uniqueIndex("pm_task_employee_unique").on(t.taskId, t.employeeId)]
);

export const materialUnits = mysqlTable("pm_material_units", {
  id: int("id").autoincrement().primaryKey(),
  code: varchar("code", { length: 100 }).notNull().unique(),
  nameAr: varchar("name_ar", { length: 100 }).notNull(),
  nameEn: varchar("name_en", { length: 100 }).notNull(),
  nameUr: varchar("name_ur", { length: 100 }).notNull(),
  active: boolean("active").notNull().default(true),
  version: int("version").notNull().default(0),
});

/** Immutable imports from the purchasing catalog; later imports create new snapshots. */
export const materialCatalogEntries = mysqlTable(
  "pm_material_catalog_entries",
  {
    id: int("id").autoincrement().primaryKey(),
    sourceKey: varchar("source_key", { length: 64 }).notNull(),
    externalId: varchar("external_id", { length: 160 }).notNull(),
    catalogCode: varchar("catalog_code", { length: 255 }).notNull(),
    itemName: varchar("item_name", { length: 255 }).notNull(),
    unitId: int("unit_id").notNull(),
    unitSnapshot: text("unit_snapshot").notNull(),
    specifications: text("specifications").notNull(),
    imageStorageKey: varchar("image_storage_key", { length: 500 }),
    imageMimeType: varchar("image_mime_type", { length: 40 }),
    imageChecksum: varchar("image_checksum", { length: 64 }),
    createdBy: int("created_by").notNull(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  t => [
    index("pm_catalog_external_idx").on(t.sourceKey, t.externalId),
    foreignKey({
      columns: [t.unitId],
      foreignColumns: [materialUnits.id],
      name: "pm_catalog_unit_fk",
    }),
    foreignKey({
      columns: [t.createdBy],
      foreignColumns: [users.id],
      name: "pm_catalog_creator_fk",
    }),
  ]
);

export const materialRequisitions = mysqlTable(
  "pm_material_requisitions",
  {
    id: int("id").autoincrement().primaryKey(),
    number: varchar("number", { length: 50 }).notNull().unique(),
    projectId: int("project_id")
      .notNull()
      .references(() => constructionProjects.id),
    taskId: int("task_id").references(() => projectTasks.id),
    status: varchar("status", { length: 30 }).notNull().default("draft"),
    externalStatus: varchar("external_status", { length: 40 }),
    externalPurchaseRequestNumber: varchar("external_pr_number", {
      length: 100,
    }),
    externalReferenceUrl: varchar("external_reference_url", { length: 700 }),
    externalMessage: text("external_message"),
    approvedSnapshot: mediumtext("approved_snapshot"),
    createdBy: int("created_by")
      .notNull()
      .references(() => users.id),
    approvedBy: int("approved_by").references(() => users.id),
    approvedAt: timestamp("approved_at"),
    externalUpdatedAt: timestamp("external_updated_at"),
    cmmsDispatchNextAt: timestamp("cmms_dispatch_next_at"),
    cmmsDispatchLeaseId: varchar("cmms_dispatch_lease_id", { length: 36 }),
    cmmsDispatchSourceId: varchar("cmms_dispatch_source_id", { length: 64 }),
    cmmsDispatchAttempts: int("cmms_dispatch_attempts").notNull().default(0),
    version: int("version").notNull().default(0),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  t => [
    index("pm_material_req_project_idx").on(t.projectId),
    index("pm_material_req_task_idx").on(t.taskId),
    index("pm_material_req_status_idx").on(t.status),
    index("pm_material_req_cmms_due_idx").on(t.cmmsDispatchNextAt),
  ]
);

// Durable pricing outbox. No FK: a cancelled tombstone must survive draft deletion.
export const requisitionPricing = mysqlTable("pm_requisition_pricing", {
  requisitionId: int("requisition_id").primaryKey(),
  number: varchar("number", { length: 50 }).notNull(),
  revision: int("revision").notNull(),
  state: json("state").$type<DraftPricingState & { syncRequestedBy?: number }>().notNull(),
  cancelled: boolean("cancelled").notNull().default(false),
  sourceId: varchar("source_id", { length: 64 }),
  nextAt: timestamp("next_at"),
  leaseId: varchar("lease_id", { length: 36 }),
  error: varchar("error", { length: 500 }),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, t => [index("pm_req_pricing_due_idx").on(t.nextAt)]);

export const materialRequisitionItems = mysqlTable(
  "pm_material_requisition_items",
  {
    id: int("id").autoincrement().primaryKey(),
    requisitionId: int("requisition_id").notNull(),
    sequence: int("sequence").notNull(),
    itemName: varchar("item_name", { length: 255 }).notNull(),
    catalogEntryId: int("catalog_entry_id"),
    catalogCode: varchar("catalog_code", { length: 255 }).notNull().default(""),
    cmmsCategoryId: int("cmms_category_id"),
    cmmsCategoryName: varchar("cmms_category_name", { length: 255 }),
    cmmsReviewRole: varchar("cmms_review_role", { length: 80 }),
    cmmsReviewRoleName: varchar("cmms_review_role_name", { length: 255 }),
    quantity: decimal("quantity", { precision: 18, scale: 9 }).notNull(),
    unitId: int("unit_id").notNull(),
    specifications: text("specifications").notNull(),
    notes: text("notes").notNull(),
    needDate: varchar("need_date", { length: 10 }).notNull(),
    /** Calendar-day offset from the linked task/project start while draft. */
    leadDays: int("lead_days").notNull(),
  },
  t => [
    uniqueIndex("pm_material_req_item_sequence").on(
      t.requisitionId,
      t.sequence
    ),
    index("pm_material_req_item_date_idx").on(t.needDate),
    foreignKey({
      columns: [t.requisitionId],
      foreignColumns: [materialRequisitions.id],
      name: "pm_mr_item_request_fk",
    }).onDelete("cascade"),
    foreignKey({
      columns: [t.unitId],
      foreignColumns: [materialUnits.id],
      name: "pm_mr_item_unit_fk",
    }),
    foreignKey({
      columns: [t.catalogEntryId],
      foreignColumns: [materialCatalogEntries.id],
      name: "pm_mr_item_catalog_fk",
    }),
  ]
);

export const pmWorkCalendar = mysqlTable("pm_work_calendar", {
  id: int("id").primaryKey(),
  weeklyDaysOff: json("weekly_days_off").$type<number[]>().notNull(),
  holidays: json("holidays").$type<HolidayRange[]>().notNull(),
  version: int("version").notNull().default(0),
  updatedAt: timestamp("updated_at").notNull().defaultNow().onUpdateNow(),
});

export const ganttProjectSettings = mysqlTable("pm_gantt_project_settings", {
  projectId: int("project_id")
    .primaryKey()
    .references(() => constructionProjects.id),
  workingDays: varchar("working_days", { length: 40 })
    .notNull()
    .default("[0,1,2,3,4]"),
  hoursPerDay: int("hours_per_day").notNull().default(8),
  holidays: text("holidays").notNull(),
  mode: varchar("mode", { length: 20 }).notNull().default("smart"),
  statusDate: varchar("status_date", { length: 10 }),
  deadline: varchar("deadline", { length: 10 }),
  version: int("version").notNull().default(0),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

/** Exact Gantt Studio document. Kept independent until the final PM/Gantt merge. */
export const ganttStudioStates = mysqlTable("pm_gantt_studio_states", {
  projectId: int("project_id")
    .primaryKey()
    .references(() => constructionProjects.id),
  stateJson: mediumtext("state_json").notNull(),
  version: int("version").notNull().default(0),
  updatedBy: int("updated_by")
    .notNull()
    .references(() => users.id),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const ganttTaskSettings = mysqlTable("pm_gantt_task_settings", {
  taskId: int("task_id")
    .primaryKey()
    .references(() => projectTasks.id),
  notBefore: varchar("not_before", { length: 10 }),
  isMilestone: boolean("is_milestone").notNull().default(false),
  plannedStartDate: varchar("planned_start_date", { length: 10 }),
  plannedEndDate: varchar("planned_end_date", { length: 10 }),
  actualStartDate: varchar("actual_start_date", { length: 10 }),
  actualEndDate: varchar("actual_end_date", { length: 10 }),
  startLocked: boolean("start_locked").notNull().default(false),
  endLocked: boolean("end_locked").notNull().default(false),
  version: int("version").notNull().default(0),
});

export const ganttSharedTaskGroups = mysqlTable("pm_gantt_shared_task_groups", {
  id: int("id").autoincrement().primaryKey(),
  name: varchar("name", { length: 255 }).notNull(),
  syncDates: boolean("sync_dates").notNull().default(true),
  syncStatus: boolean("sync_status").notNull().default(true),
  syncAssignees: boolean("sync_assignees").notNull().default(false),
  version: int("version").notNull().default(0),
  createdBy: int("created_by")
    .notNull()
    .references(() => users.id),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const ganttSharedTaskMembers = mysqlTable(
  "pm_gantt_shared_task_members",
  {
    id: int("id").autoincrement().primaryKey(),
    groupId: int("group_id").notNull(),
    taskId: int("task_id").notNull(),
  },
  t => [
    uniqueIndex("pm_gantt_shared_member_task_unique").on(t.taskId),
    uniqueIndex("pm_gantt_shared_member_unique").on(t.groupId, t.taskId),
    index("pm_gantt_shared_member_group_idx").on(t.groupId),
    foreignKey({
      columns: [t.groupId],
      foreignColumns: [ganttSharedTaskGroups.id],
      name: "pm_gantt_member_group_fk",
    }),
    foreignKey({
      columns: [t.taskId],
      foreignColumns: [projectTasks.id],
      name: "pm_gantt_member_task_fk",
    }),
  ]
);

export const ganttTaskLinks = mysqlTable(
  "pm_gantt_task_links",
  {
    id: int("id").autoincrement().primaryKey(),
    projectId: int("project_id")
      .notNull()
      .references(() => constructionProjects.id),
    fromTaskId: int("from_task_id")
      .notNull()
      .references(() => projectTasks.id),
    toTaskId: int("to_task_id")
      .notNull()
      .references(() => projectTasks.id),
    type: varchar("type", { length: 2 }).notNull().default("FS"),
    lagDays: int("lag_days").notNull().default(0),
    syncEndpoints: boolean("sync_endpoints").notNull().default(false),
    version: int("version").notNull().default(0),
    createdBy: int("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  t => [
    index("pm_gantt_links_project_idx").on(t.projectId),
    uniqueIndex("pm_gantt_link_unique").on(
      t.projectId,
      t.fromTaskId,
      t.toTaskId,
      t.type
    ),
  ]
);

export const ganttBaselines = mysqlTable(
  "pm_gantt_baselines",
  {
    id: int("id").autoincrement().primaryKey(),
    projectId: int("project_id")
      .notNull()
      .references(() => constructionProjects.id),
    name: varchar("name", { length: 160 }).notNull(),
    createdBy: int("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  t => [index("pm_gantt_baseline_project_idx").on(t.projectId)]
);

export const ganttBaselineTasks = mysqlTable(
  "pm_gantt_baseline_tasks",
  {
    id: int("id").autoincrement().primaryKey(),
    baselineId: int("baseline_id")
      .notNull()
      .references(() => ganttBaselines.id),
    // A captured identity remains meaningful after the live task is deleted.
    taskId: int("task_id").notNull(),
    taskName: varchar("task_name", { length: 255 }).notNull(),
    startDate: varchar("start_date", { length: 10 }).notNull(),
    endDate: varchar("end_date", { length: 10 }).notNull(),
    durationDays: int("duration_days").notNull(),
  },
  t => [
    index("pm_gantt_baseline_task_idx").on(t.baselineId),
    uniqueIndex("pm_gantt_baseline_task_unique").on(t.baselineId, t.taskId),
  ]
);
