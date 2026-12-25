import mongoose, { Schema } from "mongoose";
const schema = new Schema({_id:String,count:{type:Number,default:0},expiresAt:{type:Date,required:true,index:{expires:0}}},{versionKey:false});
export default mongoose.models.RateLimitBucket || mongoose.model("RateLimitBucket",schema);
