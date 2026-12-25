import { NextRequest, NextResponse } from "next/server";
import connectDB from "@/utils/db";
import User from "@/models/User";
import SubscriptionOrder from "@/models/SubscriptionOrder";
import Razorpay from "razorpay";
import { getVerifiedSession } from "@/utils/auth";
import { isCapturedPayment, paymentSignatureValid } from "@/utils/paymentSecurity";
import { distributedRateLimit as rateLimit } from "@/utils/rateLimit";

export async function POST(req: NextRequest) {
    try {
        const session = await getVerifiedSession(req);
        if (!session || session.role !== "user") return NextResponse.json({ error: "Sign in as a user." }, { status: 401 });
        if (!(await rateLimit("subscription-verify:" + session.identifier, { limit: 20, windowMs: 60_000 })).allowed) return NextResponse.json({ error: "Too many verification requests." }, { status: 429 });
        const { razorpay_payment_id: paymentId, razorpay_order_id: orderId, razorpay_signature: signature } = await req.json();
        if (typeof paymentId !== "string" || typeof orderId !== "string" || !/^pay_[a-zA-Z0-9]+$/.test(paymentId) || !/^order_[a-zA-Z0-9]+$/.test(orderId)) {
            return NextResponse.json({ error: "Invalid payment details." }, { status: 400 });
        }
        const keyId = process.env.RAZORPAY_KEY_ID;
        const keySecret = process.env.RAZORPAY_KEY_SECRET;
        if (!keyId || !keySecret) return NextResponse.json({ error: "Payments temporarily unavailable." }, { status: 503 });
        await connectDB();
        const account = await User.findOne({ identifier: session.identifier });
        if (!account) return NextResponse.json({ error: "User not found." }, { status: 404 });
        const order = await SubscriptionOrder.findOne({ orderId, accountId: String(account._id) });
        if (!order || !paymentSignatureValid(order.orderId, paymentId, signature, keySecret)) return NextResponse.json({ error: "Payment verification failed." }, { status: 403 });
        const razorpay = new Razorpay({ key_id: keyId, key_secret: keySecret });
        const payment = await razorpay.payments.fetch(paymentId);
        if (!isCapturedPayment(payment, order)) return NextResponse.json({ error: "Payment is not captured or does not match the order. Try again once captured." }, { status: 409 });
        const now = new Date();
        const expiresAt = new Date(now);
        if (order.cycle === "yearly") expiresAt.setFullYear(expiresAt.getFullYear() + 1);
        else expiresAt.setDate(expiresAt.getDate() + 30);
        // Single atomic account update: the order marker and entitlement change cannot diverge.
        const updated = await User.findOneAndUpdate(
            { _id: account._id, appliedSubscriptionOrders: { $ne: order.orderId } },
            { $set: { subscriptionPlan: order.plan, billingCycle: order.cycle, subscriptionStartedAt: now, subscriptionExpiresAt: expiresAt }, $addToSet: { appliedSubscriptionOrders: order.orderId } },
            { returnDocument: "after" }
        );
        const user = updated || await User.findById(account._id);
        if (!user) return NextResponse.json({ error: "User not found." }, { status: 404 });
        await SubscriptionOrder.updateOne({ _id: order._id }, { $set: { paymentId } });
        return NextResponse.json({ success: true, message: "Payment verified successfully.", subscriptionPlan: user.subscriptionPlan, billingCycle: user.billingCycle, subscriptionStartedAt: user.subscriptionStartedAt, subscriptionExpiresAt: user.subscriptionExpiresAt });
    } catch (error) {
        console.error("Payment verification failed", error);
        return NextResponse.json({ error: "Payment verification failed." }, { status: 500 });
    }
}
