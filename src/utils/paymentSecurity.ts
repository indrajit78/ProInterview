import crypto from "node:crypto";

export type PaidPlan = "Pro Plan" | "Elite Plan";
export type BillingCycle = "monthly" | "yearly";
export function normalizePlan(value: unknown): PaidPlan | null {
    if (value === "Pro Plan") return value;
    if (value === "Elite Plan" || value === "Enterprise Plan") return "Elite Plan";
    return null;
}
export function normalizeCycle(value: unknown): BillingCycle | null {
    return value === "monthly" || value === "yearly" ? value : null;
}
export function planPrice(plan: PaidPlan, cycle: BillingCycle): number {
    return (plan === "Pro Plan" ? (cycle === "yearly" ? 999 * 12 : 1299) : (cycle === "yearly" ? 2999 * 12 : 3499)) * 100;
}
export function remainingCredit(account: { subscriptionPlan?: string; billingCycle?: string | null; subscriptionStartedAt?: Date | null; subscriptionExpiresAt?: Date | null }, now = Date.now()): number {
    const cycle = normalizeCycle(account.billingCycle);
    if (account.subscriptionPlan !== "Pro Plan" || !cycle || !account.subscriptionStartedAt || !account.subscriptionExpiresAt) return 0;
    const start = new Date(account.subscriptionStartedAt).getTime();
    const end = new Date(account.subscriptionExpiresAt).getTime();
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= now || end <= start) return 0;
    return Math.floor(planPrice("Pro Plan", cycle) * Math.min(1, (end - now) / (end - start)));
}
export function paymentSignatureValid(orderId: string, paymentId: string, signature: unknown, secret: string): boolean {
    if (typeof signature !== "string" || !/^[a-f0-9]{64}$/i.test(signature)) return false;
    const expected = crypto.createHmac("sha256", secret).update(orderId + "|" + paymentId).digest();
    return crypto.timingSafeEqual(expected, Buffer.from(signature, "hex"));
}
export function isCapturedPayment(payment: { order_id?: unknown; status?: unknown; amount?: unknown; currency?: unknown }, order: { orderId: string; amount: number; currency: string }): boolean {
    return payment.order_id === order.orderId && payment.status === "captured" && Number(payment.amount) === order.amount && payment.currency === order.currency;
}

export function effectivePlan(account: { subscriptionPlan?: string; subscriptionExpiresAt?: Date | string | null } | null | undefined, now = Date.now()): string {
    const plan = normalizePlan(account?.subscriptionPlan);
    return plan && account?.subscriptionExpiresAt && new Date(account.subscriptionExpiresAt).getTime() > now ? plan : "Free Tier";
}
