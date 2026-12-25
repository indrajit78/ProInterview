import {beforeEach,describe,expect,it,vi} from "vitest";
import {NextRequest} from "next/server";
import crypto from "node:crypto";
const mocks=vi.hoisted(()=>({findOrder:vi.fn(),findUser:vi.fn(),apply:vi.fn(),findUserById:vi.fn(),updateOrder:vi.fn(),fetchPayment:vi.fn()}));
vi.mock("@/utils/auth",()=>({getVerifiedSession:async()=>({identifier:"caller@example.com",accountId:"caller-id",role:"user"})}));
vi.mock("@/utils/db",()=>({default:async()=>{}}));
vi.mock("@/utils/rateLimit",()=>({distributedRateLimit:async()=>({allowed:true})}));
vi.mock("@/models/User",()=>({default:{findOne:mocks.findUser,findOneAndUpdate:mocks.apply,findById:mocks.findUserById}}));
vi.mock("@/models/SubscriptionOrder",()=>({default:{findOne:mocks.findOrder,updateOne:mocks.updateOrder}}));
vi.mock("razorpay",()=>({default:class{payments={fetch:mocks.fetchPayment}}}));
import {POST} from "@/app/api/razorpay/verify-payment/route";
function req(body:Record<string,unknown>={}){
 const signature=crypto.createHmac("sha256","test-secret").update("order_a|pay_a").digest("hex");
 return new NextRequest("http://localhost/api/razorpay/verify-payment",{method:"POST",body:JSON.stringify({razorpay_order_id:"order_a",razorpay_payment_id:"pay_a",razorpay_signature:signature,...body})});
}
describe("subscription payment endpoint",()=>{
 beforeEach(()=>{vi.clearAllMocks();vi.stubEnv("RAZORPAY_KEY_ID","test");vi.stubEnv("RAZORPAY_KEY_SECRET","test-secret");mocks.findUser.mockResolvedValue({_id:"caller-id"});mocks.findOrder.mockResolvedValue({_id:"order-record",orderId:"order_a",accountId:"caller-id",amount:129900,currency:"INR",plan:"Pro Plan",cycle:"monthly"});mocks.fetchPayment.mockResolvedValue({order_id:"order_a",status:"captured",amount:129900,currency:"INR"});mocks.apply.mockResolvedValue({subscriptionPlan:"Pro Plan"});});
 it("rejects a valid signature on another account's order before contacting Razorpay",async()=>{
   mocks.findOrder.mockResolvedValue(null);
   expect((await POST(req({userIdentifier:"victim@example.com"}))).status).toBe(403);
   expect(mocks.findOrder).toHaveBeenCalledWith({orderId:"order_a",accountId:"caller-id"});expect(mocks.fetchPayment).not.toHaveBeenCalled();expect(mocks.apply).not.toHaveBeenCalled();
 });
 it("rejects an uncaptured or mismatched payment",async()=>{
   mocks.fetchPayment.mockResolvedValue({order_id:"order_a",status:"authorized",amount:129900,currency:"INR"});
   expect((await POST(req())).status).toBe(409);expect(mocks.apply).not.toHaveBeenCalled();
 });
 it("uses the server-owned plan and an atomic application marker",async()=>{
   expect((await POST(req({planName:"Elite Plan",billingCycle:"yearly"}))).status).toBe(200);
   expect(mocks.apply).toHaveBeenCalledWith({_id:"caller-id",appliedSubscriptionOrders:{$ne:"order_a"}},expect.objectContaining({$set:expect.objectContaining({subscriptionPlan:"Pro Plan",billingCycle:"monthly"}),$addToSet:{appliedSubscriptionOrders:"order_a"}}),expect.anything());
 });
});
