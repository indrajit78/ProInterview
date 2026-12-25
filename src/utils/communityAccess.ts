import connectDB from "@/utils/db";
import CommunityRoom from "@/models/CommunityRoom";
import { DEFAULT_COMMUNITY_CHANNELS, isDefaultChannelSlug, isDmSlug } from "@/utils/community";
import { memCanAccessRoom, memSeedChannels } from "@/utils/communityStore";
import { isS3Configured, s3GetRooms } from "@/utils/s3Community";
export async function assertRoomAccess(roomSlug: string, identifier: string): Promise<
    | { ok: true; source: "s3" | "mongo" | "memory"; roomType: "channel" | "dm" }
    | { ok: false; status: number; error: string }
> {
    const cleanId = identifier.toLowerCase();

    // 1. AWS S3 Access Check
    if (isS3Configured()) {
        try {
            const s3Rooms = await s3GetRooms();
            const room = s3Rooms.find((r) => r.slug === roomSlug);
            if (!room) {
                if (isDefaultChannelSlug(roomSlug)) {
                    return { ok: true, source: "s3", roomType: "channel" };
                }
                return { ok: false, status: 404, error: "Room not found." };
            }
            if (room.type === "dm") {
                const members = (room.members || []).map((m) => m.toLowerCase());
                if (!members.includes(cleanId)) {
                    return { ok: false, status: 403, error: "Not a member of this DM." };
                }
            }
            return { ok: true, source: "s3", roomType: room.type };
        } catch (err) {
            console.error("S3 assertRoomAccess failed, falling back:", err);
        }
    }

    // 2. MongoDB Fallback
    try {
        await connectDB();
        const room = await CommunityRoom.findOne({ slug: roomSlug }).lean();
        if (!room) {
            if (isDefaultChannelSlug(roomSlug)) {
                return { ok: true, source: "mongo", roomType: "channel" };
            }
            return { ok: false, status: 404, error: "Room not found." };
        }
        if (room.type === "dm") {
            const members = (room.members || []).map((m) => m.toLowerCase());
            if (!members.includes(cleanId)) {
                return { ok: false, status: 403, error: "Not a member of this DM." };
            }
        }
        return { ok: true, source: "mongo", roomType: room.type };
    } catch {
        if (process.env.NODE_ENV === "production" && isDmSlug(roomSlug)) return {ok:false,status:503,error:"Direct messages temporarily unavailable"};
        memSeedChannels([...DEFAULT_COMMUNITY_CHANNELS]);
        if (!memCanAccessRoom(roomSlug, identifier)) {
            if (isDmSlug(roomSlug)) {
                return {
                    ok: false,
                    status: 503,
                    error: "Direct messages unavailable while the database is down.",
                };
            }
            return { ok: false, status: 404, error: "Room not found." };
        }
        return {
            ok: true,
            source: "memory",
            roomType: isDmSlug(roomSlug) ? "dm" : "channel",
        };
    }
}

