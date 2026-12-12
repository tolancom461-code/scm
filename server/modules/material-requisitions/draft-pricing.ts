import { createHash } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import { requisitionPricing } from "../../../drizzle/construction";
import type { Database, Transaction } from "../../core/database";
import {
  draftPrice,
  pricingComplete,
  type DraftPricingState,
  type PricingLine,
} from "../../../shared/draft-pricing";
import { fetchCatalogItems } from "./catalog-provider";
import { estimateRequisitionItem } from "../../../shared/requisition-estimate";

export function priceLineKey(line: Omit<PricingLine, "key">) {
  return createHash("sha256")
    .update(
      JSON.stringify([
        line.sequence,
        line.catalogItemId,
        line.catalogCode,
        line.itemName,
        Number(line.quantity).toString(),
        line.unit.code,
        line.unit.nameAr,
        line.unit.nameEn,
        line.unit.nameUr,
        line.specifications,
        line.notes,
      ])
    )
    .digest("hex");
}
export function assertDraftPriced(
  state: DraftPricingState | null | undefined,
  items: Omit<PricingLine, "key">[]
) {
  if (
    !pricingComplete(state) ||
    state!.items.length !== items.length ||
    items.some(
      item => !state!.items.some(line => line.key === priceLineKey(item))
    )
  )
    throw new TRPCError({
      code: "BAD_REQUEST",
      message:
        "أكمل تسعير جميع الأصناف قبل الاعتماد. احفظ المسودة لبدء التسعير أو افتحها لمتابعته. / Complete pricing for every item before approval. Save the draft to start pricing.",
    });
}
export async function prepareDraftPricing(
  lines: Omit<PricingLine, "key">[],
  projectName: string,
  taskName: string | null,
  previous?: DraftPricingState | null
): Promise<DraftPricingState> {
  const keyed = lines.map(line => ({ ...line, key: priceLineKey(line) }));
  const old = new Map(previous?.items.map(item => [item.key, item]));
  const ids = [
    ...new Set(
      keyed
        .filter(item => !old.has(item.key))
        .flatMap(item => (item.catalogItemId ? [item.catalogItemId] : []))
    ),
  ];
  const remote = ids.length ? await fetchCatalogItems(ids, "ar", true) : [];
  if (remote.some(item => item.lastSupply === undefined))
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message:
        "يلزم نشر تحديث أسعار الكتالوج في CMMS أولًا / Deploy the CMMS catalog price update first.",
    });
  const byId = new Map(remote.map(item => [item.id, item]));
  return {
    projectName,
    taskName,
    items: keyed.map(line => {
      const saved = old.get(line.key);
      if (saved) return { ...saved, ...line };
      const estimate = estimateRequisitionItem(
        line.quantity,
        line.unit,
        byId.get(line.catalogItemId ?? "")?.lastSupply
      );
      const cost = draftPrice.safeParse(
        estimate.unitCost === null
          ? null
          : Math.round(estimate.unitCost * 10000) / 10000
      );
      return {
        ...line,
        unitCost: cost.success ? cost.data : null,
        priceSource: cost.success ? "last_supply" : null,
      };
    }),
  };
}
export async function readPricing(
  db: Database | Transaction,
  id: number,
  lock = false
) {
  const query = db
    .select()
    .from(requisitionPricing)
    .where(eq(requisitionPricing.requisitionId, id));
  const [row] = await (lock ? query.for("update") : query);
  return row;
}
export async function readPricingPage(db: Database, ids: number[]) {
  const rows = ids.length
    ? await db
        .select()
        .from(requisitionPricing)
        .where(inArray(requisitionPricing.requisitionId, ids))
    : [];
  return new Map(rows.map(row => [row.requisitionId, row]));
}
export function pricingView(
  row: typeof requisitionPricing.$inferSelect | undefined
) {
  return row
    ? {
        state: {
          projectName: row.state.projectName,
          taskName: row.state.taskName,
          items: row.state.items.map(
            ({ pricedBy: _by, sentAt: _sent, ...line }) => line
          ),
        },
        serverNow: Date.now(),
        pending: row.state.items.filter(item => item.unitCost === null).length,
        complete: pricingComplete(row.state),
      }
    : null;
}
export async function closeDraftPricing(
  tx: Transaction,
  id: number,
  actorId: number
) {
  const row = await readPricing(tx, id, true);
  if (row)
    await tx
      .update(requisitionPricing)
      .set({
        cancelled: true,
        state: { ...row.state, syncRequestedBy: actorId },
        revision: row.revision + 1,
        nextAt: new Date(),
        leaseId: null,
        error: null,
        updatedAt: new Date(),
      })
      .where(eq(requisitionPricing.requisitionId, id));
}
