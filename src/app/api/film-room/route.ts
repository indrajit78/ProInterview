import { NextRequest, NextResponse } from "next/server";
import { generateWithFallback, parseJsonFromModel } from "@/utils/gemini";
import { getVerifiedSession } from "@/utils/auth";
import { isS3Configured, getJSON, uploadJSON, pingS3, getS3FilmRoomKey, deleteObject } from "@/utils/s3";

export interface FilmAnnotation {
    t: number;
    label: string;
    kind: "strength" | "gap" | "moment" | "tip";
    quote?: string;
    note: string;
    rewrite?: string;
    retakePrompt?: string;
}

export interface FilmRoomResult {
    title: string;
    overallTake: string;
    annotations: FilmAnnotation[];
    keyMoments: string[];
    practiceFocus: string[];
    retakePrompts?: string[];
    fallback?: boolean;
}

function fallbackFilm(transcript: string, summary?: string, scores?: any): FilmRoomResult {
    const lines = (transcript || "")
        .split(/\n+/)
        .map((l) => l.trim())
        .filter(Boolean);
    const candidateLines = lines.filter((l) => /^(YOU|CANDIDATE|USER):/i.test(l));
    const annotations: FilmAnnotation[] = [];

    candidateLines.slice(0, 6).forEach((line, i) => {
        const quote = line.replace(/^(YOU|CANDIDATE|USER):\s*/i, "").slice(0, 140);
        annotations.push({
            t: i * 45,
            label: i % 2 === 0 ? "Answer beat" : "Delivery note",
            kind: i % 3 === 0 ? "gap" : i % 3 === 1 ? "strength" : "tip",
            quote,
            note:
                i % 3 === 0
                    ? "Tighten structure — lead with the outcome, then cover 2 actions."
                    : i % 3 === 1
                      ? "Solid substance here — keep this as a reusable STAR bullet."
                      : "Pause briefly before diving in; it reads as more confident.",
            rewrite:
                i % 3 === 0
                    ? "Lead with the result in one sentence, then two actions and one metric."
                    : undefined,
            retakePrompt:
                i % 3 === 0
                    ? `Re-answer in 90 seconds (STAR): ${quote.slice(0, 80) || "your weakest behavioral moment"}`
                    : undefined,
        });
    });

    if (annotations.length === 0) {
        annotations.push(
            {
                t: 0,
                label: "Open strong",
                kind: "tip",
                note: "Start with a 15-second pitch of your background mapped to the role.",
            },
            {
                t: 60,
                label: "Depth check",
                kind: "moment",
                note: "When asked a technical question, state trade-offs before code details.",
            },
            {
                t: 120,
                label: "Close clean",
                kind: "strength",
                note: "End answers with impact metrics or what you would do differently.",
            }
        );
    }

    const tech = typeof scores?.technical === "number" ? scores.technical : scores?.technicalRating;
    const behavioral = typeof scores?.behavioral === "number" ? scores.behavioral : scores?.behavioralRating;
    const communication =
        typeof scores?.communication === "number" ? scores.communication : scores?.communicationRating;

    const practiceFocus: string[] = [];
    if (typeof tech === "number" && tech < 70) practiceFocus.push("Technical depth & edge cases");
    if (typeof behavioral === "number" && behavioral < 70) practiceFocus.push("STAR behavioral stories");
    if (typeof communication === "number" && communication < 70) practiceFocus.push("Concise delivery / filler control");
    if (practiceFocus.length === 0) practiceFocus.push("Polish one signature story", "System design trade-offs");

    return {
        title: "Film Room Replay",
        overallTake:
            summary?.slice(0, 280) ||
            "Rewatch your answers like game film — mark strengths, cut fluff, and drill the weakest moments.",
        annotations,
        keyMoments: annotations.slice(0, 3).map((a) => a.label),
        practiceFocus: practiceFocus.slice(0, 4),
        retakePrompts: annotations
            .map((a) => a.retakePrompt)
            .filter((p): p is string => Boolean(p))
            .slice(0, 3),
        fallback: true,
    };
}

