import { describe, it, expect, vi, afterEach } from "vitest";
import { stripSecretsDeep, toProviderConnectionResponse } from "../../src/lib/providerConnectionResponse.js";
import { stripSecrets } from "../../src/lib/yur/backup.js";
import { aggregateVerdict } from "../../src/lib/yur/scan.js";
import { fetchConfigured } from "../../src/shared/utils/ssrfGuard.js";
import fs from "node:fs";

const t=(name,result,score,weight,strong)=>({name,result,score,weight,strong});
describe("secret rekursif",()=>{
  it("PSD bersarang + proxy userinfo teredaksi",()=>{
    const out=toProviderConnectionResponse({id:"1",apiKey:"CANARY1",providerSpecificData:{baseUrl:"https://x.example",copilotToken:"CANARY2",cookie:"CANARY3",nested:{refreshToken:"CANARY4",region:"eu"},connectionProxyUrl:"http://user:pass@proxy.example:8080"}});
    const s=JSON.stringify(out);
    for(const c of ["CANARY1","CANARY2","CANARY3","CANARY4","pass@"]) expect(s).not.toContain(c);
    expect(out.providerSpecificData.baseUrl).toBe("https://x.example");
    expect(out.providerSpecificData.nested.region).toBe("eu");
  });
  it("backup stripSecrets seluruh payload",()=>{
    const out=stripSecrets({settings:{password:"CANARY5",oidcClientSecret:"CANARY6",theme:"dark"},providerConnections:[{id:"1",provider:"p",providerSpecificData:{clientSecret:"CANARY7",baseUrl:"https://x.example"}}],proxyPools:[{data:{proxyUrl:"http://u:CANARY8@h:1"}}],apiKeys:[{id:"k",key:"CANARY9",keyHash:"CANARY10"}],yur:{yurKv:{a:{botToken:"CANARY11"}}}});
    const s=JSON.stringify(out);
    for(let i=5;i<=11;i++) expect(s).not.toContain(`CANARY${i}`);
    expect(out.settings.theme).toBe("dark");
    const keep=stripSecrets({settings:{requireApiKey:true},apiKeys:[{id:"k",quotaTokenDaily:1000}],providerConnections:[{id:"1",provider:"p",providerSpecificData:{baseUrl:"https://u:p@h.example"}}]});
    expect(keep.settings.requireApiKey).toBe(true); expect(keep.apiKeys[0].quotaTokenDaily).toBe(1000);
    expect(JSON.stringify(keep)).not.toContain("u:p@");
  });
});
describe("scan verdict",()=>{
  it("bukti lemah saja bukan ASLI",()=>{
    const r=aggregateVerdict([t("tok","inconclusive",null,20,true),t("id","inconclusive",null,10,true),t("bench","inconclusive",null,30,true),t("refusal","pass",100,10,false),t("BI","pass",100,10,false),t("lat","pass",100,5,false)]);
    expect(r.verdict).toBe("belum-terverifikasi"); expect(r.score).toBe(79);
  });
  it("light 2 kuat gagal = curiga bukan palsu",()=>{
    expect(aggregateVerdict([t("id","fail",0,10,true),t("bench","fail",0,30,true)],{light:true}).verdict).toBe("curiga");
    expect(aggregateVerdict([t("id","fail",0,10,true),t("bench","fail",0,30,true)]).verdict).toBe("palsu");
  });
});
describe("fetchConfigured redirect",()=>{
  afterEach(()=>vi.unstubAllGlobals());
  it("redirect cross-origin cabut kredensial, ke privat diblokir",async()=>{
    const seen=[];
    vi.stubGlobal("fetch",async(url,init)=>{seen.push([url,new Headers(init.headers).get("authorization")]);
      if(seen.length===1) return new Response(null,{status:302,headers:{location:"https://93.184.216.34/next"}});
      return new Response("ok",{status:200});});
    const r=await fetchConfigured("https://api.example.com/models",{headers:{Authorization:"Bearer SECRET"}});
    expect(r.status).toBe(200); expect(seen[1][1]).toBeNull();
    vi.stubGlobal("fetch",async()=>new Response(null,{status:302,headers:{location:"http://169.254.169.254/latest"}}));
    await expect(fetchConfigured("https://api.example.com/models",{headers:{Authorization:"Bearer SECRET"}})).rejects.toThrow(/Blocked/);
  });
});
describe("gate statis",()=>{
  const read=(p)=>fs.readFileSync(new URL("../../"+p,import.meta.url),"utf8");
  it("export DB validasi nilai CLI token",()=>{const s=read("src/app/api/settings/database/route.js");expect(s).toContain("getConsistentMachineId");expect(s).not.toContain("Boolean(request.headers.get(CLI_TOKEN_HEADER))");});
  it("pxpipe settings + health/logs local-only",()=>{expect(read("src/app/api/settings/route.js")).toContain("Pengaturan PXPIPE hanya dari lokal");const g=read("src/dashboardGuard.js");for(const p of ["/api/pxpipe/health","/api/pxpipe/logs"])expect(g).toContain(p);});
  it("masking palsu tidak ditimpa lemah",()=>{expect(read("src/lib/db/repos/yurRepo.js")).toContain('ev === "asli" || ev === "palsu"');});
});
