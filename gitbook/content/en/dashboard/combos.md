# Combo & Vision Adapter

## What it does

One model name you invent, containing several real models. Your tool calls the combo name; YurRouter picks inside it per the combo strategy. Vision Adapter handles image requests.

## Step by step

1. Click **Combo & Vision Adapter** and create a combo, e.g. `kerja-harian`.
2. Add models in order (order = try order for Fallback).
3. Pick a strategy: Fallback, Round Robin (Putaran Bulat), Smart Router, Fusion (Fusi), or P2C — meanings are in the dashboard preview.
4. Save, then call `kerja-harian` as the model in your tool.
5. Set the Vision Adapter so image requests go to a vision-capable model.

## Example

`kerja-harian` = strong → cheap → free with Fallback. When the strong model's quota ends, answers continue from the next model; the tool never changes.
