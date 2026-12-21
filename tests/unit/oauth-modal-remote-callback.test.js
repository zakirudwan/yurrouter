// @vitest-environment jsdom
// @vitest-environment-options { "url": "https://router.example:8443/" }
//
// OAuth callback remote (21 Des 2026): dashboard remote, browser user
// diarahkan ke callback loopback (127.0.0.1 proxy trae/windsurf,
// localhost:<appPort> auth-code) yang gagal dimuat di mesin user.
// Paste callback URL harus terlihat SELAMA waiting (bukan hanya popup
// blocked), teks remote eksplisit, error paste inline tanpa membunuh
// poll, sukses manual vs poll-status tepat sekali (exchange +
// onSuccess + stop-proxy), dan postMessage origin diparse hostname
// persis (localhost.evil.example ditolak).
//
// Komponen asli (OAuthModal + Modal/Button/Input dari barrel yang
// di-mock sempit ke implementasi aslinya); boundary yang di-mock
// hanya fetch + window.open + timer.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React, { act } from "react";
import { createRoot } from "react-dom/client";

vi.mock("@/shared/components", async () => {
  const [{ default: Modal }, { default: Button }, { default: Input }] =
    await Promise.all([
      import("../../src/shared/components/Modal.js"),
      import("../../src/shared/components/Button.js"),
      import("../../src/shared/components/Input.js"),
    ]);
  return { Modal, Button, Input };
});

const { default: OAuthModal } = await import(
  "../../src/shared/components/OAuthModal.js"
);

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const jsonRes = (body, { ok = true, status = 200 } = {}) => ({
  ok,
  status,
  json: async () => body,
});

