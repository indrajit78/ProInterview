import { createHash, randomUUID } from "node:crypto";
/** Account IDs, not email addresses or lossy sanitized strings, form the storage namespace. */
export function ownerStorageSegment(accountId: string): string {
    if (!accountId) throw new Error("Account ID required");
    return "v2-" + createHash("sha256").update(accountId).digest("hex");
}
export function uniqueUploadKey(prefix: string, accountId: string, filename: string): string {
    const name = filename.replace(/[^a-zA-Z0-9._-]+/g, "_").slice(0, 120) || "file";
    return prefix + "/" + ownerStorageSegment(accountId) + "/" + randomUUID() + "-" + name;
}
export function ownsUploadKey(key: string, prefix: string, accountId: string): boolean {
    const parent = prefix + "/" + ownerStorageSegment(accountId) + "/";
    return key.startsWith(parent) && /^[a-f0-9-]{36}-[a-zA-Z0-9._-]+$/.test(key.slice(parent.length));
}
