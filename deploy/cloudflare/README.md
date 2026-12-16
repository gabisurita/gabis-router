# Cloudflare Containers API Deploy

Deploys `rsrouter-server` as a two-stage `FROM scratch` static `musl` container on Cloudflare Containers (`standard-1`) at `https://router-api.surita.dev`.

## Configuration

| Setting | Value |
| :--- | :--- |
| Custom domain | `https://router-api.surita.dev` (`workers_dev` and `preview_urls` disabled) |
| CORS policy | Open (`Access-Control-Allow-Origin: *`) for experimentation across apps |
| Container instance type | `standard-1` (1/2 vCPU, 4 GiB RAM, 8 GB ephemeral disk) |
| Max instances | `1` (hard billing cap) |
| Idle sleep timeout | `5m` |
| Segment source | `https://tiles.surita.dev/segments4` via 1°×1° HTTP Range square cache |
| Ephemeral disk cache cap | `5500` MiB in `/cache` |
| Max concurrent searches | `3`, with queue cap `16` (`503` + `Retry-After`) |
| Max route distance | `1500` km straight-line |
| Edge Content-Type check | `POST` endpoints require `Content-Type: application/json` (`415` at edge) |
| Edge rate limits (Cloudflare native) | `30` req/10s and `360` req/60s per IP for routes, `10` req/60s per IP for GPX, `10` req/60s per IP for `/health`, `600` req/60s global per PoP |
| Edge `/health` behavior | Responds at edge without waking the container; pass `?deep=1` to check the container |
| Observability | Workers Logs enabled (`head_sampling_rate: 1`), structured JSON logs on edge rejections (`404`, `405`, `413`, `415`, `429`) |

## Recommended Cloudflare Dashboard Rules (Free Zone)

Set these on the `surita.dev` zone so scanners are blocked before invoking the Worker:

| Dashboard Location | Expression | Action |
| :--- | :--- | :--- |
| Security > WAF > Custom rules | `http.host eq "router-api.surita.dev" and not http.request.uri.path in {"/health" "/api/route" "/api/match-gpx" "/api/inspect" "/api/profile/validate"}` | Block |
| Security > WAF > Rate limiting rules | `http.host eq "router-api.surita.dev"` | Block when > 30 requests / 10 s per IP |
| Security > Bots | Bot Fight Mode | Enabled |

Blocked requests appear with path, IP, ASN, country, and User-Agent in **Security > Events** for 31 days. Worker-level rejections appear in **Workers & Pages > `rsrouter-api` > Observability** for 7 days.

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
