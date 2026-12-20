# Persona

## What Persona does

Persona inserts a prompt preset you wrote yourself into matching
requests, so the same style or instruction does not have to be retyped
in every client. A preset is attached through a binding to one of five
scopes — `global`, `apiKey`, `combo`, `provider`, `model` — or matches
through a keyword. There is no built-in preset: the card shows that no
preset exists yet until you fill one in, and YurRouter ships no
ready-made persona text.

The card is titled **Prompt Injection / Persona semua scope**
(prompt injection / persona for all scopes) on the
[Settings](../settings/) (Profile) page, directly below the **Fitur (feature flag)**
card where its flag is turned on. The dashboard labels below are the
original Indonesian labels as they appear on screen, with an English
gloss in parentheses.

## Before you begin: turn on the Persona flag

The `persona` flag is **OFF** by default. No persona is applied until
you turn that flag on in the **Fitur (feature flag)** card on the
[Settings](../settings/) page, even if presets and bindings are already
saved. Pressing **Simpan persona** (save persona) only saves presets
and bindings — saving does **not** turn the flag on. Safe order:
create a preset, attach it to a scope, press **Simpan persona**
(save persona), then turn on the **Persona** flag in the **Fitur (feature flag)** card
above it. Turning the flag off again stops every persona without
deleting your presets or bindings.

## Create a preset

1. On the **Prompt Injection / Persona semua scope** card, press
   **+ Tambah preset** (add preset).
2. Fill in **Nama preset** (preset name, the name you read, e.g.
   Jawab ringkas) and **Id preset** (preset id, a short unique key,
   e.g. `ringkas`). An empty id is generated from the name; an id used
   twice is rejected on save.
3. Fill in **Prompt persona (system terdepan)** (persona prompt,
   leading system text) with the persona text. The prompt is capped
   at 32000 characters.
4. Choose **Posisi** (position) and **Mode** (mode), covered in their
   own sections below. The default **Mode** (mode) is
   **System prompt**.
5. Press **Simpan persona** (save persona).

At most 50 presets are stored. A preset without a prompt (and not in
chat-script mode) is rejected on save, not silently dropped.

## Attach a preset to a scope

A binding attaches one preset to one key in one scope. In each scope
section, press that scope's add-binding button, fill in the key,
choose the **Preset**, then set **Aktif** (active) and **Eksklusif**
(exclusive):

- **Global** (the `global` scope): every request is affected. The
  binding key is `*`.
- **Per API key** (per API key, the `apiKey` scope): only that key is
  affected. The binding key is the key id from the Endpoint page.
- **Per combo** (per combo, the `combo` scope): everything in that
  combo is affected. The binding key is the combo name.
- **Per provider** (per provider, the `provider` scope): every model
  of that provider is affected. The binding key is the provider id.
- **Per model** (per model, the `model` scope): only that model is
  affected. The binding key is exactly `provider/model`.

At most 200 bindings per scope. A binding without a key, a duplicate
key within one scope, or a binding to a preset that does not exist is
rejected on save. **Aktif** (active) off means that binding refuses
persona (see the next two sections — the effect differs between
stacking off and on). **Eksklusif** (exclusive) only applies while
stacking is on.

Each scope also has a **Scope aktif** (scope active) switch
(`scopeEnabled`). Turning it off skips that scope only; it is **not**
an opt-out (the difference is explained in the stacking section).

## How the winner is decided with stacking off

The **Tumpuk (stacking) semua scope aktif** (stack all active scopes)
switch off is the default. Only **one** winner is applied, chosen by
priority:

`combo > provider > model > apiKey > global > keyword`

The highest-priority matching binding decides. Important: that
deciding binding still blocks the scopes below it and keyword even
when it is itself ineligible — for example a combo binding whose
**Aktif** (active) is off, that points at a missing preset, or whose
preset is excluded means **no persona at all** for that request, not
a fall-through to the provider binding. So a disabled binding in a
high scope is how you refuse persona from lower scopes.

