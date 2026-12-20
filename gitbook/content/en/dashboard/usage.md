# Usage

## What it does

Usage records: requests, input/output tokens, and estimated upstream cost per period. This page also carries the **Penghematan Smart Routing** (smart-routing savings) card, which shows smart-routing savings in rupiah.

## Step by step

1. Click **Usage** and pick a period.
2. Read the token chart, top models, and top providers.
3. Check recent requests to see which model answered.
4. Running requests shows in-flight work.

## Penghematan Smart Routing — smart-routing savings in rupiah

The **Penghematan Smart Routing** (smart-routing savings) card only exists on the legacy Usage Overview. The v2 dashboard does not calculate this card; the v2 Usage page links to the legacy dashboard through **Detail di dashboard lama** (details in the legacy dashboard) — open that link to see the card. Token Saver does not calculate rupiah savings; Token Saver only compresses tokens.

How to read the card:

1. Open **Usage** in the legacy dashboard, or from v2 Usage click **Detail di dashboard lama** (details in the legacy dashboard).
2. Pick the period on the page period selector: the card has no period picker of its own and follows that selector, which defaults to **Today** (`today`) — `today` is not a card period, so the card falls back to `30d` until you pick `7d` (last 7 days), `30d` (last 30 days), or `all` (everything); any other period value also falls back to `30d`.
3. Read **Biaya aktual (semua request tercatat)** (actual cost, all recorded requests): the actual cost in USD and rupiah.
4. Read **Hemat vs semua-model-termahal** (saved vs the most-expensive model) and **Hemat vs model default** (saved vs the default model): baseline minus actual cost, in USD and rupiah.
5. If needed, set **Model default (baseline kedua)** (default model, second baseline) on the card, then save.

How the figures are calculated:

- **Actual cost** is the sum (Σ) of every recorded attempt in the period, including recorded failed attempts, escalations, and the judge. **Compare** results are excluded from savings.
- **Most-expensive baseline**: the same tokens are repriced at the most-expensive known rates — the most-expensive input rate and the most-expensive output rate are taken separately, so the two can come from different models. This is a rough upper bound, not the price of one real model.
- **Default-model baseline**: the same tokens are repriced at the rate of the owner-chosen default model. If the default model is not set yet, this baseline shows no figure (shown as not set), not zero.
- **Savings = baseline − actual cost.** The result can be negative when the actual cost is larger than the baseline; a negative figure is shown as-is, without clamping to zero.
- Unknown prices are excluded from the sums and counted separately as `unknownRows` — not counted as Rp0. The card shows how many requests had an unknown price.
- Rates come from Pricing, in USD per 1 million tokens (input and output separately). Every cost figure is estimated (labelled **estimasi**, estimated), not a real provider bill.
- Rupiah conversion uses one USD→IDR rate for the whole period, and rupiah amounts are rounded to whole rupiah. Rate source order: the owner's manual override first, then a cached rate younger than 6 hours, then the live rate from `open.er-api.com/v6/latest/USD`, then a stale cache if the fetch fails. If there is no rate at all, rupiah shows `—` — the rate is never guessed.

## Example

Costs jumped → top models show the strong model answered 80%. Check Routing/combos next.

## Careful

Cost figures are estimates from Pricing rates; an unknown price shows `—`, never an invented number. Savings can be negative and the most-expensive baseline can mix input/output rates from different models, so read this card as a comparison estimate, not a bill and not a promise of savings.
