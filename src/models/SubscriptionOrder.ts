import mongoose, { Schema } from "mongoose";
const schema = new Schema({
    orderId: { type: String, required: true, unique: true },
    accountId: { type: String, required: true, index: true },
    plan: { type: String, enum: ["Pro Plan", "Elite Plan"], required: true },
    cycle: { type: String, enum: ["monthly", "yearly"], required: true },
    amount: { type: Number, required: true },
    currency: { type: String, required: true, default: "INR" },
    paymentId: String,
}, { timestamps: true });
export default mongoose.models.SubscriptionOrder || mongoose.model("SubscriptionOrder", schema);
