import { NextRequest, NextResponse } from "next/server";
import connectDB from "@/utils/db";
import User from "@/models/User";
import OrgAdmin from "@/models/OrgAdmin";
import OrgEmployee from "@/models/OrgEmployee";
import { setSessionCookie, sessionDurationSeconds, shouldSetSecureCookie } from "@/utils/auth";
import { distributedRateLimit as rateLimit } from "@/utils/rateLimit";

export async function POST(req: NextRequest) {
    try {
        const configuredClientId = process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID?.trim();
        if (!configuredClientId || /dummy|your_google/i.test(configuredClientId) || !configuredClientId.endsWith(".apps.googleusercontent.com")) return NextResponse.json({ error: "Google signin is not configured." }, { status: 503 });
        const body = await req.json();
        const { accessToken: rawAccessToken, code, isPwa } = body;

        const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
        const rl = await rateLimit(`google-auth:${ip}`, { limit: 15, windowMs: 15 * 60 * 1000 });
        if (!rl.allowed) return NextResponse.json({ error: "Too many authentication attempts." }, { status: 429 });
        if ((rawAccessToken !== undefined && (typeof rawAccessToken !== "string" || rawAccessToken.length > 8192)) || (code !== undefined && (typeof code !== "string" || code.length > 8192))) return NextResponse.json({ error: "Invalid Google credential." }, { status: 400 });
        let accessToken = rawAccessToken;

        // 1. If an authorization code is supplied, exchange it with Google for tokens server-side
        if (!accessToken && code) {
            const clientId = process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID?.trim();
            const clientSecret = process.env.GOOGLE_CLIENT_SECRET?.trim();
            if (clientId && clientSecret) {
                const tokenExchangeRes = await fetch("https://oauth2.googleapis.com/token", {
                    method: "POST",
                    signal: AbortSignal.timeout(10_000),
                    headers: { "Content-Type": "application/x-www-form-urlencoded" },
                    body: new URLSearchParams({
                        code,
                        client_id: clientId,
                        client_secret: clientSecret,
                        redirect_uri: "postmessage",
                        grant_type: "authorization_code",
                    }),
                });
                if (tokenExchangeRes.ok) {
                    const tokenExchangeData = await tokenExchangeRes.json();
                    accessToken = tokenExchangeData.access_token;
                }
            }
        }

        if (!accessToken) {
            return NextResponse.json({ error: "Access token or authorization code is required" }, { status: 400 });
        }

        // 2. Verify the access token with Google's tokeninfo API
        const tokenInfoRes = await fetch("https://oauth2.googleapis.com/tokeninfo", {
            method: "POST",
            signal: AbortSignal.timeout(10_000),
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({ access_token: accessToken }),
        });

        if (!tokenInfoRes.ok) {
            return NextResponse.json({ error: "Invalid or expired access token" }, { status: 400 });
        }

        const tokenInfo = await tokenInfoRes.json();

        // 3. Validate that the token was generated for our Client ID
        const audience = tokenInfo.aud;
        if (audience !== configuredClientId || (tokenInfo.azp && tokenInfo.azp !== configuredClientId) || (tokenInfo.expires_in !== undefined && !(Number(tokenInfo.expires_in) > 0))) {
            return NextResponse.json({ error: "Access token client ID mismatch." }, { status: 403 });
        }

        // 4. Fetch user info from Google's userinfo API
        const userInfoRes = await fetch("https://www.googleapis.com/oauth2/v3/userinfo", {
            signal: AbortSignal.timeout(10_000),
            headers: {
                Authorization: `Bearer ${accessToken}`
            }
        });

        if (!userInfoRes.ok) {
            return NextResponse.json({ error: "Failed to fetch user profile from Google" }, { status: 500 });
        }

        const userInfo = await userInfoRes.json();
        if (userInfo.email_verified !== true || typeof userInfo.email !== "string" || !userInfo.sub || (tokenInfo.sub && tokenInfo.sub !== userInfo.sub)) {
            return NextResponse.json({ error: "Google email address is not verified." }, { status: 403 });
        }

        const email: string = userInfo.email.trim().toLowerCase();
        const name: string = userInfo.name || email;

        // 4. Upsert user in MongoDB so all downstream routes (profile, payments)
        //    can find them by identifier (email). Google users have no password.
        await connectDB();
        const roles = await Promise.all([OrgAdmin.exists({identifier:email,isVerified:true}).collation({locale:"en",strength:2}),OrgEmployee.exists({identifier:email,isVerified:true}).collation({locale:"en",strength:2})]);
        if(roles.some(Boolean))return NextResponse.json({error:"Use your organization sign-in method"},{status:409});
        await User.updateOne({ identifier: email, isVerified: { $ne: true } }, { $set: { isVerified: true }, $unset: { password: "", otpCode: "", otpExpires: "", otpPurpose: "" } });
        const user = await User.findOneAndUpdate(
            { identifier: email },
            {
                $setOnInsert: {
                    identifier: email,
                    displayName: name,
                    type: "email",
                    isOrganization: false,
                    orgRole: "user",
                    isVerified: true,
                    subscriptionPlan: "Free Tier",
                },
            },
            { upsert: true, returnDocument: 'after' }
        );

        const { checkAndDegradeSubscription } = await import("@/utils/subscription");
        await checkAndDegradeSubscription(user);

        const durationSec = sessionDurationSeconds(isPwa === true, "user");
        let token = "";

        // Set secure HttpOnly session cookie
        try {
            token = await setSessionCookie({ identifier: user.identifier, role: "user", isOrganization: false }, isPwa === true, req);
        } catch (cookieErr) {
            console.error("Failed to set session cookie for Google login:", cookieErr);
            return NextResponse.json(
                { error: "Authentication succeeded but session could not be created. Please try again." },
                { status: 500 }
            );
        }

        const isSecure = shouldSetSecureCookie(req);

        // Return user credentials to the client and set userLoggedIn cookie on response
        const response = NextResponse.json({
            success: true,
            token,
            name: user.displayName,
            email: user.identifier,
            picture: userInfo.picture,
            subscriptionPlan: user.subscriptionPlan,
            billingCycle: user.billingCycle,
            subscriptionStartedAt: user.subscriptionStartedAt,
            subscriptionExpiresAt: user.subscriptionExpiresAt,
        });

        // Set HttpOnly session cookie directly on response for rock-solid sync
        if (token) {
            response.cookies.set("session", token, {
                httpOnly: true,
                secure: isSecure,
                sameSite: "lax",
                path: "/",
                maxAge: durationSec
            });
        }

        // Set readable userLoggedIn cookie on the HTTP response for cross-browser synchronization
        response.cookies.set("userLoggedIn", "true", {
            path: "/",
            maxAge: durationSec,
            sameSite: "lax",
            secure: isSecure
        });

        return response;

    } catch (error: any) {
        console.error("Google authentication API error:", error);
        return NextResponse.json({ error: "Internal server error" }, { status: 500 });
    }
}

