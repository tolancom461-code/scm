const normalized = (value: string) => value.trim().toLowerCase().replace(/\s+/g, " ");
const aliases = [
  ["قطعة", "حبة", "قطع", "piece", "pieces", "pcs", "ea"],
  ["كيس", "أكياس", "bag", "bags"],
  ["كرتون", "كرتونة", "carton", "box", "boxes"],
  ["متر", "metre", "meter", "m"],
  ["لتر", "litre", "liter", "l"],
];
function sameUnit(left: string, right: string) {
  const a = normalized(left), b = normalized(right);
  return !!a && !!b && (a === b || aliases.some(group => group.includes(a) && group.includes(b)));
}
export type SupplyEstimate = {unitCost: number; unit: string | null; purchaseUnitCost: number; purchaseUnit: string | null};
export function estimateRequisitionItem(quantity: string, unit: {nameAr: string; nameEn: string; nameUr: string}, supply: SupplyEstimate | null | undefined) {
  if (!supply) return { unitCost: null, totalCost: null, reason: "no_supply" as const };
  const names = [unit.nameAr, unit.nameEn, unit.nameUr];
  const unitCost = names.some(name => sameUnit(name, supply.unit || "")) ? supply.unitCost
    : names.some(name => sameUnit(name, supply.purchaseUnit || "")) ? supply.purchaseUnitCost : null;
  if (unitCost == null) return {unitCost: null, totalCost: null, reason: "unit_mismatch" as const};
  return {unitCost, totalCost: Math.round(Number(quantity) * unitCost * 100) / 100, reason: null};
}
