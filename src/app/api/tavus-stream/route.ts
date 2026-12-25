import { NextRequest, NextResponse } from "next/server";
import { getVerifiedSession } from "@/utils/auth";

import Resource from "@/models/OwnedProviderResource";
import { enforceRateLimit } from "@/utils/http";

async function endTavusConversation(apiKey: string, conversationId: string) {
    const response=await fetch("https://tavusapi.com/v2/conversations/"+encodeURIComponent(conversationId)+"/end", {method:"POST",headers:{"x-api-key":apiKey},signal:AbortSignal.timeout(10000)});
    if (!response.ok) throw new Error("Unable to end conversation");
}

export const ALLOWED_TAVUS_REPLICAS = [
    "r67d1c9cac37", // Alex - Senior Tech Lead
    "r9d30b0e55ac", // Luna - Engineering Director
    "re6220ec0195", // Marcus - Principal Architect
] as const;

export async function POST(req: NextRequest) {
    try {
        const session = await getVerifiedSession(req);
        if (!session) {
            return NextResponse.json({ error: "Unauthorized access: Please sign in." }, { status: 401 });
        }

        const body = await req.json().catch(() => ({}));
        const { action = "create", conversation_id } = body;
        
        const apiKey = process.env.TAVUS_API_KEY;
        if (!apiKey || apiKey === "dummy") {
            return NextResponse.json(
                { error: "Tavus API key is missing. Please configure TAVUS_API_KEY in your .env file." },
                { status: 400 }
            );
        }

        if (action === "end") {
            if (typeof conversation_id !== "string" || !await Resource.exists({kind:"tavus",resourceId:conversation_id,accountId:session.accountId})) return NextResponse.json({error:"Conversation not found"},{status:404});
            await endTavusConversation(apiKey, conversation_id);
            await Resource.deleteOne({kind:"tavus",resourceId:conversation_id,accountId:session.accountId});
            return NextResponse.json({ success: true });
        }

        if (action === "create") {
            const blocked=await enforceRateLimit("tavus-create:"+session.accountId,{limit:5,windowMs:3600000},"avatar sessions");
            if(blocked)return blocked;
            
            const requestedReplica = body.replica_id || body.face_id;
            let faceId: string;

            if (requestedReplica && ALLOWED_TAVUS_REPLICAS.includes(requestedReplica as any)) {
                faceId = requestedReplica;
                console.log(`Using client-selected whitelisted replica: ${faceId}`);
            } else if (process.env.TAVUS_FACE_ID && ALLOWED_TAVUS_REPLICAS.includes(process.env.TAVUS_FACE_ID as any)) {
                faceId = process.env.TAVUS_FACE_ID;
                console.log(`Using .env configured whitelisted replica: ${faceId}`);
            } else {
                faceId = ALLOWED_TAVUS_REPLICAS[0];
                console.log(`Using default whitelisted replica: ${faceId}`);
            }

            let palId = process.env.TAVUS_PAL_ID;

            if (!palId) {
                console.log("TAVUS_PAL_ID not set, dynamically creating an Expressive Echo PAL...");
                const createPalRes = await fetch("https://tavusapi.com/v2/pals", {
                    method: "POST",
                    headers: {
                        "Content-Type": "application/json",
                        "x-api-key": apiKey,
                    },
                    body: JSON.stringify({
                        pal_name: "ProInterview Echo PAL",
                        default_replica_id: faceId,
                        pipeline_mode: "echo"
                    })
                });

                if (createPalRes.ok) {
                    const palData = await createPalRes.json();
                    palId = palData.pal_id;
                    console.log(`Successfully created Expressive Echo PAL with ID: ${palId}`);
                } else {
                    const errText = await createPalRes.text();
                    console.warn(`Failed to dynamically create Tavus PAL: ${createPalRes.status} - ${errText}`);
                }
            }

            const payload: Record<string, any> = {
                replica_id: faceId,
                conversation_name: "ProInterview Live Session",
                conversational_context: "You are an executive technical interviewer conducting a mock interview. Expressively engage with the candidate using natural hand gestures, open hand movements when asking questions, head nods to show active listening, and warm, dynamic eye contact while speaking."
            };
            if (palId) {
                payload.pal_id = palId;
            }

            let res = await fetch("https://tavusapi.com/v2/conversations", {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    "x-api-key": apiKey,
                },
                body: JSON.stringify(payload)
            });

            if (!res.ok) return NextResponse.json({error:"Avatar service unavailable or capacity reached"},{status:503});
            const data = await res.json();
            if(typeof data.conversation_id !== "string") throw new Error("Missing conversation ID");
            try { await Resource.create({kind:"tavus",resourceId:data.conversation_id,accountId:session.accountId}); } catch(error) { await endTavusConversation(apiKey,data.conversation_id).catch(()=>{}); throw error; }
            console.log("Tavus Stream: Session created successfully with conversation ID:", data.conversation_id);
            return NextResponse.json({
                conversation_url: data.conversation_url,
                conversation_id: data.conversation_id
            });
        } else {
            return NextResponse.json({ error: "Invalid action type." }, { status: 400 });
        }

    } catch (err: any) {
        console.error("Error in /api/tavus-stream:", err);
        return NextResponse.json(
            { error: "An error occurred while communicating with the Tavus Stream API." },
            { status: 500 }
        );
    }
}
