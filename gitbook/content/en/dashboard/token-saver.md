# Token Saver

## What it does

Token saver: prompts (especially git/grep/log output) are compressed before reaching the model.

## Step by step

1. Click **Token Saver** and enable prompt compression (install/start the Headroom proxy if asked).
2. Adjust timeout if needed (default 3000 ms).
3. Use the PXPIPE section link for image-based prompt compression.
4. Watch tokens saved and estimated rupiah savings.

## Example

A 500-line `git log` is compressed before the model sees it — far fewer input tokens.