export async function GET(req: NextRequest) {
    try {
        const session = await getVerifiedSession(req);
        if (!session) {
            return NextResponse.json({ error: "Unauthorized access: Please sign in." }, { status: 401 });
        }

        const { searchParams } = new URL(req.url);
        const timestampStr = searchParams.get("timestamp");
        if (!timestampStr) {
            return NextResponse.json({ error: "Missing timestamp parameter" }, { status: 400 });
        }

        const timestamp = Number(timestampStr);
        if (!Number.isFinite(timestamp)) {
            return NextResponse.json({ error: "Invalid timestamp parameter" }, { status: 400 });
        }

        if (isS3Configured()) {
            const ping = await pingS3();
            if (ping.ok) {
                const key = getS3FilmRoomKey(session.accountId, timestamp);
                try {
                    const cached = await getJSON<any>(key);
                    if (cached) {
                        return NextResponse.json(cached);
                    }
                } catch (err: any) {
                    if (err.name !== "NoSuchKey" && err.$metadata?.httpStatusCode !== 404) {
                        console.error("Failed to fetch S3 cached film-room:", err);
                    }
                }
            }
        }

        return NextResponse.json({ error: "Film room report not cached" }, { status: 404 });
    } catch (error: any) {
        console.error("GET /api/film-room error:", error);
        return NextResponse.json({ error: error.message || "Failed to fetch film room cache" }, { status: 500 });
    }
}

