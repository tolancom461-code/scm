import { projectManagementRouter } from "./modules/project-management/router";
import { workOrdersRouter } from "./modules/work-orders/router";
import { ganttRouter } from "./modules/gantt/router";
import { router } from "./_core/trpc";
import { authRouter } from "./modules/auth/router";
import { phaseOneRouter } from "./modules/phase-one/router";
import { policyRouter } from "./modules/policy/router";
import { usersRouter } from "./modules/users/router";
import { suppliersRouter } from "./modules/suppliers/router";
import { documentsRouter } from "./modules/documents/router";
import { materialRequisitionsRouter } from "./modules/material-requisitions/router";
import { cmmsReferencesRouter } from "./modules/cmms-integration/references-router";
export const appRouter = router({
  workOrders: workOrdersRouter,
  projectManagement: projectManagementRouter,
  gantt: ganttRouter,
  auth: authRouter,
  phaseOne: phaseOneRouter,
  policy: policyRouter,
  users: usersRouter,
  suppliers: suppliersRouter,
  documents: documentsRouter,
  materialRequisitions: materialRequisitionsRouter,
  cmmsReferences: cmmsReferencesRouter,
});
export type AppRouter = typeof appRouter;
