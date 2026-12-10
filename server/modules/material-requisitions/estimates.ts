import { TRPCError } from "@trpc/server";
import type { AccessContext } from "../../core/policy";
import { detail } from "./service";
import { fetchCatalogItems } from "./catalog-provider";
import { estimateRequisitionItem } from "../../../shared/requisition-estimate";

export async function requisitionEstimates(id: number, access: AccessContext, locale: "ar" | "en" | "ur") {
  // Recheck access to the actual requisition and its project before contacting CMMS.
  const request = await detail(id, access);
  if (request.pricing) return { asOf: new Date().toISOString(), items: request.items.map(item => {
    const price = request.pricing!.state.items.find(line => line.sequence === item.sequence);
    return { sequence: item.sequence, unitCost: price?.unitCost ?? null, totalCost: price?.unitCost == null ? null : Math.round(Number(item.quantity) * price.unitCost * 100) / 100, reason: price?.unitCost == null ? "no_supply" as const : null };
  }) };
  const ids = [...new Set(request.items.flatMap(item => item.catalogItemId ? [item.catalogItemId] : []))];
  const remote = ids.length ? await fetchCatalogItems(ids, locale, true) : [];
  if (remote.some(item => item.lastSupply === undefined)) throw new TRPCError({code: "PRECONDITION_FAILED", message: "يلزم نشر تحديث أسعار الكتالوج في CMMS / Deploy the CMMS catalog price update first."});
  const byId = new Map(remote.map(item => [item.id, item]));
  return {asOf: new Date().toISOString(), items: request.items.map(item => ({
    sequence: item.sequence,
    ...estimateRequisitionItem(item.quantity, item.unit, byId.get(item.catalogItemId || "")?.lastSupply),
  }))};
}
