// YurRouter Fase 3 (kandidat 14) — status onboarding wizard.
// GET: langkah selesai/belum dari data asli (koneksi, key, combo, login).
// Auth sesi dashboard penuh; flag sidebarPresets mati -> 503.

import { NextResponse } from "next/server";
import { getSettings, getApiKeys, getCombos, getProviderConnections } from "@/lib/db/index.js";
import { authorizeTrafficInspector } from "@/lib/yur/trafficInspector";
import { isEnabled } from "@/lib/yur/featureFlags.js";
import { isDefaultInitialPassword } from "@/lib/auth/insecureDefaultPassword.js";
import { ssoPasswordLoginDisabledBy } from "@/lib/auth/ssoPasswordLogin.js";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request) {
  const auth = await authorizeTrafficInspector(request);
  if (auth.status !== 200) return NextResponse.json({ error: auth.error }, { status: auth.status });
  await getSettings().catch(() => null); // segarkan cache flag settings
  if (!isEnabled("sidebarPresets")) {
    return NextResponse.json({ error: "Onboarding nonaktif (flag sidebarPresets)" }, { status: 503 });
  }
  const [settings, keys, combos, conns] = await Promise.all([
    getSettings(),
    getApiKeys().catch(() => []),
    getCombos().catch(() => []),
    getProviderConnections().catch(() => []),
  ]);
  const activeConns = (conns || []).filter((c) => c.isActive === true || c.isActive === 1).length;
  const activeKeys = (keys || []).filter((k) => k.isActive === true).length;
  const status = {
    hasConnection: activeConns > 0,
    activeConns,
    hasKey: activeKeys > 0,
    activeKeys,
    hasCombo: (combos || []).length > 0,
    combos: (combos || []).length,
    loginRequired: settings.requireLogin !== false,
    // Password awal masih default/placeholder (belum ada hash tersimpan):
    // onboarding belum selesai walau koneksi+key sudah ada — KECUALI login
    // password dimatikan SSO terkonfigurasi (predikat yang sama dengan
    // route login): password default tidak bisa dipakai siapa pun, jadi
    // bukan penghalang selamanya. SSO belum terkonfigurasi / mode both
    // tetap penghalang karena password masih jalur masuk.
    passwordIsDefault: !settings.password
      && isDefaultInitialPassword(process.env.INITIAL_PASSWORD)
      && !ssoPasswordLoginDisabledBy(settings),
  };
  return NextResponse.json({ ...status, complete: status.hasConnection && status.hasKey && status.loginRequired && !status.passwordIsDefault });
}
