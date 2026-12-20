const SECRET_KEY=/(token|secret|password|cookie|api[-_]?key|authorization|credential|privatekey)/i;
export function redactLogString(s){
  return String(s)
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi,"Bearer [redacted]")
    .replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g,"sk-[redacted]")
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g,"[jwt-redacted]")
    .replace(/([a-z][a-z0-9+.-]*:\/\/)[^/@\s:]+:[^/@\s]+@/gi,"$1[redacted]@")
    .replace(/([?&](?:token|code|key|x-api-key|api[-_]?key|access_token|refresh_token|id_token|x-amz-signature|signature|client_secret|clientsecret|secret|password|passwd|pwd|auth|sig)=)[^&\s]+/gi,"$1[redacted]")
    .replace(/("(?:[^"]*(?:token|secret|password|cookie|api[-_]?key|authorization)[^"]*)"\s*:\s*")[^"]*"/gi,'$1[redacted]"');
}
export function redactLogValue(v,depth=0){
  if(typeof v==="string")return redactLogString(v);
  if(!v||typeof v!=="object"||depth>6)return v;
  if(Array.isArray(v))return v.map(x=>redactLogValue(x,depth+1));
  const out={};for(const [k,val] of Object.entries(v))out[k]=SECRET_KEY.test(k)?"[redacted]":redactLogValue(val,depth+1);return out;
}
