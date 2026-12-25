import { NextRequest, NextResponse } from "next/server";
import connectDB from "@/utils/db";
import User from "@/models/User";
import SubscriptionOrder from "@/models/SubscriptionOrder";
import Razorpay from "razorpay";
import { getVerifiedSession } from "@/utils/auth";
import { normalizePlan, normalizeCycle, planPrice, remainingCredit } from "@/utils/paymentSecurity";
import { distributedRateLimit as rateLimit } from "@/utils/rateLimit";
import crypto from "node:crypto";

export async function POST(req: NextRequest) {
    try {
        const session = await getVerifiedSession(req);
        if (!session || session.role !== "user") return NextResponse.json({ error: "Sign in as a user." }, { status: 401 });
        if (!(await rateLimit("subscription-order:" + session.identifier, { limit: 10, windowMs: 60_000 })).allowed) return NextResponse.json({ error: "Too many order requests." }, { status: 429 });
        const body = await req.json();
        const plan = normalizePlan(body.planName);
        const cycle = normalizeCycle(body.billingCycle);
        if (!plan || !cycle) return NextResponse.json({ error: "Invalid subscription plan or billing cycle." }, { status: 400 });
        await connectDB();
        const user = await User.findOne({ identifier: session.identifier });
        if (!user) return NextResponse.json({ error: "User not found." }, { status: 404 });
        const amount = Math.max(100, planPrice(plan, cycle) - (plan === "Elite Plan" ? remainingCredit(user) : 0));
        const keyId = process.env.RAZORPAY_KEY_ID;
        const keySecret = process.env.RAZORPAY_KEY_SECRET;
        if (!keyId || !keySecret) return NextResponse.json({ error: "Payments temporarily unavailable." }, { status: 503 });
        const razorpay = new Razorpay({ key_id: keyId, key_secret: keySecret });
        const order = await razorpay.orders.create({
            amount, currency: "INR", receipt: "sub_" + crypto.randomBytes(12).toString("hex"),
            notes: { kind: "subscription", planName: plan, billingCycle: cycle, userIdentifier: session.identifier },
        });
        await SubscriptionOrder.create({ orderId: order.id, accountId: String(user._id), plan, cycle, amount, currency: "INR" });
        return NextResponse.json({ success: true, orderId: order.id, amount: order.amount, currency: order.currency });
    } catch (error) {
        console.error("Subscription order creation failed", error);
        return NextResponse.json({ error: "Failed to create payment order." }, { status: 500 });
    }
}
