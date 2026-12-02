// YurRouter Fase 3 (kandidat 9) — status A2A (publik, tanpa data sensitif).

import { NextResponse } from "next/server";
import { isEnabled } from "@/lib/yur/featureFlags.js";
import { getSettings } from "@/lib/db/index.js";
import { a2aSkillIds, a2aTaskStore, A2A_PROTOCOL_VERSION, A2A_TASK_TTL_MS } from "@/lib/yur/a2a.js";

export const dynamic = "force-dynamic";

export async function GET() {
  await getSettings().catch(() => null); // segarkan cache flag settings
  const online = isEnabled("a2a");
  return NextResponse.json({
    status: online ? "online" : "disabled",
    online,
    name: "YurRouter",
    protocol: A2A_PROTOCOL_VERSION,
    endpoint: "/api/a2a",
    authRequired: online || Boolean(process.env.YUR_A2A_TOKEN),
    skills: a2aSkillIds(),
    taskTTLMinutes: A2A_TASK_TTL_MS / 60_000,
    tasks: a2aTaskStore.count(),
  });
}
