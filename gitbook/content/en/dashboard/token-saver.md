# Token Saver

## What it does

Token saving. Its core, **RTK**, is **on by default** and only
compresses **tool_result** content (git/grep/ls/tree/log output and
similar) before it reaches the model. User messages, system
prompts, and error tool results are left untouched by RTK. The
**compression** savers (RTK, Headroom, GCF, context compression,
PXPIPE) are **fail-open**: if compression fails or does not shrink
the text, the original is sent as-is. Prompt-injection features
(Caveman/Ponytail/custom prompt/REA allow) are not compression —
when enabled they deliberately change the system prompt.

**Headroom** is an **optional** external compression proxy — RTK
works without it. Install/start Headroom only if you want that
extra proxy compression.

## Step by step

1. Click **Token Saver**.
2. RTK is already on by default; turn it off only when you need
   tool output verbatim.
3. (Optional) Install and start the Headroom proxy; adjust the
   timeout if needed (default 3000 ms).
4. Caveman/Ponytail/custom prompt only if you actually want an
   extra style prompt injected.
5. The PXPIPE section links to the PXPIPE menu for image-based
   prompt compression.
6. To see cost and smart-routing savings, open [Usage](../usage/)
   — Token Saver only compresses tokens; it does not calculate
   savings.

Per request, a client can bypass all token savers (RTK both
engines, Headroom, GCF, context compression, Caveman, Ponytail,
custom prompt, REA allow, PXPIPE) with the header
`x-yurrouter-token-saver: off` (the legacy alias
`X-9Router-Token-Saver` is also accepted). Persona, guardrails,
cache, and the circuit breaker are not token savers and are not
affected by this header.

## Example

A 500-line `git log` in a tool_result is compressed before the
model sees it — far fewer input tokens.

## Careful

- Compression can drop detail; for verbatim work, turn it off
  temporarily or use the bypass header above.
- **REA allow** (default **off**): strips built-in security-policy
  paragraphs from the system prompt and injects REA guidance into
  every request, for every client. This loosens the model's safety
  guardrails — enable it only if you understand and want that. The
  bypass header above also turns it off for that request.
