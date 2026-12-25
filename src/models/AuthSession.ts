import mongoose, { Schema } from "mongoose";

const schema = new Schema({
    tokenHash: { type: String, required: true, unique: true },
    identifier: { type: String, required: true, index: true },
    role: { type: String, enum: ["user", "admin", "employee"], required: true },
    accountId: { type: String, required: true },
    expiresAt: { type: Date, required: true, expires: 0 },
}, { timestamps: true });
schema.index({ identifier: 1, role: 1 });
export default mongoose.models.AuthSession || mongoose.model("AuthSession", schema);
