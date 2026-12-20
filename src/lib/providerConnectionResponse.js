import { AI_PROVIDERS } from "@/shared/constants/providers";
import { isSecretField } from "@/lib/yur/connCrypto.js";
import { maskRelaySecret } from "open-sse/utils/proxyShared.js";

export function usesAwsCredentialForm(provider) {
  return AI_PROVIDERS[provider]?.credentialForm === "aws";
}
const PROXY_URL_FIELDS=new Set(["connectionProxyUrl","proxyUrl","outboundProxyUrl","vercelRelayUrl","baseUrl","url","azureEndpoint","kimchiEndpoint","resourceUrl"]);
// Field non-rahasia yang namanya mengandung token/apiKey (kuota/flag/angka).
const NON_SECRET_FIELDS=new Set(["quotaTokenDaily","quotaTokenMonthly","monthlyTokenBudget","requireApiKey","maxTokens","max_tokens","tokenBudget","tokensUsed","copilotTokenExpiresAt","expiresAt","apiKeys","providerConnections","tokenSaver"]);
function redactUrl(v){return maskRelaySecret(v);}
export function stripSecretsDeep(node){
  if(Array.isArray(node)) return node.map(stripSecretsDeep);
  if(!node||typeof node!=="object") return node;
  const out={};
  for(const [k,v] of Object.entries(node)){
    if(k==="_yurEnc") continue;
    if(PROXY_URL_FIELDS.has(k)&&typeof v==="string"){out[k]=redactUrl(v);continue;}
    if(isSecretField(k) && !NON_SECRET_FIELDS.has(k)) continue;
    out[k]=stripSecretsDeep(v);
  }
  return out;
}
export function toProviderConnectionResponse(connection) {
  return stripSecretsDeep(connection);
}