**Eksklusif** (exclusive) is ignored while stacking is off; the value
can be prepared ahead and only takes effect once stacking is turned
on. A scope whose **Scope aktif** (scope active) is off is skipped,
so a lower scope can still decide.

Example: a combo binding points at preset A and a provider binding
points at preset B, and both match. Only A is applied. If that combo
binding is disabled (**Aktif** (active) off), nothing is applied — B
does not replace it.

## Stack layers with stacking on

Turn on **Tumpuk (stacking) semua scope aktif** (stack all active
scopes) so every matching layer is inserted in order:

`global → apiKey → combo → provider → model → keyword`

Three rules that are easy to confuse:

- **A matching disabled binding is a total opt-out while its scope is active.**
  Even one matching binding with **Aktif** (active) off cancels every
  stacking layer, including keyword. This is an explicit refusal, not
  merely skipping that scope. If that binding's **Scope aktif** (scope
  active) is off instead, it does not opt out: the
  global layer is still applied (when global itself is on) and the disabled candidate is
  dropped as `scope-disabled`.
- **Exclusive wins alone.** If an eligible **Eksklusif** (exclusive)
  binding exists, the first one by scope priority
  (`combo > provider > model > apiKey > global`) is applied alone and
  the other layers are suppressed.
- **`scopeEnabled` off means the scope is skipped, not an opt-out.**
  Turning **Scope aktif** (scope active) off for one scope only skips
  that scope; the other scopes keep stacking as usual.

Example of the difference: a global binding points at preset A and a
combo binding points at preset B. If the combo **Scope aktif**
(scope active) is turned off, A is still applied alone. But if the
combo binding remains with **Aktif** (active) off, that is a total
opt-out — A is not applied either.

The total system text from all layers is capped at 64000 characters;
a layer that would push the total past that cap is not applied. The
same preset, or exactly the same text, is never inserted twice.

## Choose prepend or append

Each preset's **Posisi** (position) decides where its text goes
relative to the existing system prompt:

- **Prepend (depan)** (prepend, front; `prepend`, the default): the
  persona text goes in front of the system prompt.
- **Append (belakang)** (append, back; `append`): the persona text
  goes behind the system prompt.

While stacking is on, `prepend` layers and `append` layers each
follow the stacking order above. A preset that does not choose a
position is treated as `prepend`.

## Use chat-script mode

Chat-script mode inserts an example conversation history
(user/assistant) instead of one system text. Requirements:

1. Turn on the global **Chat-script (riwayat sisipan)** (chat-script,
   inserted history) switch on the card. Without that switch, a
   chat-script preset is never applied, even if its binding matches.
2. On the preset, set **Mode** (mode) to **Chat-script** and fill in
   the script JSON: an array alternating `user` then `assistant`,
   starting with `user`, ending with `assistant`, at least 2 turns.
3. Attach that preset to a scope as usual, then press
   **Simpan persona** (save persona).

There is only **1 slot** for chat-script per request: the first
selected chat-script preset fills that slot and the rest are not
applied. Script caps: at most 20 turns, 8000 characters per turn, and
64000 characters in total. The form refuses to save when a script
exceeds those caps or the role order is wrong — fix the script
instead of expecting a silent truncation.

## Keywords, excludes, and global excludes

Besides bindings, a preset can match through `keywords` and be refused
through `excludes`. Both are rule lists with mode `contains`, `exact`,
or `prefix`, and matching is case-insensitive. Rules are checked
against the request identity `[combo, model, provider]` — not against
apiKey and not against global.

- Keyword is the last layer: it only wins when no binding decides
  (stacking off) or as the closing layer of the stack (stacking on).
- `excludes` on a preset refuses that preset itself when it matches.
- `globalExcludes` wins over everything: when it matches, no persona
  is applied at all, from any scope or keyword. At most 100
  `globalExcludes` rules.

