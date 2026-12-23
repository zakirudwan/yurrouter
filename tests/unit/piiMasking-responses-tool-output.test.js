// YurRouter keamanan PII: output tool Responses API ikut di-mask (bukan
// verbatim) — mengikuti batch selektif audit OmniRoute (responsesToolOutput).
// Chat Completions role:"tool" tetap verbatim di tests/unit/piiMasking.test.js.
import { describe, expect, it } from "vitest";
import { maskRequestBody, unmaskText, createMaskContext, maskTextWithContext } from "@/lib/yur/piiMasking";

describe("maskRequestBody — Responses tool output masking", () => {
  it("semua carrier output tool di-mask, struktur/JSON tetap utuh", () => {
    const body = {
      input: [
        { type: "function_call_output", call_id: "c1", output: "email a@b.com" },
        {
          type: "custom_tool_call_output",
          call_id: "c2",
          output: JSON.stringify({ output: "a@b.com", metadata: { exit_code: 0 } }),
        },
        { type: "local_shell_call_output", call_id: "c3", output: "a@b.com" },
        {
          type: "shell_call_output",
          call_id: "c4",
          output: [{ stdout: "a@b.com", stderr: "b@c.com", outcome: "success" }],
        },
        { type: "apply_patch_call_output", call_id: "c5", output: "a@b.com" },
        { type: "mcp_call", id: "m1", output: "a@b.com", error: "c@d.com" },
        { type: "file_search_call", id: "f1", results: [{ text: "a@b.com", file_id: "file-1" }] },
        { type: "code_interpreter_call", id: "ci1", outputs: [{ type: "logs", logs: "a@b.com" }] },
      ],
    };
    const ctx = maskRequestBody(body);
    expect(ctx).not.toBeNull();
    const [fn, custom, localShell, shell, patch, mcp, search, code] = body.input;

    expect(fn.call_id).toBe("c1");
    expect(fn.output).toBe("email [EMAIL_1]");
    expect(custom.call_id).toBe("c2");
    const customParsed = JSON.parse(custom.output);
    expect(customParsed.output).toBe("[EMAIL_1]");
    expect(customParsed.metadata.exit_code).toBe(0);
    expect(localShell.output).toBe("[EMAIL_1]");
    expect(shell.output[0]).toEqual({ stdout: "[EMAIL_1]", stderr: "[EMAIL_2]", outcome: "success" });
    expect(patch.output).toBe("[EMAIL_1]");
    expect(mcp.output).toBe("[EMAIL_1]");
    expect(mcp.error).toBe("[EMAIL_3]");
    expect(search.results[0].text).toBe("[EMAIL_1]");
    expect(search.results[0].file_id).toBe("file-1");
    expect(code.outputs[0].type).toBe("logs");
    expect(code.outputs[0].logs).toBe("[EMAIL_1]");

    // Placeholder yang sama untuk PII yang sama; unmask balik ke aslinya.
    expect(unmaskText(body.input[0].output, ctx)).toBe("email a@b.com");
    expect(unmaskText(body.input[3].output[0].stderr, ctx)).toBe("b@c.com");
    expect(unmaskText(body.input[5].error, ctx)).toBe("c@d.com");
  });

  it("custom_tool_call_output wrapper JSON rusak -> string asli di-mask (fail-open)", () => {
    const body = {
      input: [{ type: "custom_tool_call_output", call_id: "c1", output: "{bukan json a@b.com" }],
    };
    const ctx = maskRequestBody(body);
    expect(ctx).not.toBeNull();
    expect(body.input[0].output).toBe("{bukan json [EMAIL_1]");
  });

  it("nilai media/opaque tidak diubah, nilai teks pendek tetap di-mask", () => {
    const longBlob = "A".repeat(300);
    const dataUrl = `data:image/png;base64,${"B".repeat(300)}`;
    const body = {
      input: [
        {
          type: "function_call_output",
          call_id: "c1",
          output: {
            image_url: dataUrl,
            data: longBlob,
            short_labeled_image_url: "a@b.com",
            nested: { data: "a@b.com" },
          },
        },
      ],
    };
    const ctx = maskRequestBody(body);
    expect(ctx).not.toBeNull();
    const out = body.input[0].output;
    expect(out.image_url).toBe(dataUrl);
    expect(out.data).toBe(longBlob);
    // Label "image_url"/"data" pada nilai pendek bukan penentu: tetap dianggap teks.
    expect(out.short_labeled_image_url).toBe("[EMAIL_1]");
    expect(out.nested.data).toBe("[EMAIL_1]");
  });

  it("objek bersarang dalam (20.000 level) tidak stack overflow dan tetap di-mask", () => {
    const root = {};
    let cur = root;
    for (let i = 0; i < 20000; i += 1) {
      cur.next = {};
      cur = cur.next;
    }
    cur.note = "hubungi a@b.com";
    const body = { input: [{ type: "function_call_output", call_id: "c1", output: root }] };
    expect(() => maskRequestBody(body)).not.toThrow();
    let walk = body.input[0].output;
    for (let i = 0; i < 20000; i += 1) walk = walk.next;
    expect(walk.note).toBe("hubungi [EMAIL_1]");
  });

  it("tanpa PII di output tool -> ctx tetap null", () => {
    expect(
      maskRequestBody({ input: [{ type: "function_call_output", call_id: "c1", output: "{\"ok\":true}" }] }),
    ).toBeNull();
  });

  it("Chat Completions role tool tetap verbatim", () => {
    const body = { messages: [{ role: "tool", tool_call_id: "c1", content: "hasil tool a@b.com" }] };
    expect(maskRequestBody(body)).toBeNull();
    expect(body.messages[0].content).toBe("hasil tool a@b.com");
  });

  it("ctx dari maskTextWithContext tetap bisa unmask output tool", () => {
    const ctx = createMaskContext();
    maskTextWithContext("a@b.com", [], ctx);
    const body = { input: [{ type: "function_call_output", call_id: "c1", output: "a@b.com" }] };
    const bodyCtx = maskRequestBody(body);
    expect(bodyCtx).not.toBeNull();
    expect(body.input[0].output).toBe("[EMAIL_1]");
    expect(unmaskText(body.input[0].output, bodyCtx)).toBe("a@b.com");
  });

  it("custom_tool_call_output wrapper: field saudara ikut di-mask; wrapper tanpa PII tidak diubah formatnya", () => {
    const withPii = {
      input: [
        {
          type: "custom_tool_call_output",
          call_id: "c1",
          output: JSON.stringify({ output: "ok", metadata: { email: "a@b.com", exit_code: 0 } }),
        },
      ],
    };
    const ctx = maskRequestBody(withPii);
    expect(ctx).not.toBeNull();
    expect(JSON.parse(withPii.input[0].output)).toEqual({
      output: "ok",
      metadata: { email: "[EMAIL_1]", exit_code: 0 },
    });

    const raw = '{ "output": "ok", "meta": 1 }';
    const clean = { input: [{ type: "custom_tool_call_output", call_id: "c2", output: raw }] };
    expect(maskRequestBody(clean)).toBeNull();
    expect(clean.input[0].output).toBe(raw);
  });

  it("data URL base64 tanpa media type (data:;base64,...) tetap opaque", () => {
    const blob = `data:;base64,${"A".repeat(230)}3271011501900001`;
    const body = { input: [{ type: "function_call_output", call_id: "c1", output: blob }] };
    expect(maskRequestBody(body)).toBeNull();
    expect(body.input[0].output).toBe(blob);
  });

  it("nilai type berupa nama part/MIME tidak ikut pola kustom", () => {
    const body = {
      input: [
        { type: "function_call_output", call_id: "c1", output: { type: "image/png", note: "image a@b.com" } },
      ],
    };
    const ctx = maskRequestBody(body, ["image"]);
    expect(ctx).not.toBeNull();
    expect(body.input[0].output.type).toBe("image/png");
    expect(body.input[0].output.note).toBe("[CUSTOM_1] [EMAIL_1]");
  });
});
