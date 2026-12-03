# Routing

## What it does

The `auto/smart` brain: model ladder, light/heavy thresholds, shadow mode, and decision reasons. Light tasks never touch heavy models.

## Step by step

1. Click **Routing** and review active config and the model ladder.
2. Rules decide first; a small judge handles only the grey zone.
3. Use shadow mode to test thresholds safely.
4. On 5xx/rate-limit, routing moves sideways within the tier.

## Example

'Fix this typo' → cheap model; 'design a migration' → strong model. Both called as `auto/smart`.
