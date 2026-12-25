import { assertRoomAccess } from "@/utils/communityAccess";
import { memToggleLike } from "@/utils/communityStore";
import CommunityMessage from "@/models/CommunityMessage";
import mongoose from "mongoose";
import { NextRequest, NextResponse } from "next/server";
import { getVerifiedSession } from "@/utils/auth";
import { presencePublicId } from "@/utils/community";
import { isS3Configured, s3LikeMessage } from "@/utils/s3Community";

export async function POST(req: NextRequest) {
    try {
        const session = await getVerifiedSession(req);
        if (!session) {
            return NextResponse.json({ error: "Sign in to like messages." }, { status: 401 });
        }

        const { roomSlug, messageId } = await req.json();
        if (!roomSlug || !messageId) {
            return NextResponse.json({ error: "roomSlug and messageId are required" }, { status: 400 });
        }

        if(typeof roomSlug!=="string" || typeof messageId!=="string") return NextResponse.json({error:"Invalid message"},{status:400});
        const access=await assertRoomAccess(roomSlug,session.identifier);
        if(!access.ok)return NextResponse.json({error:access.error},{status:access.status});
        const user=presencePublicId(session.identifier);
        let success=false;
        if(access.source==="s3")success=await s3LikeMessage(roomSlug,messageId,user);
        else if(access.source==="memory")success=memToggleLike(roomSlug,messageId,user);
        else if(mongoose.isValidObjectId(messageId)){
            const updated=await CommunityMessage.findOneAndUpdate({_id:messageId,roomSlug},[{$set:{likes:{$cond:[{$in:[user,{$ifNull:["$likes",[]]}]},{$setDifference:[{$ifNull:["$likes",[]]},[user]]},{$concatArrays:[{$ifNull:["$likes",[]]},[user]]}]}}}],{updatePipeline:true});
            success=!!updated;
        }
        return NextResponse.json(success?{success:true}:{error:"Message not found"},{status:success?200:404});
    } catch (error: unknown) {
        const message = "Failed to toggle message like";
        return NextResponse.json({ error: message }, { status: 500 });
    }
}
