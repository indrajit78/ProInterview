import mongoose, { Schema, Document, Model } from "mongoose";

export interface IUser extends Document {
    identifier: string; // email or phone number
    password?: string;
    displayName: string;
    type: "email" | "phone";
    subscriptionPlan: string;
    billingCycle: "monthly" | "yearly" | null;
    subscriptionStartedAt?: Date | null;
    subscriptionExpiresAt?: Date | null;
    isVerified: boolean;
    createdAt: Date;
    updatedAt: Date;
    appliedSubscriptionOrders?: string[];
    otpPurpose?: "login" | "register" | "forgot-password";
    otpCode?: string;
    otpExpires?: Date;
}

const UserSchema: Schema<IUser> = new Schema(
    {
        identifier: { type: String, required: true, unique: true, index: true },
        password: { type: String },
        displayName: { type: String, required: true },
        type: { type: String, enum: ["email", "phone"], required: true },
        subscriptionPlan: { type: String, default: "Free Tier" },
        billingCycle: { type: String, enum: ["monthly", "yearly", null], default: null },
        subscriptionStartedAt: { type: Date, default: null },
        subscriptionExpiresAt: { type: Date, default: null },
        isVerified: { type: Boolean, default: false },
        appliedSubscriptionOrders: { type: [String], default: [] },
        otpPurpose: { type: String, enum: ["login", "register", "forgot-password"] },
        otpCode: { type: String },
        otpExpires: { type: Date },
    },
    {
        timestamps: true,
        collection: "user"
    }
);

const User: Model<IUser> = mongoose.models.User || mongoose.model<IUser>("User", UserSchema);

export default User;
