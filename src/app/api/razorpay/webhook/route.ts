import { NextRequest, NextResponse } from "next/server";
import crypto from "crypto";
import connectDB from "@/utils/db";
import { confirmCoachPayment } from "@/utils/coachPayment";
import { pushNotification } from "@/utils/usageMeter";
import { sendCoachEmail, coachBookingEmailHtml } from "@/utils/mailer";
import { buildGoogleCalendarUrl, nextSlotDate } from "@/utils/googleCalendar";

export const dynamic = "force-dynamic";

interface RazorpayPaymentEntity {
    id: string;
    order_id?: string;
    status?: string;
    amount?: number;
    currency?: string;
    notes?: Record<string, string>;
}

/**
 * POST — verifies the Razorpay webhook signature and, for payment.captured events tagged
 * notes.kind === "coach", confirms the matching booking (idempotent via the status filter).
 */
export async function POST(req: NextRequest) {
    try {
        const secret = process.env.RAZORPAY_WEBHOOK_SECRET;
        if (!secret) {
            return NextResponse.json({ error: "Webhook not configured." }, { status: 501 });
        }

        // Signature must be computed over the raw request body, before any JSON parsing.
        const rawBody = await req.text();
        const signature = req.headers.get("x-razorpay-signature") || "";
        const expected = crypto.createHmac("sha256", secret).update(rawBody).digest("hex");

        if (!signature || (() => {
            const sigBuf = Buffer.from(signature);
            const expBuf = Buffer.from(expected);
            return sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf);
        })()) {
            return NextResponse.json({ error: "Invalid webhook signature." }, { status: 400 });
        }

        const event = JSON.parse(rawBody) as {
            event?: string;
            payload?: { payment?: { entity?: RazorpayPaymentEntity } };
        };

        if (event.event !== "payment.captured") {
            return NextResponse.json({ success: true, ignored: true });
        }

        const payment = event.payload?.payment?.entity;
        if (!payment || payment.notes?.kind !== "coach") {
            return NextResponse.json({ success: true, ignored: true });
        }

        await connectDB();
        const confirmed=await confirmCoachPayment(payment);
        if (confirmed?.newlyConfirmed) {
            const booking=confirmed.booking;
            const calendarLink=booking.googleCalendarLink || "";
            await pushNotification({
                userIdentifier: booking.userIdentifier,
                kind: "coach",
                title: "Coach booking confirmed",
                body: `Payment received. Your session with ${booking.coachName} at ${booking.slot} is confirmed.`,
                href: booking.meetLink,
            });

            if (booking.userIdentifier.includes("@")) {
                await sendCoachEmail(
                    booking.userIdentifier,
                    `Confirmed: session with ${booking.coachName}`,
                    coachBookingEmailHtml({
                        coachName: booking.coachName,
                        slot: booking.slot,
                        meetLink: booking.meetLink,
                        googleCalendarLink: calendarLink,
                    })
                );
            }
        }

        return NextResponse.json({ success: true });
    } catch (error: unknown) {
        console.error("razorpay webhook error:", error);
        const message = "Webhook processing failed";
        return NextResponse.json({ error: message }, { status: 500 });
    }
}
