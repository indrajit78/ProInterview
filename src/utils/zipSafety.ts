import type JSZip from "jszip";
export function assertArchiveSize(zip: JSZip) {
    if (Object.keys(zip.files).length > 250) throw new Error("Too many archive entries");
}
export async function readArchiveEntry(entry: JSZip.JSZipObject, maxBytes = 1_000_000): Promise<string> {
    return new Promise((resolve,reject) => {
        const stream = (entry as unknown as { internalStream(type: string): JSZip.JSZipObject extends never ? never : any }).internalStream("uint8array");
        const chunks:Buffer[]=[]; let size=0;
        stream.on("data",(chunk:Uint8Array)=>{
            size+=chunk.byteLength;
            if(size>maxBytes){stream.pause(); reject(new Error("Archive entry too large")); return;}
            chunks.push(Buffer.from(chunk));
        }).on("error",reject).on("end",()=>resolve(Buffer.concat(chunks).toString("utf8"))).resume();
    });
}
