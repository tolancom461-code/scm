import { z } from "zod";
import { dateInput } from "../../../shared/validation";
import { router } from "../../_core/trpc";
import { requiring } from "../../core/permissions";
import * as service from "./service";

const id = z.number().int().positive();
const target = z.object({
  projectId: id,
  taskId: id,
  taskIds: z.array(id).min(1).optional(),
});
export const workOrdersRouter = router({
  preview: requiring("pm.view")
    .input(target)
    .query(({ input, ctx }) => service.preview(input, ctx.access!)),
  issue: requiring("pm.tasks.manage")
    .input(
      target.extend({
        fingerprint: z.string().regex(/^[0-9a-f]{64}$/),
        selectedAttachmentIds: z.array(id).optional(),
      })
    )
    .mutation(({ input, ctx }) => service.issue(input, ctx.access!)),
  get: requiring("pm.view")
    .input(z.object({ id }))
    .query(({ input, ctx }) => service.get(input.id, ctx.access!)),
  list: requiring("pm.view")
    .input(
      z
        .object({
          q: z.string().trim().max(140).optional(),
          kind: z.enum(["original", "supplement"]).optional(),
          from: dateInput.optional(),
          to: dateInput.optional(),
          beforeId: id.optional(),
        })
        .default({})
    )
    .query(({ input, ctx }) => service.list(input, ctx.access!)),
});
