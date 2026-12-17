// YurRouter — adapter perencanaan request executor untuk pemanggil
// di luar open-sse (batch executor #1 plan, #2 switch hot path;
// spec docs/rust-executor-batch2-spec.md).
//
// Inti planner (flag YUR_NATIVE_EXECUTOR, addon Rust, fallback JS
// hidup, kontrak input) ada di open-sse/executors/nativePlan.js
// supaya BaseExecutor.execute bisa memakainya tanpa sirkular import
// lewat executors/index.js. Di sini hanya penyelesaian
// provider -> executor: provider spesialis selain antigravity/agy
// selalu plan JS executor spesialisnya, sisanya diserahkan ke
// planner per-instance (yang sendiri memeriksa kelas persis
// Default/Antigravity sebelum memakai Rust).

import { getExecutor, hasSpecializedExecutor } from "open-sse/executors/index.js";
import {
  isExecutorNative,
  executorNativeLoadError,
  planRequestForExecutor,
} from "open-sse/executors/nativePlan.js";

export { isExecutorNative, executorNativeLoadError };

/**
 * Rencanakan request upstream {url, headers, body} tanpa I/O.
 * Lihat header nativePlan.js untuk kontrak flag/fallback/error.
 */
export function planExecutorRequest({
  provider,
  model,
  stream,
  urlIndex = 0,
  credentials,
  body,
} = {}) {
  const executor = getExecutor(provider);
  const specialized =
    typeof provider === "string" &&
    hasSpecializedExecutor(provider) &&
    provider !== "antigravity" &&
    provider !== "agy";
  if (specialized) {
    const url = executor.buildUrl(model, stream, urlIndex, credentials);
    const transformedBody = executor.transformRequest(model, body, stream, credentials);
    const headers = executor.buildHeaders(credentials, stream, url, model, transformedBody);
    return { url, headers, body: transformedBody };
  }
  return planRequestForExecutor(executor, { model, stream, urlIndex, credentials, body });
}
