import { NextRequest, NextResponse } from "next/server";
import { getVerifiedSession, getRequestSessionToken, shouldSetSecureCookie, verifyToken } from "@/utils/auth";
import { revokeSession, revokeAccountSessions } from "@/utils/sessionRegistry";
import OrgAdmin from "@/models/OrgAdmin";
import OrgEmployee from "@/models/OrgEmployee";

export async function POST(req: NextRequest) {
    const body = await req.json().catch(() => ({}));
    const session = await getVerifiedSession(req);
    const token = await getRequestSessionToken(req);
    const tabOnly = body.tabOnly === true && body.global === false;
    try {
        if (session && token) {
            if (tabOnly) await revokeSession(token);
            else await revokeAccountSessions(session.identifier, session.role);
            if (!tabOnly && session.role === "admin") await OrgAdmin.updateOne({ identifier: session.identifier }, { isOnline: false });
            if (!tabOnly && session.role === "employee") await OrgEmployee.updateOne({ identifier: session.identifier }, { isOnline: false });
        }
    } catch (error) {
        console.error("Session revocation failed", error);
        return NextResponse.json({ error: "Could not revoke session. Retry logout." }, { status: 503 });
    }
    const response = NextResponse.json({ success: true, message: "Logged out." });
    const cookieToken = req.cookies.get("session")?.value;
    const cookiePayload = cookieToken ? verifyToken(cookieToken) : null;
    // Only a verified tab identity can preserve another user's shared cookie.
    if (tabOnly && session && cookiePayload && (session.identifier !== cookiePayload.identifier || session.role !== cookiePayload.role)) return response;
    const secure = shouldSetSecureCookie(req);
    response.cookies.set("session", "", { httpOnly: true, secure, sameSite: "lax", path: "/", maxAge: 0 });
    response.cookies.set("userLoggedIn", "", { httpOnly: false, secure, sameSite: "lax", path: "/", maxAge: 0 });
    return response;
}
