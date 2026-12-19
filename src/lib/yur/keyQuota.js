// Kuota cap per API key: token / USD / Rupiah, harian & bulanan (WIB).
// Override user 12 Des 2026: budget-per-key yang dulu di-skip sekarang
// diminta, termasuk cap Rp. NULL = tanpa batas. Counter persisten per
// apiKeyId di tabel apiKeyQuotaUsage; reset = ganti periodKey.
import { getAdapter } from "@/lib/db/driver.js";
import { getApiKeyByKey } from "@/lib/db/repos/apiKeysRepo.js";
import { resolveValidApiKey } from "@/lib/yur/apiKeyAuth.js";

export const QUOTA_FIELDS = ["quotaTokenDaily","quotaTokenMonthly","quotaUsdDailyMicro","quotaUsdMonthlyMicro","quotaIdrDaily","quotaIdrMonthly"];
export function validateQuotaCaps(input={}) {
  const out={};
  for(const f of QUOTA_FIELDS){ if(input[f]===undefined) continue;
    if(input[f]===null){out[f]=null;continue;}
    const n=input[f]; if(!Number.isInteger(n)||n<=0||n>1e12) return {ok:false,error:`${f} harus integer positif atau null`};
    out[f]=n; }
  return {ok:true,value:out};
}
export function periodKeys(date=new Date()){
  const parts=new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Jakarta",year:"numeric",month:"2-digit",day:"2-digit"}).format(date);
  return {day:parts,month:parts.slice(0,7)};
}
export function resetAt(period,date=new Date()){
  // WIB = UTC+7 tanpa DST
  const wib=new Date(date.getTime()+7*3600e3);
  const next=period==="day"?Date.UTC(wib.getUTCFullYear(),wib.getUTCMonth(),wib.getUTCDate()+1):Date.UTC(wib.getUTCFullYear(),wib.getUTCMonth()+1,1);
  return new Date(next-7*3600e3);
}
export function quotaExceeded(record,usage={}){
  const checks=[
    ["token","day",usage.day?.tokensUsed||0,record.quotaTokenDaily],
    ["token","month",usage.month?.tokensUsed||0,record.quotaTokenMonthly],
    ["usd","day",usage.day?.costMicroUsdUsed||0,record.quotaUsdDailyMicro],
    ["usd","month",usage.month?.costMicroUsdUsed||0,record.quotaUsdMonthlyMicro],
    ["idr","day",usage.day?.costIdrMicroUsed||0,record.quotaIdrDaily?record.quotaIdrDaily*1e6:null],
    ["idr","month",usage.month?.costIdrMicroUsed||0,record.quotaIdrMonthly?record.quotaIdrMonthly*1e6:null],
  ];
  for(const [kind,period,used,cap] of checks) if(cap&&used>=cap) return {kind,period,used,cap};
  return null;
}
export async function getQuotaUsage(apiKeyId,date=new Date()){
  const db=await getAdapter(); const pk=periodKeys(date); const out={};
  for(const period of ["day","month"]){
    out[period]=db.get(`SELECT * FROM apiKeyQuotaUsage WHERE apiKeyId=? AND periodType=? AND periodKey=?`,[apiKeyId,period,pk[period]])
      ||{apiKeyId,periodType:period,periodKey:pk[period],tokensUsed:0,costMicroUsdUsed:0,costIdrMicroUsed:0,requests:0,unknownCostRequests:0};
  }
  out.resetDay=resetAt("day",date).toISOString(); out.resetMonth=resetAt("month",date).toISOString();
  return out;
}
export async function resetQuotaUsage(apiKeyId){
  const db=await getAdapter(); const pk=periodKeys();
  db.run(`DELETE FROM apiKeyQuotaUsage WHERE apiKeyId=? AND ((periodType='day' AND periodKey=?) OR (periodType='month' AND periodKey=?))`,[apiKeyId,pk.day,pk.month]);
}
export async function enforceV1KeyQuota(request,{countRequest=false}={}){
  try{
    // Identitas = key valid pertama semua kandidat (Bearer basi tidak
    // menggeser kuota dari x-api-key valid), cache per request bersama.
    const resolved=await resolveValidApiKey(request,{loadRecord:getApiKeyByKey});
    if(!resolved) return null;
    const record=resolved.record;
    if(!record||record.isActive===false) return null;
    if(!QUOTA_FIELDS.some(f=>record[f])) return null;
    const usage=await getQuotaUsage(record.id);
    const hit=quotaExceeded(record,usage); if(!hit){ if(countRequest){const db=await getAdapter();const pk=periodKeys();for(const period of ["day","month"])db.run(`INSERT INTO apiKeyQuotaUsage(apiKeyId,periodType,periodKey,requests,unknownCostRequests,updatedAt) VALUES(?,?,?,1,1,?) ON CONFLICT(apiKeyId,periodType,periodKey) DO UPDATE SET requests=requests+1,unknownCostRequests=unknownCostRequests+1,updatedAt=excluded.updatedAt`,[record.id,period,pk[period],new Date().toISOString()]);} return null;}
    const reset=resetAt(hit.period); const retry=Math.max(1,Math.ceil((reset-Date.now())/1000));
    const label={token:"token",usd:"USD (micro)",idr:"Rupiah (micro)"}[hit.kind];
    return new Response(JSON.stringify({error:{message:`Kuota ${label} API key ini habis untuk periode ${hit.period==="day"?"harian":"bulanan"} (terpakai ${hit.used} dari batas ${hit.cap}). Reset ${reset.toISOString()} (00:00 WIB).`,type:"insufficient_quota",code:"yurrouter_key_quota_exceeded",quota:{...hit,resetAt:reset.toISOString()}}}),
      {status:429,headers:{"Content-Type":"application/json","Retry-After":String(retry),"Access-Control-Allow-Origin":"*"}});
  }catch{return null;} // fail-open DB error, konsisten rate limit
}
