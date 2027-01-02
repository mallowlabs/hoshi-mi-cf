# hoshi-mi-cf

A [GrowthForecast](https://github.com/kazeburo/GrowthForecast)-like metrics service that runs entirely
within the Cloudflare free tier. Push numbers with a plain `curl` POST, and the service renders time
series graphs with [Chart.js](https://www.chartjs.org/). No RRDtool, no server to maintain.

- Storage: Cloudflare D1 (SQLite)
- Rendering: server-side Hono JSX, Chart.js loaded from a CDN
- Auth: a single bearer token protects writes; reads are public
- Retention: nothing is ever deleted or rolled up

## Usage

### Write a value

```
POST /api/:service/:section/:graph
Authorization: Bearer $API_TOKEN
Content-Type: application/x-www-form-urlencoded

number=42&mode=gauge&color=%2300cc00&description=requests+per+minute
```

```console
$ curl -X POST -H 'Authorization: Bearer dev-token' \
    -d 'number=42' -d 'mode=gauge' \
    https://hoshi-mi-cf.example.workers.dev/api/myapp/web/requests
{"error":0,"data":{"id":1,"service_name":"myapp","section_name":"web","graph_name":"requests","number":42,"mode":"gauge","color":"#00ccff","description":"","created_at":1753000000,"updated_at":1753000000}}
```

Fields:

| Field         | Required | Description                                                          |
| ------------- | -------- | -------------------------------------------------------------------- |
| `number`      | yes      | The value to record. Must be numeric.                                |
| `mode`        | no       | `gauge` (default), `count`, or `modified`. See below.                |
| `color`       | no       | `#RRGGBB` line color. Updates the graph's stored color when present. |
| `description` | no       | Free text. Updates the graph's stored description when present.      |

The graph is created automatically on its first write, keyed by the `(service, section, graph)` triple
in the URL. A missing or incorrect bearer token returns `401`. An invalid `number`, `mode`, or `color`
returns `400` with `{"error":1,"messages":{...}}`.

#### Modes

- **`gauge`** — store `number` as-is for the current minute. Use this for point-in-time readings
  (queue depth, memory usage, temperature, ...).
- **`count`** — add `number` to the running total. Use this for incrementing counters (requests served,
  errors seen, ...); post the delta, not the total.
- **`modified`** — like `gauge`, but skips writing a new row when `number` is unchanged from the most
  recent value. Useful for values that change rarely, to avoid a flat line of identical points.

Repeated writes within the same minute update the same row instead of appending a new one, so posting
frequently doesn't inflate storage.

### Read a graph's metadata

```console
$ curl https://hoshi-mi-cf.example.workers.dev/api/myapp/web/requests
{"error":0,"data":{"id":1,"service_name":"myapp","section_name":"web","graph_name":"requests","number":42,"color":"#00ccff","description":"","created_at":1753000000,"updated_at":1753000000}}
```

Returns `404` for an unknown `service`/`section`/`graph`.

### Read a time series

```console
$ curl 'https://hoshi-mi-cf.example.workers.dev/data/myapp/web/requests?t=d'
{"graph":{"service":"myapp","section":"web","graph":"requests","color":"#00ccff"},"t":"d","points":[{"ts":1753000000,"value":42}]}
```

`t` selects the time range and is one of `h` (hour), `d` (day, default), `w` (week), `m` (month), or
`y` (year). Each range aggregates raw points into fixed-size buckets and is cached at the edge, so
repeated requests for the same range don't re-scan the full table — see [Free tier notes](#free-tier-notes).

### Browse the UI

```
/                          list of services
/:service                  list of sections
/:service/:section         list of graphs, each with a chart
/:service/:section/:graph  single graph with h/d/w/m/y tabs
```

Reads (including the UI) are public; only writes require the bearer token.

### Reserved service names

`/api/*` and `/data/*` are registered ahead of the UI routes, so **`api` and `data` cannot be used as
service names** — a graph posted to `/api/api/...` or `/api/data/...` would be unreachable.

## Setup

Requires Node.js (see `.node-version`) and a Cloudflare account.

```console
$ npm install
$ npx cf auth login
$ npx cf d1 create --name hoshi-mi
```

The D1 database ID is specific to your Cloudflare account, so it's kept out of the repo:
`cloudflare.config.ts` reads it from the `D1_DATABASE_ID` environment variable. When the variable is
unset (local development and tests), a fixed placeholder ID is used for the local simulation. Apply the
schema locally with that placeholder:

```console
$ npx cf d1 migrations apply 00000000-0000-4000-8000-000000000000 --local
```

Set a local API token for `cf dev` (this file is gitignored):

```console
$ echo 'API_TOKEN = "dev-token"' > .dev.vars
$ npm run dev
```

```console
$ curl -X POST -H 'Authorization: Bearer dev-token' \
    -d 'number=42' -d 'mode=gauge' \
    http://localhost:5173/api/myapp/web/requests
```

## Deployment

Use the database ID printed by `cf d1 create`:

```console
$ export D1_DATABASE_ID=<database id>
$ npx cf d1 migrations apply "$D1_DATABASE_ID"
$ npm run deploy -- --secrets-file <JSON or .env file containing API_TOKEN>
```

`npm run deploy` runs `cf deploy --no-provision`, so it fails instead of creating a new database when
the ID is wrong.

CI (`.github/workflows/ci.yml`) runs type check, lint and tests on every push; the placeholder ID is fine for
local/test D1. Deployment (`.github/workflows/deploy.yml`) is a manual `workflow_dispatch` that applies
D1 migrations and deploys with `cf`, using the `D1_DATABASE_ID`, `API_TOKEN` and `CF_API_TOKEN`
repository secrets. Set them under the repo's Settings → Secrets and variables → Actions before running
the workflow.

## Free tier notes

| Resource         | Free tier | Expected usage                                                                          |
| ---------------- | --------- | --------------------------------------------------------------------------------------- |
| Workers requests | 100k/day  | 10 graphs posted every minute ≈ 14k/day                                                 |
| D1 rows written  | 100k/day  | ≈ 14k/day with the same assumption                                                      |
| D1 rows read     | 5M/day    | Fine with the `/data` cache layer; an uncached `t=y` query can scan up to ~525,600 rows |
| D1 storage       | 5 GB      | 1-minute resolution ≈ 525k rows/graph/year ≈ tens of MB/year                            |

Because data is never deleted or rolled up, `/data` responses are cached at the edge (Cloudflare's
Cache API) with a `Cache-Control` max-age that scales with the time range — from 60 seconds for `t=h`
up to 6 hours for `t=y`. If read volume ever becomes a problem despite caching, the fix is a Cron
Trigger plus roll-up tables; the schema supports adding those later without migrating existing data.

## Development

```console
$ npm run dev       # start a local dev server (cf dev)
$ npm test           # run the test suite (vitest + @cloudflare/vitest-pool-workers)
$ npm run typecheck   # type check (tsc)
$ npm run lint        # check formatting and lint rules (biome)
$ npm run lint:fix    # auto-fix formatting and lint issues
```

## License

MIT. See [LICENSE](./LICENSE).
