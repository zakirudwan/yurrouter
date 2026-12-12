"use client";
import { useState } from "react";
import { Button, Input } from "@/shared/components";
const FIELDS=[
 ["quotaTokenDaily","Token / hari",1],["quotaTokenMonthly","Token / bulan",1],
 ["quotaUsdDailyMicro","USD / hari",1e6],["quotaUsdMonthlyMicro","USD / bulan",1e6],
 ["quotaIdrDaily","Rupiah / hari (mis. 50000)",1],["quotaIdrMonthly","Rupiah / bulan (mis. 500000)",1],
];
export default function KeyQuotaControls({apiKey,onSaved}){
 const [vals,setVals]=useState(()=>Object.fromEntries(FIELDS.map(([f,,div])=>[f,apiKey[f]?String(apiKey[f]/div):""])));
 const [msg,setMsg]=useState(""); const u=apiKey.quotaUsage||{};
 async function save(reset=false){
   const body={}; for(const [f,,div] of FIELDS){const v=vals[f].trim(); body[f]=v===""?null:Math.round(Number(v)*div);}
   if(reset)body.resetQuotaUsage=true;
   const r=await fetch(`/api/keys/${apiKey.id}`,{method:"PUT",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
   const d=await r.json().catch(()=>({})); setMsg(r.ok?"Kuota tersimpan.":(d.error||"Gagal simpan kuota")); if(r.ok)onSaved?.();
 }
 const used=(p)=>u[p]?`token ${u[p].tokensUsed||0} · $${((u[p].costMicroUsdUsed||0)/1e6).toFixed(4)} · Rp${Math.round((u[p].costIdrMicroUsed||0)/1e6).toLocaleString("id-ID")}`:"-";
 return(<section className="flex flex-col gap-3"><p className="text-sm font-medium">Kuota cap per key</p>
 <p className="text-xs text-text-muted">Kosong = tanpa batas. Habis = ditolak 429 sampai reset 00:00 WIB, key lain tetap jalan. Terpakai hari ini: {used("day")} · bulan ini: {used("month")}. Reset harian {u.resetDay||"-"}, bulanan {u.resetMonth||"-"}.</p>
 {(u.day?.unknownCostRequests||u.month?.unknownCostRequests)?<p className="text-xs text-amber-500">Ada request harga/kurs tak diketahui yang belum terhitung ke cap USD/Rp.</p>:null}
 <div className="flex flex-wrap gap-3">{FIELDS.map(([f,label])=>(<Input key={f} label={label} value={vals[f]} onChange={(e)=>setVals(v=>({...v,[f]:e.target.value}))} placeholder="tanpa batas" className="max-w-[200px]"/>))}</div>
 <div className="flex gap-2"><Button variant="secondary" onClick={()=>save(false)}>Simpan kuota</Button><Button variant="secondary" onClick={()=>save(true)}>Reset pemakaian periode ini</Button>{msg&&<span className="text-xs">{msg}</span>}</div></section>);
}
