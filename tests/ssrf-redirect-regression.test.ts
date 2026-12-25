import {describe,it,expect,vi,beforeEach} from "vitest";
import {EventEmitter} from "node:events";
const mocks=vi.hoisted(()=>({lookup:vi.fn(),request:vi.fn()}));
vi.mock("node:dns/promises",()=>({lookup:mocks.lookup}));
vi.mock("node:https",()=>({default:{request:mocks.request}}));
vi.mock("node:http",()=>({default:{request:mocks.request}}));
import {safeFetchText,isSafeUrl} from "@/utils/ssrf";
describe("outbound fetch DNS pinning and redirects",()=>{
 beforeEach(()=>{vi.resetAllMocks();mocks.lookup.mockImplementation(async(host:string)=>host==="public.example"?[{address:"93.184.216.34",family:4}]:[{address:"127.0.0.1",family:4}]);});
 it("blocks a redirect to a private address before opening that connection",async()=>{
   mocks.request.mockImplementation((_url,opts,callback)=>{
     opts.lookup("public.example",{all:true},(_err:unknown,addresses:unknown)=>expect(addresses).toEqual([{address:"93.184.216.34",family:4}]));
     const req=new EventEmitter() as any;
     req.end=()=>callback({statusCode:302,headers:{location:"http://private.example/"},destroy(){}});
     return req;
   });
   await expect(safeFetchText("https://public.example/")).rejects.toThrow("Unsafe destination");
   expect(mocks.request).toHaveBeenCalledTimes(1);
 });
 it("blocks DNS responses containing even one private address",async()=>{
   mocks.lookup.mockResolvedValue([{address:"93.184.216.34",family:4},{address:"127.0.0.1",family:4}]);
   expect(await isSafeUrl("https://public.example/")).toBe(false);
 });
});