Important note: scoped `keywords`, `excludes`, and `globalExcludes`
are **not edited from the Persona card**. The card preserves existing
values as they are so they are not lost; changing them is done through
the API or config, not from this card.

Legacy per-combo persona is separate: on the legacy Routing page, each
combo can carry a preset JSON — including its `keywords` — edited in
**Preset persona (array JSON)** (persona preset, JSON array) there, not
on the Persona card. With stacking off, that legacy preset sits
below the combo binding and above the provider binding in priority;
with stacking on, it takes the combo layer position. Keyword gate:
scoped keyword presets only run when at least one binding exists in
any scope,
or when a legacy per-combo persona is active — a keyword-only scoped
config with no binding at all does not run.

## Why a persona was not applied

Check in order: is the **Persona** flag on? Were the preset and
binding saved with **Simpan persona** (save persona)? Does the binding
key match exactly (combo name, provider id, `provider/model`, key id,
or `*` for global)? Is that scope's **Scope aktif** (scope active)
on? Is the binding **Aktif** (active) on?

The internal reasons why one persona candidate was not applied use
the names below. Group them by what to do:

- Refused by a global/scope rule: `global-exclude` (matched
  `globalExcludes` — change the rule through the API/config),
  `scope-disabled` (**Scope aktif** (scope active) off — turn it back
  on if you want it used), `binding-disabled` (**Aktif** (active) off
  — this is a deliberate opt-out; enable the binding or remove it).
- Preset problems: `preset-missing` (the binding points at a preset
  that does not exist — create the preset or point the binding at
  another preset), `preset-invalid` (the preset is not valid, e.g.
  no prompt or a broken script — fix the preset), `preset-excluded`
  (matched that preset's own `excludes`).
- Lost the selection: `superseded` (another scope decided with
  stacking off, or a total opt-out with stacking on),
  `exclusive-suppressed` (an **Eksklusif** (exclusive) binding won
  alone with stacking on).
- Duplicate or full during assembly: `duplicate-preset` (the same
  preset was already applied from another layer), `duplicate-text`
  (exactly the same text was already applied), `total-cap-exceeded`
  (the system total would pass 64000 characters — shorten prompts or
  reduce layers).
- Chat-script: `chat-script-disabled` (the **Chat-script (riwayat
  sisipan)** (chat-script, inserted history) switch is off),
  `chat-script-slot-taken` (the single slot was already filled by
  another chat-script preset).

Those names are the internal reason vocabulary to help you diagnose
from the rules on this page; this page does not promise a display of
that reason list in the UI or API.

## Troubleshooting and safety

- Persona does nothing at all: almost always the **Persona** flag has
  not been turned on in the **Fitur (feature flag)** card. **Simpan persona**
  (save persona) does not turn it on.
- A lower-scope persona never appears: check for a matching
  higher-scope binding that is disabled, missing, or excluded — with
  stacking off it blocks, and with stacking on a disabled binding is
  a total opt-out. That differs from **Scope aktif** (scope active)
  off, which only skips that scope.
- **Eksklusif** (exclusive) has no effect: stacking must be on first.
- Chat-script does not appear: the **Chat-script (riwayat sisipan)**
  (chat-script, inserted history) switch must be on, the script must
  alternate user/assistant starting with user and ending with
  assistant, and only one slot is available.
- Caps to remember: prompt 32000 characters, system total 64000
  characters, 50 presets, 200 bindings per scope, 100
  `globalExcludes`, script 20 turns / 8000 per turn / 64000 total.

Careful: persona changes the instructions the model sees on every
matching request, including requests from other clients using the same
key, combo, provider, or model. Write presets only as far as needed,
test in a narrow scope first (e.g. **Per model** (per model) or
**Per API key** (per API key)) before **Global**, and turn the
**Persona** flag off if the result is wrong — your presets and
bindings stay saved so you can fix them.
