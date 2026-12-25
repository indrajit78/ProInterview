import { NextRequest, NextResponse } from "next/server";
import connectDB from "@/utils/db";
import User from "@/models/User";
import OrgAdmin from "@/models/OrgAdmin";
import OrgEmployee from "@/models/OrgEmployee";
import bcryptjs from "bcryptjs";
import { sendVerificationEmail } from "@/utils/mailer";
import { generateOtp, hashOtp, otpExpiry, allowInlineOtp, validPassword } from "@/utils/otp";
import { distributedRateLimit as rateLimit } from "@/utils/rateLimit";
import type { OtpSendResponse } from "@/types/auth";

export async function POST(req: NextRequest) {
    try {
        await connectDB();
        const { identifier: rawIdentifier, password, displayName, type } = await req.json() as {
            identifier?: string;
            password?: string;
            displayName?: string;
            type?: "email" | "phone";
        };

        const identifier = typeof rawIdentifier === "string" ? rawIdentifier.trim().toLowerCase() : "";
        if (!identifier || identifier.length > 254 || !validPassword(password) || typeof displayName !== "string" || !displayName.trim() || displayName.length > 120 || !type) {
            return NextResponse.json({ error: "Please fill in all registration fields." }, { status: 400 });
        }

        if (type !== "email" || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(identifier)) {
            return NextResponse.json({ error: "Registration via phone number is no longer supported. Please register using an email address." }, { status: 400 });
        }

        const rl = await rateLimit(`register:${identifier.toLowerCase()}`, { limit: 5, windowMs: 15 * 60 * 1000 });
        if (!rl.allowed) {
            return NextResponse.json(
                { error: `Too many registration attempts. Try again in ${rl.retryAfterSec}s.` },
                { status: 429, headers: { "Retry-After": String(rl.retryAfterSec) } }
            );
        }

        const existingUser = await User.findOne({ identifier }).collation({ locale: "en", strength: 2 });
        if (await OrgAdmin.exists({ identifier }).collation({ locale: "en", strength: 2 }) || await OrgEmployee.exists({ identifier }).collation({ locale: "en", strength: 2 })) return NextResponse.json({ error: "Account unavailable for registration." }, { status: 409 });
        if (existingUser && existingUser.isVerified) {
            return NextResponse.json(
                { error: `An account with this ${type === "email" ? "email" : "phone number"} already exists.` },
                { status: 400 }
            );
        }

        const generatedOtp = generateOtp();
        const hashedOtp = await hashOtp(generatedOtp);
        const otpExpires = otpExpiry();
        const hashedPassword = await bcryptjs.hash(password, 10);

        await User.findOneAndUpdate(
            { identifier: existingUser?.identifier || identifier, isVerified: { $ne: true } },
            {
                password: hashedPassword,
                displayName,
                type,
                otpPurpose: "register",
                otpCode: hashedOtp,
                otpExpires,
                isVerified: false,
            },
            { upsert: true, returnDocument: 'after' }
        );

        const sent = await sendVerificationEmail(identifier, generatedOtp, displayName);
        const isSimulation = !sent && allowInlineOtp();
        if (!sent && !isSimulation) {
            await User.updateOne({ identifier: existingUser?.identifier || identifier, otpCode: hashedOtp }, { $unset: { otpCode: "", otpExpires: "", otpPurpose: "" } });
            return NextResponse.json({ error: "Verification delivery unavailable. Please try again." }, { status: 503 });
        }

        const responseData: OtpSendResponse = {
            success: true,
            message: isSimulation
                ? "SMTP service not configured or failed to deliver. Verification code generated."
                : "Verification code sent.",
            ...(isSimulation ? { otpCode: generatedOtp } : {})
        };
        return NextResponse.json(responseData);
    } catch (error: unknown) {
        console.error("Registration API error:", error);
        const message = error instanceof Error ? error.message : "Internal server error";
        return NextResponse.json({ error: message }, { status: 500 });
    }
}

export async function GET() {
    return NextResponse.json(
        { error: "Method Not Allowed. Please send a POST request with registration details." },
        { status: 405 }
    );
}
