// YurRouter Fase 6 — API Chat dashboard (Fitur 3).
// Chat lewat jalur proxy produksi yang sama dengan /v1 (probeChat ->
// handleChat). Riwayat per sesi tersimpan lokal di DB; tidak ada pengiriman
// ke pihak ketiga selain provider model yang dipilih.

import { NextResponse } from "next/server";
import { probeChat } from "@/lib/yur/probe.js";
import {
  listChatSessions, getChatSession, upsertChatSession, addChatMessage, deleteChatSession,
} from "@/lib/db/index.js";

export const dynamic = "force-dynamic";

function titleFrom(text) {
  const t = String(text || "").replace(/\s+/g, " ").trim();
  if (!t) return "Percakapan baru";
  return t.length > 60 ? `${t.slice(0, 60).trimEnd()}…` : t;
}

export async function GET(request) {
  try {
    const { searchParams } = new URL(request.url);
    const sessionId = searchParams.get("sessionId");
    if (sessionId) {
      const session = await getChatSession(sessionId);
      if (!session) return NextResponse.json({ error: "Sesi tidak ditemukan" }, { status: 404 });
      return NextResponse.json({ session });
    }
    const sessions = await listChatSessions(50);
    return NextResponse.json({ sessions });
  } catch (e) {
    return NextResponse.json({ error: e?.message || "Gagal memuat chat" }, { status: 500 });
  }
}

export async function POST(request) {
  try {
    const body = await request.json().catch(() => ({}));
    const { sessionId, provider, model, messages, temperature, max_tokens, connectionId } = body;
    if (!model || typeof model !== "string") {
      return NextResponse.json({ error: "Pilih model dulu" }, { status: 400 });
    }
    if (!Array.isArray(messages) || messages.length === 0) {
      return NextResponse.json({ error: "Pesan kosong" }, { status: 400 });
    }
    const cleanMessages = messages
      .filter((m) => m && typeof m.content === "string" && ["user", "assistant", "system"].includes(m.role))
      .map((m) => ({ role: m.role, content: m.content }));
    if (cleanMessages.length === 0 || cleanMessages[cleanMessages.length - 1].role !== "user") {
      return NextResponse.json({ error: "Pesan terakhir harus dari user" }, { status: 400 });
    }
    const id = typeof sessionId === "string" && sessionId ? sessionId : `chat_${Date.now().toString(36)}_${Math.random().toString(16).slice(2, 8)}`;
    const userText = cleanMessages[cleanMessages.length - 1].content;
    await upsertChatSession({ id, title: titleFrom(userText), provider: provider || null, model });
    await addChatMessage({ sessionId: id, role: "user", content: userText, model });

    const result = await probeChat({
      model,
      messages: cleanMessages,
      temperature: typeof temperature === "number" ? temperature : 0.7,
      maxTokens: typeof max_tokens === "number" && max_tokens > 0 ? Math.min(max_tokens, 8192) : 1024,
      endpoint: "yur-chat",
      timeoutMs: 120000,
      // Item 3: akun yang dipilih di pemilih (bila ada) dicoba dulu.
      preferredConnectionId: typeof connectionId === "string" && connectionId ? connectionId : null,
    });

    if (!result.ok) {
      await addChatMessage({
        sessionId: id, role: "assistant",
        content: `Gagal: ${result.error || "provider mengembalikan error"}`,
        model, latencyMs: result.latencyMs,
      });
      return NextResponse.json({
        sessionId: id, ok: false, error: result.error || "Provider error",
        errorStatus: result.errorStatus, latencyMs: result.latencyMs,
      }, { status: result.errorStatus === 429 ? 429 : 502 });
    }

    await addChatMessage({
      sessionId: id, role: "assistant", content: result.text, model,
      latencyMs: result.latencyMs,
      promptTokens: result.usage?.prompt_tokens ?? null,
      completionTokens: result.usage?.completion_tokens ?? null,
    });
    return NextResponse.json({
      sessionId: id, ok: true, text: result.text, usage: result.usage,
      latencyMs: result.latencyMs, model: result.model || model,
    });
  } catch (e) {
    return NextResponse.json({ error: e?.message || "Gagal mengirim chat" }, { status: 500 });
  }
}

export async function DELETE(request) {
  try {
    const { searchParams } = new URL(request.url);
    const sessionId = searchParams.get("sessionId");
    if (!sessionId) return NextResponse.json({ error: "sessionId wajib" }, { status: 400 });
    await deleteChatSession(sessionId);
    return NextResponse.json({ success: true });
  } catch (e) {
    return NextResponse.json({ error: e?.message || "Gagal menghapus sesi" }, { status: 500 });
  }
}
