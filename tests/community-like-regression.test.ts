import {describe,it,expect,vi,beforeEach} from "vitest";
import {NextRequest} from "next/server";
const mocked=vi.hoisted(()=>({access:vi.fn(),update:vi.fn(),s3Like:vi.fn(),memory:vi.fn()}));
vi.mock("@/utils/auth",()=>({getVerifiedSession:async()=>({identifier:"user@example.com",accountId:"owner",role:"user"})}));
vi.mock("@/utils/communityAccess",()=>({assertRoomAccess:mocked.access}));
vi.mock("@/models/CommunityMessage",()=>({default:{findOneAndUpdate:mocked.update}}));
vi.mock("@/utils/s3Community",()=>({isS3Configured:()=>false,s3LikeMessage:mocked.s3Like}));
vi.mock("@/utils/communityStore",()=>({memToggleLike:mocked.memory}));
import {POST} from "@/app/api/community/messages/like/route";
const messageId="507f1f77bcf86cd799439011";
function request(){return new NextRequest("http://localhost/api/community/messages/like",{method:"POST",body:JSON.stringify({roomSlug:"dm-room",messageId})});}
describe("community like authorization",()=>{
 beforeEach(()=>vi.clearAllMocks());
 it("does not touch a message when the caller cannot access the room",async()=>{
   mocked.access.mockResolvedValue({ok:false,status:403,error:"Forbidden"});
   expect((await POST(request())).status).toBe(403);
   expect(mocked.update).not.toHaveBeenCalled();expect(mocked.s3Like).not.toHaveBeenCalled();
 });
 it("persists the toggle atomically and scopes it to the authorized room",async()=>{
   mocked.access.mockResolvedValue({ok:true,source:"mongo",roomType:"dm"});
   mocked.update.mockResolvedValue({_id:messageId});
   expect((await POST(request())).status).toBe(200);
   expect(mocked.update).toHaveBeenCalledWith({_id:messageId,roomSlug:"dm-room"},expect.any(Array),{updatePipeline:true});
 });
 it("does not falsely report success for a missing message",async()=>{
   mocked.access.mockResolvedValue({ok:true,source:"mongo",roomType:"dm"});
   mocked.update.mockResolvedValue(null);
   expect((await POST(request())).status).toBe(404);
 });
});
