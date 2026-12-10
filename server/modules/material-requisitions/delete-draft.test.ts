import {beforeEach,describe,it,expect,vi} from "vitest";
import * as schema from "../../../drizzle/construction";
import type {AccessContext} from "../../core/policy";
const f=vi.hoisted(()=>({db:vi.fn(),audit:vi.fn(),writes:[] as string[]}));
vi.mock("../../core/database",()=>({database:f.db}));
vi.mock("../../core/policy",()=>({constructionScope:()=>undefined,assertConstructionAccess:vi.fn()}));
vi.mock("../../core/audit",()=>({recordChange:f.audit}));
vi.mock("../../core/idempotency",()=>({once:(_tx:unknown,_actor:unknown,_op:unknown,_key:unknown,_payload:unknown,run:()=>unknown)=>run()}));
vi.mock("./catalog",()=>({catalogImageUrl:vi.fn()}));
import {deleteDraft} from "./service";
const command={id:7,version:2,key:"ec85b526-7488-4931-ace7-7c6f3abe60f5"};
const actor={user:{id:11}} as AccessContext;
function setup(extra:Record<string,unknown>={}, projectVisible=true, pricingPresent=false) {
 const pricingUpdate=vi.fn();
 const row={id:7,projectId:1,taskId:null,status:"draft",version:2,...extra};
 const tx={
  select:()=>({from:(table:unknown)=>({where:()=>{
    const result=table===schema.requisitionPricing?(pricingPresent?[{requisitionId:7,revision:3}]:[]):table===schema.constructionProjects?(projectVisible?[{id:1}]:[]):[row];
    return {then:(resolve:(x:unknown)=>unknown)=>Promise.resolve(result).then(resolve),for:async()=>result};
  }})}),
  delete:(table:unknown)=>({where:async()=>{f.writes.push(table===schema.materialRequisitionItems?"items":"request");}}),
  update:()=>({set:(fields:unknown)=>({where:async()=>pricingUpdate(fields)})}),
 };
 f.db.mockResolvedValue({transaction:async(run:(t:typeof tx)=>unknown)=>{
   const before=[...f.writes];try{return await run(tx)}catch(error){f.writes=before;throw error}
 }});
 return pricingUpdate;
}
beforeEach(()=>{vi.clearAllMocks();f.writes=[];f.audit.mockResolvedValue(undefined);});
describe("delete requisition draft",()=>{
 it("keeps a durable cancellation for CMMS before deleting the local draft",async()=>{
  const update=setup({},true,true);await deleteDraft(command,actor);
  expect(update).toHaveBeenCalledWith(expect.objectContaining({cancelled:true,revision:4,leaseId:null,nextAt:expect.any(Date)}));
  expect(f.writes).toEqual(["items","request"]);
 });
 it("deletes children before parent and records the actor",async()=>{
  setup();await expect(deleteDraft(command,actor)).resolves.toEqual({id:7});
  expect(f.writes).toEqual(["items","request"]);expect(f.audit).toHaveBeenCalledWith(expect.anything(),expect.objectContaining({actorId:11,action:"materialRequisition.deleted"}));
 });
 it.each([{status:"approved"},{version:3},{externalPurchaseRequestNumber:"PR-1"},{cmmsDispatchNextAt:new Date()}])("rejects protected or changed drafts: %j",async extra=>{
  setup(extra);await expect(deleteDraft(command,actor)).rejects.toThrow();expect(f.writes).toEqual([]);
 });
 it("denies a foreign project before writes",async()=>{
  setup({},false);await expect(deleteDraft(command,actor)).rejects.toThrow();expect(f.writes).toEqual([]);
 });
 it("rolls back the deletions on audit failure",async()=>{
  setup();f.audit.mockRejectedValue(new Error("audit failed"));await expect(deleteDraft(command,actor)).rejects.toThrow("audit failed");expect(f.writes).toEqual([]);
 });
});
