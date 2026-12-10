import {describe,it,expect} from "vitest";
import {estimateRequisitionItem} from "./requisition-estimate";
const supply={unitCost:12.8,unit:"كيس",purchaseUnitCost:320,purchaseUnit:"كرتون"};
const unit=(name:string)=>({nameAr:name,nameEn:name,nameUr:name});
describe("requisition estimates respect the requested unit",()=>{
  it("costs 25 bags at the converted cost",()=>expect(estimateRequisitionItem("25",unit("كيس"),supply).totalCost).toBe(320));
  it("costs one carton at its purchase price",()=>expect(estimateRequisitionItem("1",unit("كرتون"),supply).totalCost).toBe(320));
  it("does not multiply bag cost by an unrelated unit",()=>expect(estimateRequisitionItem("25",unit("متر"),supply)).toMatchObject({totalCost:null,reason:"unit_mismatch"}));
  it("keeps missing supply blank and valid zero intact",()=>{
    expect(estimateRequisitionItem("1",unit("كيس"),null).unitCost).toBeNull();
    expect(estimateRequisitionItem("2",unit("كيس"),{...supply,unitCost:0}).totalCost).toBe(0);
  });
});
