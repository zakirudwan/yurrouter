import { resolvePersonaStack } from "../../src/lib/yur/persona.js";
import { injectSystemPrompt, injectChatScript } from "../../open-sse/rtk/systemInject.js";
import { FORMATS } from "../../open-sse/translator/formats.js";
import { quotaExceeded, periodKeys, validateQuotaCaps } from "../../src/lib/yur/keyQuota.js";
import { redactLogString, redactLogValue } from "../../src/lib/yur/logRedact.js";

const presets=["global","apiKey","combo","provider","model"].map(id=>({id,name:id,prompt:`P-${id}`}));
const bindings={global:{"*":{enabled:true,presetId:"global"}},apiKey:{k1:{enabled:true,presetId:"apiKey"}},combo:{C:{enabled:true,presetId:"combo"}},provider:{prov:{enabled:true,presetId:"provider"}},model:{"prov/m":{enabled:true,presetId:"model"}}};
const args={presets,bindings,comboName:"C",providerId:"prov",modelId:"prov/m",keyId:"k1"};

describe("prompt injection scopes",()=>{
 it("stacking OFF single winner combo",()=>{
   const p=resolvePersonaStack({...args,stacking:false});
   expect(p.scopes).toEqual(["combo"]); expect(p.prepend[0].text).toBe("P-combo");
 });
 it("stacking ON all scopes ordered incl provider",()=>{
   const p=resolvePersonaStack({...args,stacking:true});
   expect(p.scopes).toEqual(["global","apiKey","combo","provider","model"]);
 });
 it("per-scope toggle: model+combo only",()=>{
   const scopeEnabled={global:false,apiKey:false,combo:true,provider:false,model:true};
   expect(resolvePersonaStack({...args,stacking:true,scopeEnabled}).scopes).toEqual(["combo","model"]);
   expect(resolvePersonaStack({...args,stacking:false,scopeEnabled:{...scopeEnabled,combo:false}}).scopes).toEqual(["model"]);
 });
 it("chat-script opt-in only",()=>{
   const ps=[{id:"s",name:"s",mode:"chat-script",script:[{role:"user",content:"hi"},{role:"assistant",content:"ok"}]}];
   const b={global:{"*":{enabled:true,presetId:"s"}}};
   expect(resolvePersonaStack({presets:ps,bindings:b,chatScriptEnabled:false}).script).toBeNull();
   expect(resolvePersonaStack({presets:ps,bindings:b,chatScriptEnabled:true}).script.turns).toHaveLength(2);
 });
 it("wire prepend/append + script idempotent",()=>{
   const body={messages:[{role:"system",content:"SYS"},{role:"user",content:"q"}]};
   injectSystemPrompt(body,FORMATS.OPENAI,"PRE",{position:"prepend"});
   injectSystemPrompt(body,FORMATS.OPENAI,"APP",{position:"append"});
   injectSystemPrompt(body,FORMATS.OPENAI,"PRE",{position:"prepend"});
   expect(body.messages[0].content).toBe("PRE\n\nSYS\n\nAPP");
   const turns=[{role:"user",content:"a"},{role:"assistant",content:"b"}];
   expect(injectChatScript(body,FORMATS.OPENAI,turns)).toBe(true);
   expect(injectChatScript(body,FORMATS.OPENAI,turns)).toBe(false);
   const resp={input:"hello"}; injectSystemPrompt(resp,FORMATS.RESPONSES,"INS",{position:"prepend",createInstructions:true});
   expect(resp.instructions).toBe("INS");
   const claude={system:[{type:"text",text:"You are Claude Code, Anthropic's official CLI for Claude."}],messages:[]};
   injectSystemPrompt(claude,FORMATS.CLAUDE,"PRE",{position:"prepend"});
   expect(claude.system[0].text).toContain("Claude Code");
 });
});
describe("quota cap",()=>{
 it("token/usd/idr exceeded, other key unaffected conceptually",()=>{
   expect(quotaExceeded({quotaTokenDaily:10},{day:{tokensUsed:10}}).kind).toBe("token");
   expect(quotaExceeded({quotaIdrMonthly:50000},{month:{costIdrMicroUsed:50000e6}}).kind).toBe("idr");
   expect(quotaExceeded({quotaUsdMonthlyMicro:100},{month:{costMicroUsdUsed:99}})).toBeNull();
   expect(validateQuotaCaps({quotaIdrMonthly:50000}).ok).toBe(true);
   expect(validateQuotaCaps({quotaIdrMonthly:0}).ok).toBe(false);
   expect(periodKeys(new Date("2026-12-12T17:30:00Z")).day).toBe("2026-12-13"); // WIB
 });
});
describe("log redact",()=>{
 it("redacts secrets",()=>{
   const s=redactLogString('Bearer abcdefgh sk-12345678 {"apiKey":"xyz"} https://u:p@h/');
   expect(s).not.toContain("abcdefgh"); expect(s).not.toContain("xyz"); expect(s).not.toContain("u:p@");
   expect(redactLogValue({token:"x",ok:1})).toEqual({token:"[redacted]",ok:1});
 });
});