function deferred() {
  let resolve;
  const promise = new Promise((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

let roots = [];
let openResult;

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  openResult = { closed: false };
  vi.spyOn(window, "open").mockImplementation(() => openResult);
  vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(async () => {
  for (const { root, container } of roots) {
    await act(async () => {
      root.unmount();
    });
    container.remove();
  }
  roots = [];
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function flush(ms = 0) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

// handlers.poll(callIndex) / handlers.exchange(body) boleh mengembalikan
// response atau promise response (race terkendali).
async function renderModal(provider, handlers = {}) {
  const onSuccess = vi.fn();
  const onClose = vi.fn();
  let pollCalls = 0;
  let authorizeCalls = 0;
  const fetchMock = vi.fn(async (url, opts) => {
    const u = String(url);
    if (u.includes("/ide-status")) return jsonRes({ installed: true });
    if (u.includes("/start-proxy")) {
      return jsonRes({
        success: true,
        callbackUrl: "http://127.0.0.1:54321/callback",
      });
    }
    if (u.includes("/authorize")) {
      authorizeCalls += 1;
      return jsonRes({
        authUrl: `https://provider.example/${provider}/auth`,
        state: `state-${authorizeCalls}`,
        codeVerifier: `verifier-${authorizeCalls}`,
      });
    }
    if (u.includes("/register-session")) return jsonRes({ success: true });
    if (u.includes("/poll-status")) {
      pollCalls += 1;
      return handlers.poll
        ? handlers.poll(pollCalls)
        : jsonRes({ status: "pending" });
    }
    if (u.includes("/exchange")) {
      const body = JSON.parse(opts.body);
      return handlers.exchange
        ? handlers.exchange(body)
        : jsonRes({ success: true });
    }
    if (u.includes("/stop-proxy")) return jsonRes({ success: true });
    throw new Error(`unexpected fetch: ${u}`);
  });
  vi.stubGlobal("fetch", fetchMock);

  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  roots.push({ root, container });
  await act(async () => {
    root.render(
      React.createElement(OAuthModal, {
        isOpen: true,
        provider,
        providerInfo: { name: provider },
        onSuccess,
        onClose,
      })
    );
    await vi.advanceTimersByTimeAsync(0);
  });
  await flush(0);
  await flush(0);

  const callsTo = (needle) =>
    fetchMock.mock.calls.filter(([u]) => String(u).includes(needle));
  return { container, root, onSuccess, onClose, fetchMock, callsTo };
}

function pasteInput(container) {
  return [...container.querySelectorAll("input")].find((i) =>
    (i.placeholder || "").includes("127.0.0.1")
  );
}

function buttonByText(container, text) {
  return [...container.querySelectorAll("button")].find(
    (b) => b.textContent.trim() === text
  );
}

async function setInputValue(input, value) {
  const setter = Object.getOwnPropertyDescriptor(
    window.HTMLInputElement.prototype,
    "value"
  ).set;
  await act(async () => {
    setter.call(input, value);
    input.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
}

async function click(el) {
  await act(async () => {
    el.click();
    await vi.advanceTimersByTimeAsync(0);
  });
  await flush(0);
}

const CALLBACK_URL = "http://127.0.0.1:54321/callback?code=abc&state=state-1";

describe("OAuthModal proxy waiting paste callback (remote)", () => {
  it.each(["trae", "windsurf"])(
    "%s waiting: paste callback terlihat, teks remote 127.0.0.1, Connect disabled kosong",
    async (provider) => {
      const { container } = await renderModal(provider);
      expect(container.textContent).toContain(
        "Waiting for browser authorization"
      );
      const input = pasteInput(container);
      expect(input, "input paste callback saat waiting").toBeTruthy();
      expect(container.textContent).toContain("127.0.0.1");
      expect(container.textContent).toMatch(/address bar/i);
      const connect = buttonByText(container, "Connect");
      expect(connect).toBeTruthy();
      expect(connect.disabled).toBe(true);
      await setInputValue(input, CALLBACK_URL);
      expect(buttonByText(container, "Connect").disabled).toBe(false);
    }
  );

  it("paste sukses saat poll in-flight: exchange/onSuccess/stop-proxy tepat sekali", async () => {
    const pollGate = deferred();
    const { container, onSuccess, callsTo } = await renderModal("trae", {
      poll: () => pollGate.promise,
    });
    await flush(1500); // poll tick jalan, fetch poll-status pending
    expect(callsTo("/poll-status")).toHaveLength(1);

    await setInputValue(pasteInput(container), CALLBACK_URL);
    await click(buttonByText(container, "Connect"));
    expect(container.textContent).toContain("Connected Successfully!");
    expect(callsTo("/exchange")).toHaveLength(1);
    expect(onSuccess).toHaveBeenCalledTimes(1);
    expect(callsTo("/stop-proxy")).toHaveLength(1);

    // Poll yang tadi in-flight kini done: tidak boleh sukses kedua.
    pollGate.resolve(jsonRes({ status: "done" }));
    await flush(0);
    await flush(3000);
    expect(callsTo("/exchange")).toHaveLength(1);
    expect(onSuccess).toHaveBeenCalledTimes(1);
    expect(callsTo("/stop-proxy")).toHaveLength(1);
  });

  it("poll done duluan: sukses sekali, paste hilang, exchange nol, stop sekali", async () => {
    const { container, onSuccess, callsTo } = await renderModal("windsurf", {
      poll: () => jsonRes({ status: "done" }),
    });
    expect(pasteInput(container)).toBeTruthy();
    await flush(1500);
    expect(container.textContent).toContain("Connected Successfully!");
    expect(pasteInput(container)).toBeFalsy();
    expect(callsTo("/exchange")).toHaveLength(0);
    expect(onSuccess).toHaveBeenCalledTimes(1);
    expect(callsTo("/stop-proxy")).toHaveLength(1);
    await flush(4500);
    expect(onSuccess).toHaveBeenCalledTimes(1);
    expect(callsTo("/stop-proxy")).toHaveLength(1);
  });

  it("exchange paste pending lalu poll done: klaim sinkron menahan sukses ganda", async () => {
    const exchangeGate = deferred();
    const { container, onSuccess, callsTo } = await renderModal("trae", {
      poll: () => jsonRes({ status: "done" }),
      exchange: () => exchangeGate.promise,
    });
    await setInputValue(pasteInput(container), CALLBACK_URL);
    await click(buttonByText(container, "Connect"));
    // Exchange masih pending; poll tick done tiba di tengah.
    await flush(1500);
    expect(onSuccess).not.toHaveBeenCalled();
    exchangeGate.resolve(jsonRes({ success: true }));
    await flush(0);
    expect(container.textContent).toContain("Connected Successfully!");
    expect(callsTo("/exchange")).toHaveLength(1);
    expect(onSuccess).toHaveBeenCalledTimes(1);
    expect(callsTo("/stop-proxy")).toHaveLength(1);
  });

  it("URL salah 400: error inline, waiting tetap, poll retry hidup sampai done", async () => {
    let pollStatus = "pending";
    const { container, onSuccess, callsTo } = await renderModal("trae", {
      poll: () => jsonRes({ status: pollStatus }),
      exchange: () =>
        jsonRes(
          { error: "Invalid callback URL" },
          { ok: false, status: 400 }
        ),
    });
    await setInputValue(pasteInput(container), "http://127.0.0.1:54321/nope");
    await click(buttonByText(container, "Connect"));
    expect(container.textContent).toContain("Invalid callback URL");
    expect(container.textContent).toContain(
      "Waiting for browser authorization"
    );
    expect(container.textContent).not.toContain("Connection Failed");
    expect(pasteInput(container)).toBeTruthy();
    expect(onSuccess).not.toHaveBeenCalled();
    expect(callsTo("/stop-proxy")).toHaveLength(0);

    pollStatus = "done";
    await flush(1600);
    expect(container.textContent).toContain("Connected Successfully!");
    expect(onSuccess).toHaveBeenCalledTimes(1);
    expect(callsTo("/stop-proxy")).toHaveLength(1);
  });

  it("popup blocked utuh: teks popup blocked + paste sukses", async () => {
    openResult = null;
    const { container, onSuccess, callsTo } = await renderModal("windsurf");
    expect(container.textContent).toContain("Popup was blocked");
    const input = pasteInput(container);
    expect(input).toBeTruthy();
    await setInputValue(input, CALLBACK_URL);
    await click(buttonByText(container, "Connect"));
    expect(container.textContent).toContain("Connected Successfully!");
    expect(callsTo("/exchange")).toHaveLength(1);
    expect(onSuccess).toHaveBeenCalledTimes(1);
    expect(callsTo("/stop-proxy")).toHaveLength(1);
  });

  it("poll error -> Try Again -> poll done: poll hidup lagi, sukses tepat sekali", async () => {
    const { container, onSuccess, callsTo } = await renderModal("trae", {
      poll: (call) =>
        call === 1
          ? jsonRes({ status: "error", error: "proxy boom" })
          : jsonRes({ status: "done" }),
    });
    await flush(1500);
    expect(container.textContent).toContain("Connection Failed");
    expect(container.textContent).toContain("proxy boom");
    expect(onSuccess).not.toHaveBeenCalled();

    await click(buttonByText(container, "Try Again"));
    // Flow baru (state-2): poll-status wajib jalan lagi walau klaim
    // callback flow lama (error) masih terpasang saat effect poll
    // pertama kali jalan untuk authData baru.
    await flush(1500);
    expect(callsTo("/poll-status").length).toBeGreaterThanOrEqual(2);
    expect(String(callsTo("/poll-status")[1][0])).toContain("state=state-2");
    expect(container.textContent).toContain("Connected Successfully!");
    expect(onSuccess).toHaveBeenCalledTimes(1);
    expect(callsTo("/exchange")).toHaveLength(0);
    expect(callsTo("/stop-proxy")).toHaveLength(1);
    await flush(4500);
    expect(onSuccess).toHaveBeenCalledTimes(1);
  });

  it("paste-token tab utuh: token langsung exchange sukses", async () => {
    const { container, onSuccess, callsTo } = await renderModal("trae");
    const tab = [...container.querySelectorAll("button")].find((b) =>
      b.textContent.includes("Paste token")
    );
    await click(tab);
    const input = [...container.querySelectorAll("input")].find((i) =>
      (i.placeholder || "").includes("Cloud-IDE-JWT")
    );
    expect(input).toBeTruthy();
    await setInputValue(input, "jwt-token-123");
    await click(buttonByText(container, "Connect"));
    expect(container.textContent).toContain("Connected Successfully!");
    const exchanges = callsTo("/exchange");
    expect(exchanges).toHaveLength(1);
    expect(JSON.parse(exchanges[0][1].body)).toEqual({ code: "jwt-token-123" });
    expect(onSuccess).toHaveBeenCalledTimes(1);
  });

  it("paste-token dobel klik + poll done saat exchange pending: exchange/onSuccess sekali", async () => {
    const exchangeGate = deferred();
    const { container, onSuccess, callsTo } = await renderModal("trae", {
      poll: () => jsonRes({ status: "done" }),
      exchange: () => exchangeGate.promise,
    });
    const tab = [...container.querySelectorAll("button")].find((b) =>
      b.textContent.includes("Paste token")
    );
    await click(tab);
    const input = [...container.querySelectorAll("input")].find((i) =>
      (i.placeholder || "").includes("Cloud-IDE-JWT")
    );
    await setInputValue(input, "jwt-token-123");
    await click(buttonByText(container, "Connect"));
    // Klik kedua selagi exchange pending tidak boleh exchange kedua.
    await click(buttonByText(container, "Connect"));
    expect(callsTo("/exchange")).toHaveLength(1);
    // Poll browser-flow done di tengah: klaim paste-token menahan
    // onSuccess ganda.
    await flush(1500);
    expect(onSuccess).not.toHaveBeenCalled();
    exchangeGate.resolve(jsonRes({ success: true }));
    await flush(0);
    expect(container.textContent).toContain("Connected Successfully!");
    expect(callsTo("/exchange")).toHaveLength(1);
    expect(onSuccess).toHaveBeenCalledTimes(1);
  });

  it("paste callback error tanpa pesan: alert fallback tidak kosong, waiting tetap", async () => {
    const { container, onSuccess } = await renderModal("trae", {
      exchange: () => jsonRes({}, { ok: false, status: 400 }),
    });
    await setInputValue(pasteInput(container), CALLBACK_URL);
    await click(buttonByText(container, "Connect"));
    const alert = container.querySelector('[role="alert"]');
    expect(alert, "alert error inline").toBeTruthy();
    expect(alert.textContent.trim().length).toBeGreaterThan(0);
    expect(container.textContent).toContain(
      "Waiting for browser authorization"
    );
    expect(onSuccess).not.toHaveBeenCalled();
  });
});

describe("OAuthModal auth-code remote (antigravity)", () => {
  it("placeholder localhost:appPort + teks remote Step 2", async () => {
    const { container } = await renderModal("antigravity");
    const input = [...container.querySelectorAll("input")].find(
      (i) => i.placeholder === "http://localhost:8443/callback?code=..."
    );
    expect(input, "placeholder localhost:8443").toBeTruthy();
    expect(container.textContent).toContain("Step 2");
    expect(container.textContent).toMatch(/address bar/i);
    expect(container.textContent).toMatch(/localhost/i);
  });

  it("postMessage origin localhost.evil.example ditolak", async () => {
    const { onSuccess, callsTo } = await renderModal("antigravity");
    await act(async () => {
      window.dispatchEvent(
        new window.MessageEvent("message", {
          origin: "https://localhost.evil.example",
          data: {
            type: "oauth_callback",
            data: { code: "evil-code", state: "state-1" },
          },
        })
      );
      await vi.advanceTimersByTimeAsync(0);
    });
    await flush(0);
    expect(callsTo("/exchange")).toHaveLength(0);
    expect(onSuccess).not.toHaveBeenCalled();
  });

  it.each([
    "http://127.0.0.1:8443",
    "http://localhost:8443",
    "https://router.example:8443",
  ])("postMessage origin %s diterima exchange sekali", async (origin) => {
    const { container, onSuccess, callsTo } = await renderModal("antigravity");
    await act(async () => {
      window.dispatchEvent(
        new window.MessageEvent("message", {
          origin,
          data: {
            type: "oauth_callback",
            data: { code: "good-code", state: "state-1" },
          },
        })
      );
      await vi.advanceTimersByTimeAsync(0);
    });
    await flush(0);
    const exchanges = callsTo("/exchange");
    expect(exchanges).toHaveLength(1);
    expect(JSON.parse(exchanges[0][1].body)).toMatchObject({
      code: "good-code",
      redirectUri: "http://localhost:8443/callback",
    });
    expect(container.textContent).toContain("Connected Successfully!");
    expect(onSuccess).toHaveBeenCalledTimes(1);
  });
});
