/**
 * Unit tests for open-sse/translator/request/openai-to-claude.js
 *
 * Tests cover:
 *  - openaiToClaudeRequest() - OpenAI to Claude request translation
 *  - Response format handling (json_schema, json_object)
 */

import { describe, it, expect } from "vitest";
import { openaiToClaudeRequest } from "../../open-sse/translator/request/openai-to-claude.js";
import { openaiToClaudeResponse } from "../../open-sse/translator/response/openai-to-claude.js";

describe("openaiToClaudeRequest", () => {
  describe("response_format handling", () => {
    it("should inject JSON schema instructions for json_schema type", () => {
      const body = {
        messages: [{ role: "user", content: "What is 2+2?" }],
        response_format: {
          type: "json_schema",
          json_schema: {
            name: "math_response",
            schema: {
              type: "object",
              properties: {
                answer: { type: "number" },
                explanation: { type: "string" }
              },
              required: ["answer", "explanation"]
            }
          }
        }
      };

      const result = openaiToClaudeRequest("claude-sonnet-4.5", body, false);

      // Should have system array with instructions
      expect(result.system).toBeDefined();
      expect(Array.isArray(result.system)).toBe(true);
      
      // Check that system prompt includes schema
      const systemText = result.system
        .filter(s => s.type === "text")
        .map(s => s.text)
        .join("\n");
      
      expect(systemText).toContain("You must respond with valid JSON");
      expect(systemText).toContain("\"answer\"");
      expect(systemText).toContain("\"explanation\"");
      expect(systemText).toContain("Respond ONLY with the JSON object");
    });

    it("should inject basic JSON instructions for json_object type", () => {
      const body = {
        messages: [{ role: "user", content: "Give me a JSON object" }],
        response_format: {
          type: "json_object"
        }
      };

      const result = openaiToClaudeRequest("claude-sonnet-4.5", body, false);

      // Should have system array with instructions
      expect(result.system).toBeDefined();
      expect(Array.isArray(result.system)).toBe(true);
      
      const systemText = result.system
        .filter(s => s.type === "text")
        .map(s => s.text)
        .join("\n");
      
      expect(systemText).toContain("You must respond with valid JSON");
      expect(systemText).toContain("Respond ONLY with a JSON object");
    });

    it("should not modify system prompt when response_format is missing", () => {
      const body = {
        messages: [{ role: "user", content: "Hello" }]
      };

      const result = openaiToClaudeRequest("claude-sonnet-4.5", body, false);

      // Should have system but without JSON instructions
      expect(result.system).toBeDefined();
      
      const systemText = result.system
        .filter(s => s.type === "text")
        .map(s => s.text)
        .join("\n");
      
      // Should NOT contain JSON-specific instructions
      expect(systemText).not.toContain("You must respond with valid JSON");
    });

    it("should preserve existing system messages when adding response_format", () => {
      const body = {
        messages: [
          { role: "system", content: "You are a helpful math tutor." },
          { role: "user", content: "What is 2+2?" }
        ],
        response_format: {
          type: "json_schema",
          json_schema: {
            schema: {
              type: "object",
              properties: {
                result: { type: "number" }
              }
            }
          }
        }
      };

      const result = openaiToClaudeRequest("claude-sonnet-4.5", body, false);

      // Should preserve original system message
      const systemText = result.system
        .filter(s => s.type === "text")
        .map(s => s.text)
        .join("\n");
      
      expect(systemText).toContain("You are a helpful math tutor");
      expect(systemText).toContain("You must respond with valid JSON");
    });
  });

  describe("tool_choice handling", () => {
    const baseBody = {
      messages: [{ role: "user", content: "add a todo" }],
      tools: [{
        type: "function",
        function: { name: "todo_write", description: "write todos", parameters: { type: "object", properties: {} } }
      }]
    };

    const choiceOf = (tc) =>
      openaiToClaudeRequest("claude-sonnet-4.5", { ...baseBody, tool_choice: tc }, false).tool_choice;

    it("converts OpenAI forced tool ({type:'function'}) to Claude {type:'tool'}", () => {
      // Must NOT leak the OpenAI "function" type — Claude only accepts auto|any|tool|none.
      expect(choiceOf({ type: "function", function: { name: "todo_write" } }))
        .toEqual({ type: "tool", name: "todo_write" });
    });

    it("maps string tool_choice values", () => {
      expect(choiceOf("auto")).toEqual({ type: "auto" });
      expect(choiceOf("none")).toEqual({ type: "auto" });
      expect(choiceOf("required")).toEqual({ type: "any" });
    });

    it("passes through Claude-native tool_choice objects unchanged", () => {
      expect(choiceOf({ type: "tool", name: "todo_write" })).toEqual({ type: "tool", name: "todo_write" });
      expect(choiceOf({ type: "any" })).toEqual({ type: "any" });
      expect(choiceOf({ type: "none" })).toEqual({ type: "none" });
    });

    it("never leaks an invalid type (falls back to auto)", () => {
      // Malformed forced choice with no tool name, and unknown types, must not
      // pass an invalid `type` through to Claude.
      expect(choiceOf({ type: "function", function: {} })).toEqual({ type: "auto" });
      expect(choiceOf({ type: "function" })).toEqual({ type: "auto" });
      expect(choiceOf({ type: "bogus" })).toEqual({ type: "auto" });
    });

    it("omits tool_choice entirely when the request has none", () => {
      const result = openaiToClaudeRequest("claude-sonnet-4.5", baseBody, false);
      expect(result.tool_choice).toBeUndefined();
    });
  });

  describe("tool_result is_error", () => {
    // Strict Anthropic parsers (notably Zed cloud.zed.dev/completions) require
    // `is_error` as a non-optional bool on every tool_result block.
    const toolHistory = (toolMsg) => ({
      messages: [
        { role: "user", content: "list files" },
        {
          role: "assistant",
          content: null,
          tool_calls: [{
            id: "call_1",
            type: "function",
            function: { name: "list_dir", arguments: "{}" },
          }],
        },
        toolMsg,
      ],
    });

    const toolResultsOf = (body) =>
      openaiToClaudeRequest("claude-sonnet-4.5", body, true).messages
        .flatMap((m) => (Array.isArray(m.content) ? m.content : []))
        .filter((b) => b.type === "tool_result");

    it("always emits is_error:false on OpenAI role=tool messages", () => {
      const results = toolResultsOf(toolHistory({
        role: "tool",
        tool_call_id: "call_1",
        content: "ok",
      }));
      expect(results).toHaveLength(1);
      expect(results[0]).toMatchObject({
        type: "tool_result",
        tool_use_id: "call_1",
        content: "ok",
        is_error: false,
      });
      expect(Object.prototype.hasOwnProperty.call(results[0], "is_error")).toBe(true);
    });

    it("preserves is_error:true from OpenAI role=tool extensions", () => {
      const results = toolResultsOf(toolHistory({
        role: "tool",
        tool_call_id: "call_1",
        content: "boom",
        is_error: true,
      }));
      expect(results[0].is_error).toBe(true);
    });

    it("always emits is_error on Claude-shaped tool_result passthrough", () => {
      const results = toolResultsOf({
        messages: [{
          role: "user",
          content: [{ type: "tool_result", tool_use_id: "call_1", content: "ok" }],
        }],
      });
      expect(results).toHaveLength(1);
      expect(results[0].is_error).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(results[0], "is_error")).toBe(true);
    });

    it("maps status:error to is_error:true", () => {
      const results = toolResultsOf(toolHistory({
        role: "tool",
        tool_call_id: "call_1",
        content: "failed",
        status: "error",
      }));
      expect(results[0].is_error).toBe(true);
    });
  });
});

