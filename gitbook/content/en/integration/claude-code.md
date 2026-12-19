# Claude Code Integration

Integrate YurRouter with Claude Code CLI to route your Anthropic API requests through YurRouter's intelligent routing system.

## Prerequisites

- Claude Code CLI installed
- YurRouter running locally or cloud endpoint configured
- API key from YurRouter dashboard

## Setup

### 1. Configure Environment Variables

Set the following environment variables in your shell configuration file (`~/.bashrc`, `~/.zshrc`, or `~/.bash_profile`):

```bash
# Base URL for YurRouter
export ANTHROPIC_BASE_URL="http://localhost:20129/v1"

# YurRouter API key — set BOTH to the same value.
# Claude Code 2.1.353+: ANTHROPIC_AUTH_TOKEN is sent as
# Authorization: Bearer, the x-api-key header is only filled
# from ANTHROPIC_API_KEY.
export ANTHROPIC_AUTH_TOKEN="<api-key-from-dashboard>"
export ANTHROPIC_API_KEY="<api-key-from-dashboard>"

# Optional: Set default models for aliases
export ANTHROPIC_DEFAULT_OPUS_MODEL="cc/claude-opus-4-5-20251101"
export ANTHROPIC_DEFAULT_SONNET_MODEL="cc/claude-sonnet-4-5-20250929"
export ANTHROPIC_DEFAULT_HAIKU_MODEL="cc/claude-haiku-4-5-20251001"
```

### 2. Reload Shell Configuration

```bash
source ~/.zshrc  # or ~/.bashrc
```

### 3. Verify Configuration

Check that the environment variables are set correctly:

```bash
echo $ANTHROPIC_BASE_URL
```

## Model Aliases

Claude Code supports the following model aliases that map to YurRouter models:

| Alias | Model | Environment Variable |
|-------|-------|---------------------|
| `opus` | Claude Opus 4.5 | `ANTHROPIC_DEFAULT_OPUS_MODEL` |
| `sonnet` | Claude Sonnet 4.5 | `ANTHROPIC_DEFAULT_SONNET_MODEL` |
| `haiku` | Claude Haiku 4.5 | `ANTHROPIC_DEFAULT_HAIKU_MODEL` |

## Usage Examples

### Using Model Aliases

```bash
# Use Opus model
claude --model opus "Explain quantum computing"

# Use Sonnet model
claude --model sonnet "Write a Python function"

# Use Haiku model
claude --model haiku "Quick code review"
```

### Using Full Model Names

```bash
claude --model cc/claude-opus-4-5-20251101 "Your prompt here"
```

## Settings File

Claude Code stores its configuration in `~/.claude/settings.json`. You can manually edit this file if needed:

```json
{
  "hasCompletedOnboarding": true,
  "env": {
    "ANTHROPIC_BASE_URL": "http://localhost:20129/v1",
    "ANTHROPIC_AUTH_TOKEN": "<api-key-from-dashboard>",
    "ANTHROPIC_API_KEY": "<api-key-from-dashboard>"
  }
}
```

The dashboard **CLI Tools** setup writes this file automatically, including both key variables above. Reset in the dashboard removes `ANTHROPIC_BASE_URL`, `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_API_KEY`, and the default model mappings (`ANTHROPIC_DEFAULT_*_MODEL`).

## Troubleshooting

### 401 after upgrading Claude Code (2.1.353)

Since Claude Code 2.1.353, with a custom `ANTHROPIC_BASE_URL` the `x-api-key` header is no longer filled from `ANTHROPIC_AUTH_TOKEN` — that token is sent as `Authorization: Bearer`, and `x-api-key` only comes from `ANTHROPIC_API_KEY`. YurRouter accepts both and validates every key candidate, so one stale token does not block the valid key in the other variable. If it still returns 401:

1. Make sure `ANTHROPIC_AUTH_TOKEN` and `ANTHROPIC_API_KEY` both hold an active dashboard API key (set them to the same value).
2. Check for stale values left in the `env` section of `~/.claude/settings.json` overriding your shell environment.
3. Restart Claude Code after changing the variables.

### Connection Issues

If you encounter connection errors:

1. Verify YurRouter is running: `curl http://localhost:20129/health`
2. Check environment variables are set correctly
3. Ensure no firewall is blocking port 20129

### Model Not Found

If you get "model not found" errors:

1. Verify the model name matches your YurRouter configuration
2. Check that the provider connection is active in YurRouter dashboard
3. Ensure the model is available in your connected providers

## Cloud Endpoint

To use YurRouter cloud endpoint instead of localhost:

```bash
export ANTHROPIC_BASE_URL="https://zakirudwan.github.io/yurrouter"
```

Make sure you have configured your API key in the YurRouter cloud dashboard.
