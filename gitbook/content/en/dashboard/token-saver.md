# Token Saver

## What it does

Token saving. Its core, **RTK**, is **on by default** and only
compresses **tool_result** content (git/grep/ls/tree/log output and
similar) before it reaches the model. User messages, system
prompts, and error tool results are left untouched by RTK. Every
saver is **fail-open**: if compression fails or does not shrink the
text, the original is sent as-is.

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
6. Watch tokens saved and the estimated rupiah savings.

Per request, a client can bypass all token savers (RTK, Headroom,
Caveman, Ponytail, custom prompt, PXPIPE) with the header
`x-yurrouter-token-saver: off` (the legacy alias
`X-9Router-Token-Saver` is also accepted).

## Example

A 500-line `git log` in a tool_result is compressed before the
model sees it — far fewer input tokens.

## Careful

- Compression can drop detail; for verbatim work, turn it off
  temporarily or use the bypass header above.
- **REA allow**: strips built-in security-policy paragraphs from
  the system prompt and injects REA guidance into every request,
  for every client. This loosens the model's safety guardrails —
  enable it only if you understand and want that.
