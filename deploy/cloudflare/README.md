# Cloudflare Containers API Deploy

Deploys `rsrouter-server` as a two-stage `FROM scratch` static `musl` container on Cloudflare Containers (`standard-1`) at `https://router-api.surita.dev`.

## Configuration

| Setting | Value |
| :--- | :--- |
| Custom domain | `https://router-api.surita.dev` |
| Container instance type | `standard-1` (1/2 vCPU, 4 GiB RAM, 8 GB ephemeral disk) |
| Max instances | `1` (hard billing cap) |
| Idle sleep timeout | `5m` |
| Segment source | `https://tiles.surita.dev/segments4` via 1°×1° HTTP Range square cache |
| Ephemeral disk cache cap | `5500` MiB in `/cache` |
| Max concurrent searches | `3`, with queue cap `16` (`503` + `Retry-After`) |
| Max route distance | `1500` km straight-line |
| Edge rate limits | `30` req/10s and `360` req/60s per IP for routes, `10` req/60s per IP for GPX matching, `600` req/60s global circuit breaker |

## Run Locally Without Docker

Use your local `data/segments4` directory:

```bash
cargo run --release -p rsrouter-server -- \
  --segments-dir data/segments4 \
  --profiles-dir profiles
```

Or test the R2 Range square cache against `tiles.surita.dev`:

```bash
cargo run --release -p rsrouter-server -- \
  --r2-base-url https://tiles.surita.dev/segments4 \
  --cache-dir /tmp/rsrouter-cache \
  --profiles-dir profiles
```

## Build the Scratch Image

```bash
docker build --platform linux/amd64 -f crates/rsrouter-server/Dockerfile -t rsrouter-server .
docker run --rm -p 8080:8080 rsrouter-server
```

## Deploy to Cloudflare Containers

Requires Docker running locally and a Cloudflare Workers Paid plan:

```bash
npm --prefix deploy/cloudflare install
npm --prefix deploy/cloudflare run deploy
```

You can also run the manual GitHub Actions workflow `.github/workflows/deploy-api.yml`, which builds on `ubuntu-latest` (`linux/amd64`) using `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`.
