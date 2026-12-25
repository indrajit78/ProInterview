import { verifiedCommunityKey } from "@/utils/communityAttachments";
import { presencePublicId } from "@/utils/community";
import { NextRequest, NextResponse } from "next/server";
import { isS3Configured, deleteObject, uploadJSON } from "@/utils/s3";
import connectDB from "@/utils/db";
import CommunityMessage from "@/models/CommunityMessage";
import { s3GetMessages } from "@/utils/s3Community";
import { DEFAULT_COMMUNITY_CHANNELS } from "@/utils/community";
import { isCronAuthorized } from "@/utils/cronAuth";
import { jsonError } from "@/utils/http";

export async function POST(req: NextRequest) {
    try {
        if (!isCronAuthorized(req)) {
            return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
        }

        const now = Date.now();
        const rooms = ["feedback", ...DEFAULT_COMMUNITY_CHANNELS.map(c => c.slug)];
        const report: Record<string, number> = {};

        for (const roomSlug of rooms) {
            const limitHours = roomSlug === "general" ? 24 : 48;
            const limitMs = limitHours * 60 * 60 * 1000;
            let prunedCount = 0;

            // 1. S3 cleanup
            if (isS3Configured()) {
                const rawMessages = await s3GetMessages(roomSlug);
                let changed = false;
                for (const m of rawMessages) {
                    if (m.attachmentUrl && now - Date.parse(m.createdAt) > limitMs) {
                        const key = await verifiedCommunityKey(m.attachmentUrl, roomSlug, presencePublicId(m.senderId));
                        if (key) await deleteObject(key);
                        m.attachmentUrl = undefined;
                        m.attachmentType = undefined;
                        changed = true;
                        prunedCount++;
                    }
                }
                if (changed) {
                    const key = `community/messages/${roomSlug}.json`;
                    await uploadJSON(key, rawMessages);
                }
            }

            // 2. MongoDB cleanup
            try {
                await connectDB();
                const expiredDate = new Date(now - limitMs);
                const expiredMsgs = await CommunityMessage.find({
                    roomSlug,
                    attachmentUrl: { $ne: null },
                    createdAt: { $lt: expiredDate },
                }).lean();

                if (expiredMsgs.length > 0) {
                    for (const m of expiredMsgs) {
                        if (m.attachmentUrl) {
                            const key = await verifiedCommunityKey(m.attachmentUrl, roomSlug, presencePublicId(m.senderId));
                        if (key) await deleteObject(key);
                        }
                        prunedCount++;
                    }
                    await CommunityMessage.updateMany(
                        {
                            roomSlug,
                            attachmentUrl: { $ne: null },
                            createdAt: { $lt: expiredDate },
                        },
                        {
                            $unset: { attachmentUrl: "", attachmentType: "" },
                        }
                    );
                }
            } catch (mongoErr) {
                console.error("MongoDB cleanup failed:", mongoErr);
            }

            report[roomSlug] = prunedCount;
        }

        return NextResponse.json({ success: true, report });
    } catch (error: unknown) {
        console.error("Cleanup cron failed:", error);
        return jsonError(error, 500, "Failed to run cleanup");
    }
}
