import { SignJWT, jwtVerify } from "jose";
import bcrypt from "bcryptjs";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { DATA_DIR } from "@/lib/dataDir";
import { getSettings } from "@/lib/localDb";

const DEFAULT_PASSWORD = "123456";
const SESSION_MAX_AGE_SEC = 24 * 60 * 60;

function loadJwtSecret() {
  if (process.env.JWT_SECRET) return process.env.JWT_SECRET;
  const file = path.join(DATA_DIR, "jwt-secret");
  try {
    return fs.readFileSync(file, "utf8").trim();
  } catch {}
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const generated = crypto.randomBytes(32).toString("hex");
  fs.writeFileSync(file, generated, { mode: 0o600 });
  return generated;
}

const SECRET = new TextEncoder().encode(loadJwtSecret());

export function shouldUseSecureCookie(request) {
  const forceSecureCookie = process.env.AUTH_COOKIE_SECURE === "true";
  const forwardedProto = request?.headers?.get?.("x-forwarded-proto");
  const isHttpsRequest = forwardedProto === "https";
  return forceSecureCookie || isHttpsRequest;
}

export async function createDashboardAuthToken(claims = {}) {
  return new SignJWT({ authenticated: true, ...claims })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime("24h")
    .sign(SECRET);
}

export async function verifyDashboardAuthToken(token) {
  if (!token) return false;
  try {
    const { payload } = await jwtVerify(token, SECRET);
    // WAJIB klaim authenticated — token pending MFA (27a) tidak membawanya
    // dan tidak boleh lolos sebagai sesi dashboard di mana pun.
    return payload?.authenticated === true;
  } catch {
    return false;
  }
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
    const { payload } = await jwtVerify(token, SECRET, { audience: MFA_PENDING_AUDIENCE });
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
    const { payload } = await jwtVerify(token, SECRET);
    return payload;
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

export function clearDashboardAuthCookie(cookieStore) {
  cookieStore.delete("auth_token");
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
