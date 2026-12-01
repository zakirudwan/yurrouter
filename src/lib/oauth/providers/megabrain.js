import { MEGABRAIN_CONFIG } from "../constants/oauth.js";
import kilocode from "./kilocode.js";

// MegaBrain signs in with Kilo's device auth flow (its gateway is built on
// Kilo's): POST {apiBaseUrl}/api/device-auth/codes, then poll /codes/{code}
// until it answers 200 with a long-lived token. Only the host differs, so
// kilocode's handlers are reused. Ported for Fase B item 16 from OmniRoute
// cc595e50 (src/lib/oauth/providers/megabrain.ts).
const megabrain = {
  ...kilocode,
  config: MEGABRAIN_CONFIG,
};

export default megabrain;
