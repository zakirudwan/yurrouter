import { SignJWT, jwtVerify } from "jose";
import bcrypt from "bcryptjs";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { DATA_DIR } from "@/lib/dataDir";
import { getSettings } from "@/lib/localDb";

const DEFAULT_PASSWORD = "123456";
const SESSION_MAX_AGE_SEC = 24 * 60 * 60;

const MIN_JWT_SECRET_LENGTH = 32;

function loadJwtSecret() {
  if (process.env.JWT_SECRET) {
    if (/change|replace|example|placeholder|your[-_]|secret[-_]?key|jwt[-_]?secret/i.test(process.env.JWT_SECRET)) {
      throw new Error("JWT_SECRET masih nilai contoh .env.example — ganti dengan secret acak sendiri");
    }
    if (process.env.JWT_SECRET.length < MIN_JWT_SECRET_LENGTH) {
      throw new Error("JWT_SECRET must be at least 32 characters");
    }
    return process.env.JWT_SECRET;
  }

  const file = path.join(DATA_DIR, "jwt-secret");
  try {
    const persisted = fs.readFileSync(file, "utf8").trim();
    if (persisted.length >= MIN_JWT_SECRET_LENGTH) {
      try {
        fs.chmodSync(file, 0o600);
      } catch {}
      return persisted;
    }
  } catch {}

  fs.mkdirSync(DATA_DIR, { recursive: true });
  const generated = crypto.randomBytes(32).toString("hex");
  const fd = fs.openSync(file, "w", 0o600);
  try {
    fs.fchmodSync(fd, 0o600);
    fs.writeFileSync(fd, generated);
  } finally {
    fs.closeSync(fd);
  }
  return generated;
}

const SECRET = new TextEncoder().encode(loadJwtSecret());

export function shouldUseSecureCookie(request) {
  const forceSecureCookie = process.env.AUTH_COOKIE_SECURE === "true";
  const forwardedProto = request?.headers?.get?.("x-forwarded-proto");
  const isHttpsRequest = forwardedProto === "https" || request?.nextUrl?.protocol === "https:" || String(request?.url || "").startsWith("https:");
  return forceSecureCookie || isHttpsRequest;
}

async function sessionState(){try{const {yurKv}=await import("@/lib/db/index.js");return {kv:yurKv,sv:(await yurKv.get("sessionVersion",1))||1,revoked:(await yurKv.get("revokedSessions",{}))||{}};}catch(e){throw e;}}
export async function revokeDashboardSession(token){try{const {payload}=await jwtVerify(token,SECRET,{algorithms:["HS256"]});if(!payload.jti)return false;const {kv,revoked}=await sessionState();revoked[payload.jti]=payload.exp||0;for(const [k,v] of Object.entries(revoked))if(v*1000<Date.now())delete revoked[k];if(!kv)return false;await kv.set("revokedSessions",revoked);return true;}catch{return false;}}
export async function revokeAllDashboardSessions(){const {kv,sv}=await sessionState();if(!kv)throw new Error("session store unavailable");await kv.set("sessionVersion",sv+1);return sv+1;}
export async function createDashboardAuthToken(claims = {}) {
  const {sv}=await sessionState();
  const {jti:_j,sv:_s,authenticated:_a,...safe}=claims; return new SignJWT({ authenticated: true, jti: crypto.randomUUID(), sv, ...safe })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime("24h")
    .sign(SECRET);
}

export async function verifyDashboardAuthToken(token) {
  if (!token) return false;
  try {
    const { payload } = await jwtVerify(token, SECRET, { algorithms: ["HS256"] });
    // WAJIB klaim authenticated — token pending MFA (27a) tidak membawanya
    // dan tidak boleh lolos sebagai sesi dashboard di mana pun.
    if(payload?.authenticated!==true||!payload.jti||!payload.sv) return false;
    const {sv,revoked}=await sessionState();
    return payload.sv===sv && !revoked[payload.jti];
  } catch { return false; }
}

// --- TOTP (Fase S item 27a): token "menunggu MFA" ---
// JWT 5 menit TANPA klaim sesi (tanpa `authenticated`). Ditukar dengan
// auth_token penuh di POST /api/auth/mfa/verify. Audience berbeda supaya
// tidak tertukar dengan token sesi.

const MFA_PENDING_AUDIENCE = "yurrouter:mfa-pending";
const MFA_PENDING_MAX_AGE = "5m";

export async function createMfaPendingToken(claims = {}) {
  // Item 27b: klaim opsional (mis. identitas OIDC) ikut dibawa di token
  // pending — token ini ditandatangani server, jadi klaimnya tepercaya dan
  // bisa diteruskan ke sesi penuh di POST /api/auth/mfa/verify.
  return new SignJWT({ mfaPending: true, jti: crypto.randomUUID(), ...claims })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setAudience(MFA_PENDING_AUDIENCE)
    .setExpirationTime(MFA_PENDING_MAX_AGE)
    .sign(SECRET);
}

export async function getMfaPendingTokenPayload(token) {
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, SECRET, { algorithms: ["HS256"], audience: MFA_PENDING_AUDIENCE });
    if (payload?.mfaPending !== true || payload?.authenticated) return null;
    return payload;
  } catch {
    return null;
  }
}

export async function verifyMfaPendingToken(token) {
  return (await getMfaPendingTokenPayload(token)) !== null;
}

export async function getDashboardAuthSession(token) {
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, SECRET, { algorithms: ["HS256"] });
    if(payload?.authenticated!==true||!payload.jti||!payload.sv) return null;
    const {sv,revoked}=await sessionState();
    return payload.sv===sv && !revoked[payload.jti] ? payload : null;
  } catch {
    return null;
  }
}

export async function setDashboardAuthCookie(cookieStore, request, claims = {}) {
  const token = await createDashboardAuthToken(claims);
  cookieStore.set("auth_token", token, {
    httpOnly: true,
    secure: shouldUseSecureCookie(request),
    sameSite: "lax",
    path: "/",
    maxAge: SESSION_MAX_AGE_SEC,
  });
}

export function clearDashboardAuthCookie(cookieStore, request) {
  cookieStore.set("auth_token", "", {
    httpOnly: true, secure: shouldUseSecureCookie(request),
    sameSite: "lax", path: "/", maxAge: 0,
  });
}

// Verify the current dashboard password (re-auth for sensitive actions).
export async function verifyDashboardPassword(password) {
  if (typeof password !== "string" || !password) return false;
  const settings = await getSettings();
  const storedHash = settings?.password;
  if (storedHash) return bcrypt.compare(password, storedHash);
  const initialPassword = process.env.INITIAL_PASSWORD || DEFAULT_PASSWORD;
  return password === initialPassword;
}
