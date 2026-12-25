import { describe,it,expect,vi } from "vitest";
import crypto from "node:crypto";
import { isCapturedPayment, paymentSignatureValid, remainingCredit, effectivePlan } from "@/utils/paymentSecurity";
import { ownerStorageSegment, uniqueUploadKey, ownsUploadKey } from "@/utils/storageKeys";
import { isPublicAddress, isSafeUrl } from "@/utils/ssrf";
import { allowInlineOtp } from "@/utils/otp";
import { emptyPrepProgress, mergePrepProgress } from "@/utils/usageMeter";
import { readArchiveEntry } from "@/utils/zipSafety";
import JSZip from "jszip";

describe("security hardening boundaries",()=>{
    it("requires a captured payment for the exact server-owned order and amount",()=>{
        const order={orderId:"order_a",amount:129900,currency:"INR"};
        const paid={order_id:"order_a",amount:129900,currency:"INR",status:"captured"};
        expect(isCapturedPayment(paid,order)).toBe(true);
        for (const patch of [{order_id:"order_b"},{amount:1},{currency:"USD"},{status:"authorized"}]) expect(isCapturedPayment({...paid,...patch},order)).toBe(false);
        const signature=crypto.createHmac("sha256","fixture").update("order_a|pay_a").digest("hex");
        expect(paymentSignatureValid("order_a","pay_a",signature,"fixture")).toBe(true);
        expect(paymentSignatureValid("order_b","pay_a",signature,"fixture")).toBe(false);
        expect(paymentSignatureValid("order_a","pay_a","x","fixture")).toBe(false);
    });
    it("does not renew expired plans or use profile updates for proration",()=>{
        expect(effectivePlan({subscriptionPlan:"Pro Plan",subscriptionExpiresAt:new Date(1)},10)).toBe("Free Tier");
        expect(effectivePlan({subscriptionPlan:"Pro Plan"},10)).toBe("Free Tier");
        expect(remainingCredit({subscriptionPlan:"Pro Plan",billingCycle:"monthly",subscriptionStartedAt:new Date(0),subscriptionExpiresAt:new Date(1000)},500)).toBe(64950);
    });
    it("isolates formerly colliding identifiers and same-name uploads",()=>{
        expect(ownerStorageSegment("x@y.com")).not.toBe(ownerStorageSegment("x_y.com"));
        const key=uniqueUploadKey("resumes","account-a","../resume.pdf");
        expect(ownsUploadKey(key,"resumes","account-a")).toBe(true);
        expect(ownsUploadKey(key,"resumes","account-b")).toBe(false);
        expect(uniqueUploadKey("resumes","account-a","../resume.pdf")).not.toBe(key);
    });
    it("rejects private, loopback, link-local, mapped and reserved targets",async()=>{
        for (const address of ["0.0.0.1","10.1.2.3","127.1.2.3","100.64.0.1","169.254.169.254","192.168.1.1","::1","::ffff:127.0.0.1","fe80::1","fd00::1","2001:db8::1"]) expect(isPublicAddress(address),address).toBe(false);
        expect(isPublicAddress("8.8.8.8")).toBe(true);
        expect(await isSafeUrl("http://127.0.0.1/")).toBe(false);
        expect(await isSafeUrl("http://[::ffff:127.0.0.1]/")).toBe(false);
        expect(await isSafeUrl("file:///etc/passwd")).toBe(false);
    });
    it("never enables inline OTP in production even if explicitly configured",()=>{
        vi.stubEnv("NODE_ENV","production");vi.stubEnv("ALLOW_DEV_INLINE_OTP","true");
        try {expect(allowInlineOtp()).toBe(false);} finally {vi.unstubAllEnvs();}
    });
    it("ignores client attempts to reset usage and mint referral credits",()=>{
        const cloud=emptyPrepProgress();cloud.usage!.geminiCalls=80;
        const local=emptyPrepProgress();local.usage!.periodStart=1;local.referralCredits=9999;
        const merged=mergePrepProgress(cloud,local);
        expect(merged.usage).toEqual(cloud.usage);expect(merged.referralCredits).toBe(0);
    });
    it("bounds actual inflated archive output",async()=>{
        const zip=new JSZip();zip.file("large.txt","a".repeat(100_000));
        const loaded=await JSZip.loadAsync(await zip.generateAsync({type:"uint8array",compression:"DEFLATE"}));
        await expect(readArchiveEntry(loaded.file("large.txt")!,1024)).rejects.toThrow("too large");
    });
});
