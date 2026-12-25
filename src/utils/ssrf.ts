import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";
import http from "node:http";
import https from "node:https";

const blocked = new BlockList();
for (const [ip, bits] of [["0.0.0.0",8],["10.0.0.0",8],["100.64.0.0",10],["127.0.0.0",8],["169.254.0.0",16],["172.16.0.0",12],["192.0.0.0",24],["192.0.2.0",24],["192.168.0.0",16],["198.18.0.0",15],["198.51.100.0",24],["203.0.113.0",24],["224.0.0.0",3]] as const) blocked.addSubnet(ip,bits,"ipv4");
const global6 = new BlockList();
global6.addSubnet("2000::",3,"ipv6");
for (const [ip,bits] of [["2001::",23],["2001:db8::",32],["2002::",16],["3fff::",20]] as const) blocked.addSubnet(ip,bits,"ipv6");
export function isPublicAddress(address: string): boolean {
    const family = isIP(address);
    return family === 4 ? !blocked.check(address,"ipv4") : family === 6 && global6.check(address,"ipv6") && !blocked.check(address,"ipv6");
}
async function resolvePublic(url: URL) {
    if (!["http:","https:"].includes(url.protocol) || url.username || url.password || url.port) throw new Error("Unsafe URL");
    const hostname = url.hostname.replace(/^\[|\]$/g,"");
    const family = isIP(hostname);
    const addresses = family ? [{address:hostname,family}] : await lookup(hostname,{all:true,verbatim:true});
    if (!addresses.length || addresses.some(a => !isPublicAddress(a.address))) throw new Error("Unsafe destination");
    return addresses.find(a => a.family === 4) || addresses[0];
}
export async function isSafeUrl(value: string): Promise<boolean> {
    try { await resolvePublic(new URL(value)); return true; } catch { return false; }
}
/** Revalidate each redirect and pin the actual socket to the checked DNS result. */
export async function safeFetchText(value: string, options: {headers?: Record<string,string>; signal?: AbortSignal} = {}) {
    let url = new URL(value);
    const signal = options.signal ? AbortSignal.any([options.signal,AbortSignal.timeout(12000)]) : AbortSignal.timeout(12000);
    for (let hop=0; hop<=3; hop++) {
        const address = await resolvePublic(url);
        const result = await new Promise<{status:number; location?:string; body:string}>((resolve,reject) => {
            const request = (url.protocol === "https:" ? https : http).request(url,{
                agent:false, signal, headers:{...options.headers,"Accept-Encoding":"identity"},
                lookup: (_host, opts, callback) => {
                    if (typeof opts === "object" && opts.all) (callback as any)(null,[address]);
                    else callback(null,address.address,address.family);
                },
            },response => {
                const status = response.statusCode || 502;
                if (status >=300 && status <400 && response.headers.location) {
                    response.destroy(); resolve({status,location:response.headers.location,body:""}); return;
                }
                let size=0; const parts:Buffer[]=[];
                response.on("data", (chunk:Buffer) => {
                    size+=chunk.length;
                    if (size>2_000_000) { response.destroy(new Error("Response too large")); return; }
                    parts.push(chunk);
                });
                response.on("error",reject);
                response.on("end",()=>resolve({status,body:Buffer.concat(parts).toString("utf8")}));
            });
            request.on("error",reject); request.end();
        });
        if (result.location) { url = new URL(result.location,url); continue; }
        return {status:result.status,ok:result.status>=200 && result.status<300,text:async()=>result.body};
    }
    throw new Error("Too many redirects");
}
