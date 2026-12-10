import {beforeEach,describe,it,expect,vi} from "vitest";
const f=vi.hoisted(()=>({detail:vi.fn(),fetch:vi.fn()}));
vi.mock("./service",()=>({detail:f.detail}));
vi.mock("./catalog-provider",()=>({fetchCatalogItems:f.fetch}));
import {requisitionEstimates} from "./estimates";
const access={} as any;
beforeEach(()=>{vi.resetAllMocks();});
describe("requisition estimate access and unit mapping",()=>{
  it("prints the saved historical and manual estimates without refreshing or overwriting them",async()=>{
    f.detail.mockResolvedValue({items:[{sequence:1,quantity:"2"},{sequence:2,quantity:"3"},{sequence:3,quantity:"1"}],pricing:{state:{items:[{sequence:1,unitCost:12.8,priceSource:"last_supply"},{sequence:2,unitCost:0,priceSource:"cmms_quote"},{sequence:3,unitCost:null}]}}});
    const result=await requisitionEstimates(7,access,"ar");
    expect(result.items.map(item=>item.unitCost)).toEqual([12.8,0,null]);
    expect(result.items.map(item=>item.totalCost)).toEqual([25.6,0,null]);
    expect(f.fetch).not.toHaveBeenCalled();
  });
  it("does not contact CMMS when requisition access is denied",async()=>{
    f.detail.mockRejectedValue(new Error("forbidden"));
    await expect(requisitionEstimates(7,access,"ar")).rejects.toThrow("forbidden");
    expect(f.fetch).not.toHaveBeenCalled();
  });
  it("deduplicates catalog identities and maps the estimate to each saved item",async()=>{
    f.detail.mockResolvedValue({items:[1,2].map(sequence=>({sequence,catalogItemId:"11",quantity:"25",unit:{nameAr:"كيس",nameEn:"Bag",nameUr:"Bag"}}))});
    f.fetch.mockResolvedValue([{id:"11",lastSupply:{unitCost:12.8,unit:"كيس",purchaseUnitCost:320,purchaseUnit:"كرتون"}}]);
    const result=await requisitionEstimates(7,access,"ar");
    expect(f.fetch).toHaveBeenCalledWith(["11"],"ar",true);
    expect(result.items.map(x=>x.totalCost)).toEqual([320,320]);
  });
  it("requires the updated CMMS price contract instead of silently treating it as missing supply",async()=>{
    f.detail.mockResolvedValue({items:[{sequence:1,catalogItemId:"11",quantity:"1",unit:{nameAr:"كيس",nameEn:"Bag",nameUr:"Bag"}}]});
    f.fetch.mockResolvedValue([{id:"11"}]);
    await expect(requisitionEstimates(7,access,"ar")).rejects.toMatchObject({code:"PRECONDITION_FAILED"});
  });
});