export async function POST(req: NextRequest) {
    try {
        const session = await getVerifiedSession(req);
        if (!session) {
            return NextResponse.json({ error: "Unauthorized access: Please sign in." }, { status: 401 });
        }

        const body = await req.json();
        const transcript = typeof body.transcript === "string" ? body.transcript : "";
        const summary = typeof body.summary === "string" ? body.summary : "";
        const scores = body.scores || {};
        const timestamp = typeof body.timestamp === "number" ? body.timestamp : null;

        if (!transcript.trim()) {
            return NextResponse.json({ error: "transcript is required" }, { status: 400 });
        }
        const prompt = `You are an interview film-room coach. Annotate this mock interview like sports game film.

Transcript:
"""
${transcript.slice(0, 14000)}
"""

Prior summary (may be empty):
"""
${(summary || "").slice(0, 2000)}
"""

Scores (may be partial): ${JSON.stringify(scores)}

Return ONLY valid JSON (no markdown fences):
{
  "title": "short title for this replay",
  "overallTake": "2-3 sentence coaching takeaway",
  "annotations": [
    {
      "t": 0,
      "label": "short label",
      "kind": "strength" | "gap" | "moment" | "tip",
      "quote": "optional short quote from candidate",
      "note": "specific coaching note",
      "rewrite": "optional improved answer the candidate could have said (required for gap)",
      "retakePrompt": "optional single question to re-answer in a focused rematch"
    }
  ],
  "keyMoments": ["3-5 short strings"],
  "practiceFocus": ["2-4 drill topics"],
  "retakePrompts": ["1-3 standalone retake questions"]
}

Rules:
- Produce 5-10 annotations spaced across the conversation (t = approx seconds from start).
- Be specific to this transcript — quote real moments when possible.
- Prefer actionable notes over generic praise.
- For every "gap" annotation, include rewrite + retakePrompt.`;

        let parsed: any;
        try {
            const rawText = await generateWithFallback(prompt, {
                generationConfig: { temperature: 0.35 },
            });
            parsed = parseJsonFromModel(rawText);
        } catch (retryErr: any) {
            console.warn("Film-room Gemini failed; using fallback.", retryErr?.message || retryErr);
            const fallback = fallbackFilm(transcript, summary, scores);
            if (timestamp && isS3Configured()) {
                try {
                    const key = getS3FilmRoomKey(session.accountId, timestamp);
                    await uploadJSON(key, fallback);
                } catch (err) {
                    console.error("Failed saving S3 fallback film:", err);
                }
            }
            return NextResponse.json(fallback);
        }

        // parsed already loaded via parseJsonFromModel
        try {
            const annotations: FilmAnnotation[] = Array.isArray(parsed.annotations)
                ? parsed.annotations.map((a: any, i: number) => ({
                      t: typeof a.t === "number" ? a.t : i * 40,
                      label: String(a.label || `Beat ${i + 1}`),
                      kind: ["strength", "gap", "moment", "tip"].includes(a.kind) ? a.kind : "moment",
                      quote: a.quote ? String(a.quote).slice(0, 200) : undefined,
                      note: String(a.note || ""),
                      rewrite: a.rewrite ? String(a.rewrite).slice(0, 500) : undefined,
                      retakePrompt: a.retakePrompt ? String(a.retakePrompt).slice(0, 300) : undefined,
                  }))
                : [];

            if (annotations.length === 0) {
                const fallback = fallbackFilm(transcript, summary, scores);
                if (timestamp && isS3Configured()) {
                    try {
                        const key = getS3FilmRoomKey(session.accountId, timestamp);
                        await uploadJSON(key, fallback);
                    } catch (err) {
                        console.error("Failed saving S3 fallback film:", err);
                    }
                }
                return NextResponse.json(fallback);
            }

            const retakePrompts = Array.isArray(parsed.retakePrompts)
                ? parsed.retakePrompts.map(String).slice(0, 4)
                : annotations.map((a) => a.retakePrompt).filter(Boolean).slice(0, 4);

            const finalResult: FilmRoomResult = {
                title: String(parsed.title || "Film Room Replay"),
                overallTake: String(parsed.overallTake || summary || ""),
                annotations,
                keyMoments: Array.isArray(parsed.keyMoments)
                    ? parsed.keyMoments.map(String).slice(0, 6)
                    : [],
                practiceFocus: Array.isArray(parsed.practiceFocus)
                    ? parsed.practiceFocus.map(String).slice(0, 4)
                    : [],
                retakePrompts,
            };

            if (timestamp && isS3Configured()) {
                try {
                    const key = getS3FilmRoomKey(session.accountId, timestamp);
                    await uploadJSON(key, finalResult);
                } catch (err) {
                    console.error("Failed saving S3 generated film:", err);
                }
            }

            return NextResponse.json(finalResult);
        } catch (parseErr) {
            console.error("Film-room JSON parse failed:", parseErr);
            const fallback = fallbackFilm(transcript, summary, scores);
            if (timestamp && isS3Configured()) {
                try {
                    const key = getS3FilmRoomKey(session.accountId, timestamp);
                    await uploadJSON(key, fallback);
                } catch (err) {
                    console.error("Failed saving S3 fallback film:", err);
                }
            }
            return NextResponse.json(fallback);
        }
    } catch (error: any) {
        console.error("Film-room error:", error);
        return NextResponse.json({ error: error.message || "Failed to build film room" }, { status: 500 });
    }
}

export async function DELETE(req: NextRequest) {
    try {
        const session = await getVerifiedSession(req);
        if (!session) {
            return NextResponse.json({ error: "Unauthorized access: Please sign in." }, { status: 401 });
        }

        const { searchParams } = new URL(req.url);
        const timestampStr = searchParams.get("timestamp");
        if (!timestampStr) {
            return NextResponse.json({ error: "Missing timestamp parameter" }, { status: 400 });
        }

        const timestamp = Number(timestampStr);
        if (!Number.isFinite(timestamp)) {
            return NextResponse.json({ error: "Invalid timestamp parameter" }, { status: 400 });
        }

        if (isS3Configured()) {
            const key = getS3FilmRoomKey(session.accountId, timestamp);
            try {
                await deleteObject(key);
            } catch (err: any) {
                if (err.name !== "NoSuchKey" && err.$metadata?.httpStatusCode !== 404) {
                    console.error("Failed to delete S3 film-room object:", err);
                }
            }
        }

        return NextResponse.json({ ok: true, message: "Film room data deleted successfully." });
    } catch (error: any) {
        console.error("DELETE /api/film-room error:", error);
        return NextResponse.json({ error: error.message || "Failed to delete film room data" }, { status: 500 });
    }
}
