# MITM

## What it does

Local MITM server for tools without a custom base URL, using a local certificate.

## Step by step

1. Click **MITM**, start the server, trust its local certificate (Termux uses `$PREFIX`, no sudo).
2. Point supported tools at it; health status confirms it runs.

## Example

A desktop tool with no base-URL setting still flows through YurRouter via MITM.
