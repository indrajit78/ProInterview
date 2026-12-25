import crypto from "node:crypto";
import connectDB from "@/utils/db";
import AuthSession from "@/models/AuthSession";
import User from "@/models/User";
import OrgAdmin from "@/models/OrgAdmin";
import OrgEmployee from "@/models/OrgEmployee";
import type { SessionPayload } from "@/utils/auth";

function hashToken(token: string) {
    return crypto.createHash("sha256").update(token).digest("hex");
}
const accounts = { user: User, admin: OrgAdmin, employee: OrgEmployee };

async function accountFor(payload: SessionPayload) {
    const model = accounts[payload.role as keyof typeof accounts];
    if (!model) return null;
    const account = await (model as typeof User).findOne({ identifier: payload.identifier, isVerified: true }).select("_id").lean();
    if (!account) return null;
    // Legacy data collections use an identifier as the principal. Refuse ambiguous
    // verified identities until an owner can safely reconcile them.
    for (const [role, other] of Object.entries(accounts)) {
        const duplicate = await (other as typeof User).exists({
            identifier: payload.identifier, isVerified: true,
            ...(role === payload.role ? { _id: { $ne: account._id } } : {}),
        }).collation({ locale: "en", strength: 2 });
        if (duplicate) return null;
    }
    return account;
}

export async function registerSession(token: string, payload: SessionPayload, expiresAt: Date) {
    await connectDB();
    const account = await accountFor(payload);
    if (!account) throw new Error("Verified account required");
    await AuthSession.create({ tokenHash: hashToken(token), identifier: payload.identifier, role: payload.role, accountId: String(account._id), expiresAt });
}

export async function getActiveSessionAccountId(token: string, payload: SessionPayload): Promise<string | null> {
    await connectDB();
    const record = await AuthSession.findOne({ tokenHash: hashToken(token), identifier: payload.identifier, role: payload.role, expiresAt: { $gt: new Date() } }).lean();
    if (!record) return null;
    const account = await accountFor(payload);
    return account && String(account._id) === String(record.accountId) ? String(account._id) : null;
}

export async function revokeSession(token: string) {
    await connectDB();
    await AuthSession.deleteOne({ tokenHash: hashToken(token) });
}
export async function revokeAccountSessions(identifier: string, role: SessionPayload["role"]) {
    await connectDB();
    await AuthSession.deleteMany({ identifier, role });
}
