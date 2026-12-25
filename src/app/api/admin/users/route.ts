import { wipeUserOwnedData } from "@/utils/userDataWipe";
import { revokeAccountSessions } from "@/utils/sessionRegistry";
import { NextRequest, NextResponse } from "next/server";
import connectDB from "@/utils/db";
import User from "@/models/User";
import ProfileData from "@/models/ProfileData";
import { getVerifiedSession } from "@/utils/auth";

// Admin auth check helper using secure sessions
async function checkAdminAuth(req: NextRequest, targetAdminId?: string) {
    const session = await getVerifiedSession(req);
    if (!session || session.role !== "admin") return false;

    // If a target adminId is provided (e.g. from query parameters or body), it must match the session identifier
    if (targetAdminId && targetAdminId.trim().toLowerCase() !== session.identifier.trim().toLowerCase()) {
        return false;
    }
    return true;
}

// POST — Verify an unverified user account
export async function POST(req: NextRequest) {
    try {
        await connectDB();
        const { identifier, adminId } = await req.json();

        if (!identifier || !adminId) {
            return NextResponse.json({ error: "identifier and adminId are required." }, { status: 400 });
        }

        // Verify requester is indeed the logged-in admin
        const authorized = await checkAdminAuth(req, adminId);
        if (!authorized) {
            return NextResponse.json({ error: "Unauthorized access." }, { status: 403 });
        }

        const user = await User.findOne({ identifier });
        if (!user) {
            return NextResponse.json({ error: "User not found." }, { status: 404 });
        }

        user.isVerified = true;
        await user.save();

        return NextResponse.json({
            success: true,
            message: `User account ${identifier} has been verified successfully.`
        });
    } catch (error: any) {
        console.error("Admin user verify error:", error);
        return NextResponse.json({ error: "Internal server error" }, { status: 500 });
    }
}

// DELETE — Delete a user account and their profile data
export async function DELETE(req: NextRequest) {
    try {
        await connectDB();
        const { searchParams } = new URL(req.url);
        const identifier = searchParams.get("identifier");
        const adminId = searchParams.get("adminId");

        if (!identifier || !adminId) {
            return NextResponse.json({ error: "identifier and adminId are required." }, { status: 400 });
        }

        // Verify requester is indeed the logged-in admin
        const authorized = await checkAdminAuth(req, adminId);
        if (!authorized) {
            return NextResponse.json({ error: "Unauthorized access." }, { status: 403 });
        }

        const deletedUser = await User.findOne({ identifier });
        if (!deletedUser) {
            return NextResponse.json({ error: "User not found." }, { status: 404 });
        }

        // Also delete profile details if they exist
        await wipeUserOwnedData(identifier,String(deletedUser._id));
        await revokeAccountSessions(identifier,"user");
        await User.deleteOne({_id:deletedUser._id});

        return NextResponse.json({
            success: true,
            message: `User account ${identifier} and all profile data deleted successfully.`
        });
    } catch (error: any) {
        console.error("Admin user delete error:", error);
        return NextResponse.json({ error: "Internal server error" }, { status: 500 });
    }
}
