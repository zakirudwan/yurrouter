# Docker

Run YurRouter in a container. YurRouter publishes **no Docker image** — build it locally from this repo (`docker build -t yurrouter .` or `docker compose up -d`).

---

# 👤 For Users

## Quick start

```bash
docker build -t yurrouter .

docker run -d \
  -p 20128:20128 \
  -v "$HOME/.yurrouter:/app/data" \
  -e DATA_DIR=/app/data \
  --name yurrouter \
  yurrouter:latest
```

Or with Compose (builds the image and starts YurRouter plus the Headroom sidecar):

```bash
docker compose up -d
```

App listens on port `20128`. Open: http://localhost:20128

## Manage container

```bash
docker logs -f yurrouter        # view logs
docker stop yurrouter           # stop
docker start yurrouter          # start again
docker rm -f yurrouter          # remove
```

## Data persistence

```bash
-v "$HOME/.yurrouter:/app/data" \
-e DATA_DIR=/app/data
```

Without `DATA_DIR`, the app falls back to `~/.yurrouter/` (macOS/Linux) or `%APPDATA%\yurrouter\` (Windows). In the container, `DATA_DIR=/app/data` makes the bind mount work.

Data layout under `$DATA_DIR/`:

```text
$DATA_DIR/
├── db/
│   ├── data.sqlite       # main SQLite database
│   └── backups/          # auto backups
└── ...                   # certs, logs, runtime configs
```

Host path: `$HOME/.yurrouter/db/data.sqlite`
Container path: `/app/data/db/data.sqlite`

## Optional env vars

```bash
docker run -d \
  -p 20128:20128 \
  -v "$HOME/.yurrouter:/app/data" \
  -e DATA_DIR=/app/data \
  -e PORT=20128 \
  -e HOSTNAME=0.0.0.0 \
  -e DEBUG=true \
  --name yurrouter \
  yurrouter:latest
```

## Optional Headroom sidecar

The YurRouter image does not bundle Python or Headroom. To use Headroom in Docker, run it as a separate service and point YurRouter at that proxy:

```yaml
services:
  yurrouter:
    build: .
    image: yurrouter:latest
    ports:
      - "20128:20128"
    volumes:
      - "$HOME/.yurrouter:/app/data"
    environment:
      DATA_DIR: /app/data
      HEADROOM_URL: http://headroom:8787
    depends_on:
      - headroom

  headroom:
    image: ghcr.io/chopratejas/headroom:latest
    ports:
      - "8787:8787"
```

(The repo's `docker-compose.yml` already wires this up — `docker compose up -d` starts both.)

In the dashboard, open `Endpoint` → `Token Saver` → `Headroom`, confirm the URL is `http://headroom:8787`, recheck status, then enable Headroom.

If Headroom runs on the Docker host instead of as a sidecar, use `http://host.docker.internal:8787` on macOS/Windows. On Linux, add `--add-host=host.docker.internal:host-gateway` or the equivalent compose `extra_hosts` entry.

## Update to latest

There is no published image to pull — rebuild from the repo:

```bash
git pull
docker compose build
docker compose up -d
```

Or without Compose:

```bash
git pull
docker build -t yurrouter .
docker rm -f yurrouter
# re-run the quick start command
```

To run a specific version instead of the latest commit, check out that git tag or commit before building:

```bash
git checkout <tag-atau-commit>
docker build -t yurrouter .
```

---

# 🛠 For Developers

## Build image locally (test)

```bash
docker build -t yurrouter .

docker run --rm -p 20128:20128 \
  -v "$HOME/.yurrouter:/app/data" \
  -e DATA_DIR=/app/data \
  yurrouter
```

The Dockerfile uses the official Alpine and npm registries by default. Regional mirrors can be supplied when needed:

```bash
docker build \
  --build-arg ALPINE_MIRROR=mirrors.aliyun.com \
  --build-arg NPM_REGISTRY=https://registry.npmmirror.com/ \
  -t yurrouter .
```

## Publishing

YurRouter publishes no Docker image (no Docker Hub / GHCR namespace). If an image should be published in the future, that needs a new publish workflow and a namespace decision first — the old upstream CI publish setup was removed with the rebrand, not ported.
