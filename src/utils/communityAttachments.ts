import { HeadObjectCommand } from "@aws-sdk/client-s3";
import { getS3Bucket,getS3Client,isS3Configured,publicObjectUrl } from "@/utils/s3";
import { ownsUploadKey } from "@/utils/storageKeys";
export const MEDIA_TYPES=new Set(["image/png","image/jpeg","image/gif","image/webp","image/avif","video/mp4","video/webm","video/quicktime"]);
export function validInlineMedia(url:unknown,type:unknown):boolean {
    return typeof url==="string" && typeof type==="string" && MEDIA_TYPES.has(type) && url.length<=2_000_000 && url.startsWith("data:"+type+";base64,") && /^[A-Za-z0-9+/=]+$/.test(url.slice(url.indexOf(",")+1));
}
/** Only canonical uploaded objects with matching room and uploader metadata may be signed or deleted. */
export async function verifiedCommunityKey(url:unknown,room:string,senderPublicId:string,accountId?:string,type?:unknown):Promise<string|null> {
    if(!isS3Configured() || typeof url!=="string")return null;
    const prefix=room==="feedback"?"feedback":"community";
    const base=publicObjectUrl(prefix+"/");
    if(!url.startsWith(base))return null;
    const key=prefix+"/"+url.slice(base.length);
    if(!/^(community|feedback)\/v2-[a-f0-9]{64}\/[a-f0-9-]{36}-[a-zA-Z0-9._-]+$/.test(key) || publicObjectUrl(key)!==url)return null;
    try {
        const meta=await getS3Client().send(new HeadObjectCommand({Bucket:getS3Bucket(),Key:key}));
        if(meta.Metadata?.uploader!==senderPublicId || meta.Metadata?.roomslug!==room || !meta.Metadata?.accountid || !ownsUploadKey(key,prefix,meta.Metadata.accountid) || (accountId && meta.Metadata.accountid!==accountId) || !MEDIA_TYPES.has(meta.ContentType||"") || (type!==undefined && type!==meta.ContentType))return null;
        return key;
    } catch {return null;}
}
