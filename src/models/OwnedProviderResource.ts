import mongoose, { Schema } from "mongoose";
const schema=new Schema({kind:{type:String,enum:["tavus","research"],required:true},resourceId:{type:String,required:true},accountId:{type:String,required:true,index:true}},{timestamps:true});
schema.index({kind:1,resourceId:1},{unique:true});
export default mongoose.models.OwnedProviderResource || mongoose.model("OwnedProviderResource",schema);
