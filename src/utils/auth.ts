import crypto from "crypto";
import { cookies, headers } from "next/headers";
import type { NextRequest } from "next/server";
import { getActiveSessionAccountId, registerSession } from "@/utils/sessionRegistry";
import type { AccountType } from "@/types/auth";

function getJwtSecret(): string {
    const secret = process.env.JWT_SECRET?.trim();
    if (!secret) {
        throw new Error(
            "JWT_SECRET is not set. Add a strong secret to your environment (see .env.example)."
        );
    }
    if (secret.length < 32) {
        throw new Error("JWT_SECRET must be at least 32 characters.");
    }
    return secret;
}

export interface SessionPayload {
    identifier: string;
    role: AccountType;
    isOrganization: boolean;
}

/**
 * Creates a signed JWT using native Node.js crypto (HMAC-SHA256).
 */
export function createToken(payload: SessionPayload, isPwa?: boolean): string {
    const JWT_SECRET = getJwtSecret();
    const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
    const duration = sessionDurationSeconds(isPwa, payload.role) * 1000;
    const data = Buffer.from(JSON.stringify({ ...payload, jti: crypto.randomUUID(), exp: Date.now() + duration })).toString("base64url");
    const signature = crypto.createHmac("sha256", JWT_SECRET).update(`${header}.${data}`).digest("base64url");
    return `${header}.${data}.${signature}`;
}

/**
 * Verifies a signed JWT and returns the payload if valid.
 */
export function verifyToken(token: string): SessionPayload | null {
    try {
        if (!token || typeof token !== "string") return null;
        let cleanToken = token.trim().replace(/^["']|["']$/g, "");
        if (cleanToken.includes("%")) {
            try { cleanToken = decodeURIComponent(cleanToken); } catch {}
        }

        const JWT_SECRET = getJwtSecret();
        const parts = cleanToken.split(".");
        if (parts.length !== 3) return null;
        const [header, data, signature] = parts;
        const expectedSignature = crypto.createHmac("sha256", JWT_SECRET).update(`${header}.${data}`).digest("base64url");
        const sigBuffer = Buffer.from(signature);
        const expectedBuffer = Buffer.from(expectedSignature);
        if (sigBuffer.length !== expectedBuffer.length || !crypto.timingSafeEqual(sigBuffer, expectedBuffer)) {
            return null;
        }

        const payload = JSON.parse(Buffer.from(data, "base64url").toString("utf8"));
        if (typeof payload.exp !== "number" || !Number.isFinite(payload.exp) || Date.now() >= payload.exp ||
            typeof payload.identifier !== "string" || !payload.identifier ||
            !["user", "admin", "employee"].includes(payload.role) ||
            payload.isOrganization !== (payload.role !== "user")) return null;
        return {
            identifier: payload.identifier,
            role: payload.role,
            isOrganization: !!payload.isOrganization,
        };
    } catch {
        return null;
    }
}

/**
 * Helper to determine whether the secure flag should be set for cookies.
 * Prevents dropping cookies on localhost or HTTP deployments.
 */
export function shouldSetSecureCookie(_req?: NextRequest | Request): boolean {
    return process.env.NODE_ENV === "production";
}

export function sessionDurationSeconds(isPwa?: boolean, role: AccountType = "user"): number {
    return role === "admin" ? 8 * 60 * 60 : isPwa === true ? 7 * 24 * 60 * 60 : 24 * 60 * 60;
}

/**
 * Sets the secure HttpOnly cookie containing the session token.
 */
export async function setSessionCookie(payload: SessionPayload, isPwa?: boolean, req?: NextRequest | Request) {
    const token = createToken(payload, isPwa);
    const durationSec = sessionDurationSeconds(isPwa, payload.role);
    await registerSession(token, payload, new Date(Date.now() + durationSec * 1000));
    const cookieStore = await cookies();
    const isSecure = shouldSetSecureCookie(req);
    cookieStore.set("session", token, {
        httpOnly: true,
        secure: isSecure,
        sameSite: "lax",
        path: "/",
        maxAge: durationSec
    });
    cookieStore.set("userLoggedIn", "true", {
        httpOnly: false,
        secure: isSecure,
        sameSite: "lax",
        path: "/",
        maxAge: durationSec
    });
    return token;
}

/**
 * Clears the session cookie.
 */
export async function clearSessionCookie(req?: NextRequest | Request) {
    try {
        const cookieStore = await cookies();
        const isSecure = shouldSetSecureCookie(req);
        cookieStore.set("session", "", {
            httpOnly: true,
            secure: isSecure,
            sameSite: "lax",
            path: "/",
            expires: new Date(0)
        });
        cookieStore.set("userLoggedIn", "", {
            httpOnly: false,
            secure: isSecure,
            sameSite: "lax",
            path: "/",
            expires: new Date(0)
        });
    } catch {
        // cookies() is only available within an active Next.js request context
    }
}

/**
 * Helper to verify requests inside Next.js route handlers.
 * Verifies tab-specific Authorization: Bearer <token> or x-session-token headers FIRST,
 * preventing a shared browser cookie from overriding an independent tab's session.
 * Falls back to HttpOnly session cookie only when no tab-scoped header is provided.
 */
export async function getRequestSessionToken(req?: NextRequest | Request): Promise<string | null> {
    let authHeader = req?.headers.get("authorization") || req?.headers.get("x-session-token");
    if (!authHeader) {
        try {
            const store = await headers();
            authHeader = store.get("authorization") || store.get("x-session-token");
        } catch {}
    }
    if (authHeader) return authHeader.replace(/^Bearer\s+/i, "").trim();
    const raw = req?.headers.get("cookie")?.match(/(?:^|;\s*)session=([^;]+)/)?.[1];
    if (raw) { try { return decodeURIComponent(raw); } catch { return null; } }
    if (req && "cookies" in req) {
        const value = (req as NextRequest).cookies.get("session")?.value;
        if (value) return value;
    }
    try { return (await cookies()).get("session")?.value || null; } catch { return null; }
}
export async function getVerifiedSession(req?: NextRequest | Request): Promise<(SessionPayload & { accountId: string }) | null> {
    try {
        const token = await getRequestSessionToken(req);
        if (!token) return null;
        const payload = verifyToken(token);
        if (!payload) return null;
        const accountId = await getActiveSessionAccountId(token, payload);
        return accountId ? { ...payload, accountId } : null;
    } catch { return null; }
}
