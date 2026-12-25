import { NextRequest, NextResponse } from "next/server";
import connectDB from "@/utils/db";
import User from "@/models/User";
import OrgAdmin from "@/models/OrgAdmin";
import OrgEmployee from "@/models/OrgEmployee";
import bcryptjs from "bcryptjs";
import { sendVerificationEmail } from "@/utils/mailer";
import { generateOtp, hashOtp, otpExpiry, allowInlineOtp } from "@/utils/otp";
import { distributedRateLimit as rateLimit } from "@/utils/rateLimit";
import type { AccountType, OtpSendResponse } from "@/types/auth";

export async function POST(req: NextRequest) {
    try {
        await connectDB();

        const { identifier, password, loginMode, orgSubMode } = await req.json() as {
            identifier?: string;
            password?: string;
            loginMode?: string;
            orgSubMode?: string;
        };

        if (typeof identifier !== "string" || !identifier.trim() || identifier.length > 254 || typeof password !== "string" || !password || Buffer.byteLength(password) > 72 || !loginMode) {
            return NextResponse.json({ error: "Please fill in all fields." }, { status: 400 });
        }

        const rl = await rateLimit(`login:${identifier.toLowerCase()}`, { limit: 8, windowMs: 15 * 60 * 1000 });
        if (!rl.allowed) {
            return NextResponse.json(
                { error: `Too many login attempts. Try again in ${rl.retryAfterSec}s.` },
                { status: 429, headers: { "Retry-After": String(rl.retryAfterSec) } }
            );
        }

        let account: InstanceType<typeof User> | InstanceType<typeof OrgAdmin> | InstanceType<typeof OrgEmployee> | null = null;
        let resolvedOrgRole: AccountType = "user";

        const lookupFilter = { $or: [{ identifier }, { identifier: identifier.toLowerCase() }] };

        if (loginMode === "user") {
            if (!identifier.includes("@")) {
                return NextResponse.json({ error: "Only email logins are supported. Please log in using your email address." }, { status: 400 });
            }
            account = await User.findOne(lookupFilter);
            if (!account) {
                return NextResponse.json({ error: "Invalid credentials." }, { status: 401 });
            }
            resolvedOrgRole = "user";
        } else if (loginMode === "organization") {
            if (orgSubMode === "admin") {
                account = await OrgAdmin.findOne(lookupFilter);
                if (!account) {
                    return NextResponse.json({ error: "Invalid credentials." }, { status: 401 });
                }
                resolvedOrgRole = "admin";
            } else if (orgSubMode === "employee") {
                account = await OrgEmployee.findOne(lookupFilter);
                if (!account) {
                    return NextResponse.json({ error: "Invalid credentials." }, { status: 401 });
                }
                resolvedOrgRole = "employee";
            } else {
                return NextResponse.json({ error: "Invalid organization sub-mode." }, { status: 400 });
            }
        } else {
            return NextResponse.json({ error: "Invalid login mode." }, { status: 400 });
        }

        const isPasswordCorrect = await bcryptjs.compare(password, account.password || "");
        if (!isPasswordCorrect) {
            return NextResponse.json({ error: "Invalid credentials." }, { status: 401 });
        }

        const generatedOtp = generateOtp();
        const hashedOtp = await hashOtp(generatedOtp);
        account.otpPurpose = "login";
        account.otpCode = hashedOtp;
        account.otpExpires = otpExpiry();
        await account.save();

        const sent = account.type === "email" && await sendVerificationEmail(account.identifier, generatedOtp, account.displayName);
        const isSimulation = !sent && allowInlineOtp();
        if (!sent && !isSimulation) {
            // Do not expose plaintext OTPs or allow a failed delivery to be used.
            const Model = resolvedOrgRole === "admin" ? OrgAdmin : resolvedOrgRole === "employee" ? OrgEmployee : User;
            await (Model as typeof User).updateOne({ _id: account._id, otpCode: hashedOtp }, { $unset: { otpCode: "", otpExpires: "", otpPurpose: "" } });
            return NextResponse.json({ error: "Verification delivery unavailable. Please try again." }, { status: 503 });
        }

        const responseData: OtpSendResponse = {
            success: true,
            message: isSimulation
                ? "SMTP service not configured or failed to deliver. Verification code generated."
                : "Verification code sent.",
            accountType: resolvedOrgRole,
            ...(isSimulation ? { otpCode: generatedOtp } : {})
        };
        return NextResponse.json(responseData);
    } catch (error: unknown) {
        console.error("Login API error:", error);
        const message = error instanceof Error ? error.message : "Internal server error";
        return NextResponse.json({ error: message }, { status: 500 });
    }
}

export async function GET() {
    return NextResponse.json(
        { error: "Method Not Allowed. Please send a POST request with credentials to log in." },
        { status: 405 }
    );
}