describe("openaiToClaudeResponse", () => {
  it("omits empty Read pages tool argument before emitting Claude input deltas", () => {
    const state = { toolCalls: new Map() };
    const chunk = {
      id: "chatcmpl-test",
      model: "gpt-test",
      choices: [{
        finish_reason: "tool_calls",
        delta: {
          tool_calls: [{
            index: 0,
            id: "call_read",
            function: {
              name: "Read",
              arguments: JSON.stringify({
                file_path: "/tmp/example.txt",
                offset: 0,
                limit: 120,
                pages: ""
              })
            }
          }]
        }
      }]
    };

    const result = openaiToClaudeResponse(chunk, state);
    const inputDelta = result.find(event => event.delta?.type === "input_json_delta");

    expect(inputDelta).toBeDefined();
    expect(JSON.parse(inputDelta.delta.partial_json)).toEqual({
      file_path: "/tmp/example.txt",
      offset: 0,
      limit: 120
    });
  });

  describe("id-less streaming tool-call deltas", () => {
    const run = (chunks) => {
      const state = { toolCalls: new Map() };
      const events = chunks.flatMap(chunk => openaiToClaudeResponse(chunk, state) || []);
      return { state, events };
    };

    it("registers the tool_use block with a minted id when the first delta has name but no id", () => {
      const args = JSON.stringify({ city: "Jakarta" });
      const { state, events } = run([{
        id: "chatcmpl-test",
        model: "llama-local",
        choices: [{
          finish_reason: "tool_calls",
          delta: {
            tool_calls: [{
              index: 0,
              function: { name: "get_weather", arguments: args }
            }]
          }
        }]
      }]);

      const start = events.find(e => e.type === "content_block_start");
      expect(start).toBeDefined();
      expect(start.content_block.type).toBe("tool_use");
      expect(start.content_block.name).toBe("get_weather");
      expect(start.content_block.id).toMatch(/^[a-zA-Z0-9_-]+$/);
      expect(start.content_block.input).toEqual({});
      expect(state.toolCalls.get(0).id).toBe(start.content_block.id);

      const inputDelta = events.find(e => e.delta?.type === "input_json_delta");
      expect(inputDelta).toBeDefined();
      expect(inputDelta.index).toBe(start.index);
      expect(inputDelta.delta.partial_json).toBe(args);

      expect(events.some(e => e.type === "content_block_stop" && e.index === start.index)).toBe(true);
      const messageDelta = events.find(e => e.type === "message_delta");
      expect(messageDelta.delta.stop_reason).toBe("tool_use");
    });

    it("buffers arguments from later id-less deltas into the registered block", () => {
      const { events } = run([
        {
          id: "chatcmpl-test",
          model: "llama-local",
          choices: [{
            finish_reason: null,
            delta: {
              tool_calls: [{
                index: 0,
                function: { name: "search", arguments: '{"q":' }
              }]
            }
          }]
        },
        {
          id: "chatcmpl-test",
          model: "llama-local",
          choices: [{
            finish_reason: "stop",
            delta: {
              tool_calls: [{
                index: 0,
                function: { arguments: '"x"}' }
              }]
            }
          }]
        }
      ]);

      const starts = events.filter(e => e.type === "content_block_start");
      expect(starts).toHaveLength(1);
      const inputDeltas = events.filter(e => e.delta?.type === "input_json_delta");
      expect(inputDeltas).toHaveLength(1);
      expect(inputDeltas[0].delta.partial_json).toBe('{"q":"x"}');
      expect(inputDeltas[0].index).toBe(starts[0].index);
      expect(events.find(e => e.type === "message_delta").delta.stop_reason).toBe("tool_use");
    });

    it("drops arguments-only deltas for an index that has neither registration nor a name", () => {
      const { state, events } = run([{
        id: "chatcmpl-test",
        model: "llama-local",
        choices: [{
          finish_reason: "tool_calls",
          delta: {
            tool_calls: [{
              index: 0,
              function: { arguments: '{"orphan":true}' }
            }]
          }
        }]
      }]);

      expect(events.some(e => e.type === "content_block_start")).toBe(false);
      expect(events.some(e => e.delta?.type === "input_json_delta")).toBe(false);
      expect(state.toolCalls.size).toBe(0);
    });

    it("mints distinct valid ids for multiple id-less tool calls in one chunk", () => {
      const { state, events } = run([{
        id: "chatcmpl-test",
        model: "llama-local",
        choices: [{
          finish_reason: "tool_calls",
          delta: {
            tool_calls: [
              { index: 0, function: { name: "read_file", arguments: '{"path":"a"}' } },
              { index: 1, function: { name: "write_file", arguments: '{"path":"b"}' } }
            ]
          }
        }]
      }]);

      const starts = events.filter(e => e.type === "content_block_start");
      expect(starts).toHaveLength(2);
      expect(starts.map(s => s.content_block.name)).toEqual(["read_file", "write_file"]);
      for (const start of starts) {
        expect(start.content_block.id).toMatch(/^[a-zA-Z0-9_-]+$/);
      }
      expect(starts[0].content_block.id).not.toBe(starts[1].content_block.id);
      expect(state.toolCalls.get(0).id).toBe(starts[0].content_block.id);
      expect(state.toolCalls.get(1).id).toBe(starts[1].content_block.id);

      const inputDeltas = events.filter(e => e.delta?.type === "input_json_delta");
      expect(inputDeltas).toHaveLength(2);
      expect(inputDeltas.find(d => d.index === starts[0].index).delta.partial_json).toBe('{"path":"a"}');
      expect(inputDeltas.find(d => d.index === starts[1].index).delta.partial_json).toBe('{"path":"b"}');
    });

    it("strips the legacy proxy_ prefix from an id-less tool name and preserves caller ids", () => {
      const idless = run([{
        id: "chatcmpl-test",
        model: "llama-local",
        choices: [{
          finish_reason: "tool_calls",
          delta: {
            tool_calls: [{
              index: 0,
              function: { name: "proxy_Read", arguments: '{"file_path":"/tmp/a.txt","pages":""}' }
            }]
          }
        }]
      }]);
      const start = idless.events.find(e => e.type === "content_block_start");
      expect(start.content_block.name).toBe("Read");
      expect(JSON.parse(idless.events.find(e => e.delta?.type === "input_json_delta").delta.partial_json))
        .toEqual({ file_path: "/tmp/a.txt" });

      const withId = run([{
        id: "chatcmpl-test",
        model: "gpt-test",
        choices: [{
          finish_reason: "tool_calls",
          delta: {
            tool_calls: [{
              index: 0,
              id: "call_upstream_id",
              function: { name: "lookup", arguments: "{}" }
            }]
          }
        }]
      }]);
      expect(withId.events.find(e => e.type === "content_block_start").content_block.id)
        .toBe("call_upstream_id");
    });
  });
});
