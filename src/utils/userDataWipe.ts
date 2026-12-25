import { SavedResumeModel } from "@/models/SavedResume";
import Resource from "@/models/OwnedProviderResource";
import { ownerStorageSegment } from "@/utils/storageKeys";
import connectDB from "@/utils/db";
import User from "@/models/User";
import OrgAdmin from "@/models/OrgAdmin";
import OrgEmployee from "@/models/OrgEmployee";
import ProfileData from "@/models/ProfileData";
import CloudSession from "@/models/CloudSession";
import Scorecard from "@/models/Scorecard";
import Roadmap from "@/models/Roadmap";
import JobApplication from "@/models/JobApplication";
import Notification from "@/models/Notification";
import CoachBooking from "@/models/CoachBooking";
import CommunityMessage from "@/models/CommunityMessage";
import Feedback from "@/models/Feedback";
import SyntheticFile from "@/models/SyntheticFile";
import SyntheticFolder from "@/models/SyntheticFolder";
import Todo from "@/models/Todo";
import {
    isS3Configured,
    pingS3,
    deleteObject,
    deleteS3ObjectsBulk,
    listS3Objects,
    getS3ProfileKey,
    getLegacyS3ProfileKey,
    getS3ResumesKey,
    getLegacyS3ResumesKey,
    getS3SessionsKey,
    getLegacyS3SessionsKey,
    getS3PrepPacksKey,
    getS3ScorecardKey,
} from "@/utils/s3";
import { redactLogIdentifier } from "@/utils/pii";

async function deleteS3Prefix(prefix: string): Promise<void> {
    const { contents } = await listS3Objects(prefix);
    if (contents.length) await deleteS3ObjectsBulk(contents);
}

/**
 * Removes user-owned Mongo + S3 artifacts. Does not delete the account document itself.
 */
export async function wipeUserOwnedData(identifier: string, accountId: string): Promise<void> {
    await connectDB();

    if (isS3Configured()) {
        if (!(await pingS3()).ok) throw new Error("Storage unavailable; deletion must be retried");
        const safe = ownerStorageSegment(accountId);
        const prefixes = ["profiles","profile_details","resumes","resume_builder_resumes","interview_history_and_performance_records","sessions","prep-packs","uploads","profile-photos","synthetic","job_applications","community","feedback"];
        for (const prefix of prefixes) await deleteS3Prefix(prefix + "/" + safe + "/");
        const exactKeys = [getS3ProfileKey(accountId),getLegacyS3ProfileKey(accountId),getS3ResumesKey(accountId),getLegacyS3ResumesKey(accountId),getS3SessionsKey(accountId),getLegacyS3SessionsKey(accountId),getS3PrepPacksKey(accountId)];
        await Promise.all(exactKeys.map(key=>deleteObject(key)));
        const scorecards=await Scorecard.find({ownerIdentifier:identifier}).select("shareId").lean();
        for(const scorecard of scorecards) await deleteObject(getS3ScorecardKey(scorecard.shareId));
        const synthetic = await SyntheticFile.find({userId:identifier}).select("_id s3Key").lean();
        for (const file of synthetic) {
            const key = "synthetic/" + identifier + "/" + String(file._id) + ".json";
            if (file.s3Key === key) await deleteObject(key);
        }
    }
    await Promise.all([
        ProfileData.deleteMany({identifier}), CloudSession.deleteMany({identifier}),
        SavedResumeModel.deleteMany({identifier}), Resource.deleteMany({accountId}), Scorecard.deleteMany({ownerIdentifier:identifier}),
        Roadmap.deleteMany({userIdentifier:identifier}), JobApplication.deleteMany({identifier}),
        Notification.deleteMany({userIdentifier:identifier}), CommunityMessage.deleteMany({senderId:identifier}),
        Feedback.deleteMany({userIdentifier:identifier}), SyntheticFile.deleteMany({userId:identifier}),
        SyntheticFolder.deleteMany({userId:identifier}), Todo.deleteMany({userIdentifier:identifier}),
    ]);
    // Payment records are retained for refund/reconciliation; they are not profile data.

}

export async function deleteAccountRecord(
    identifier: string,
    accountType: string
): Promise<void> {
    await connectDB();
    if (accountType === "admin") {
        // Remove each employee’s data before removing the account record.
        const employees=await OrgEmployee.find({adminId:identifier}).select("_id identifier").lean();
        for (const employee of employees) {
            await wipeUserOwnedData(employee.identifier,String(employee._id));
            const {revokeAccountSessions}=await import("@/utils/sessionRegistry");
            await revokeAccountSessions(employee.identifier,"employee");
            await OrgEmployee.deleteOne({_id:employee._id,adminId:identifier});
        }
        await OrgAdmin.findOneAndDelete({ identifier });
        return;
    }
    if (accountType === "employee") {
        await OrgEmployee.findOneAndDelete({ identifier });
        return;
    }
    await User.findOneAndDelete({ identifier });
}
