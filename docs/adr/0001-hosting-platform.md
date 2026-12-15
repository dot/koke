# 1. Host the server on Cloudflare Workers with D1

- Status: Accepted
- Date: 2026-11-15
- Issue: #2

## Context

koke needs a server that stores session revisions, serves the PWA and the heatmap, and sends the "still studying?" push (L6). The criteria in #2:

- The free tier covers a handful of learners indefinitely
- Scheduled execution for the "still studying?" check (#6)
- Can send Web Push (VAPID) from the server
- SQL storage that fits the append-only revision model (#3)
- Simple deploy from this repo

Two further needs come from the use cases: the admin reads records and revision history directly in the database (A2), and PC browsers get a read-only view (L7), so the server is public on the internet rather than on a home network.

The Web Push spike (#1, `docs/spikes/web-push-ios.md`) already ran on Cloudflare Workers and delivered to an iOS home-screen PWA within 2 seconds in every app state tried while the phone was online. Offline, delivery depends on the push's TTL; see the spike note.

## Decision

Run the server as one Cloudflare Worker on the Free plan:

- **Workers** serves the PWA's static files and the HTTP API from the same origin.
- **D1** (SQLite) stores session revisions, subjects and push subscriptions.
- **Cron Triggers** run the L6 check on a fixed schedule.
- **Web Push** is sent with the WebCrypto implementation from the spike (`spikes/web-push/src/webpush.ts`), with no npm dependency and no `nodejs_compat`.
- Deploy with `npm run deploy` (`cf deploy`) from this repo. Secrets (VAPID private key and any auth secrets from #8) are set with `cf workers secrets`.

## Why

| Criterion | How Workers + D1 meets it |
|---|---|
| Free for a handful of learners | Workers Free: 100,000 requests/day. D1 Free: 5 million rows read and 100,000 rows written per day, 500 MB per database. Requests, writes and storage are a tiny fraction of this for a few learners. Reads are not automatic: see the consequence on the cron query below. |
| Scheduled execution | Cron Triggers, up to 5 per account on Free. #6 needs one. |
| Web Push from the server | Shown by #1: VAPID and aes128gcm run on WebCrypto in a Worker, and Apple's push service accepted the requests. |
| SQL for append-only revisions | D1 is SQLite: plain `INSERT`s into `session_revisions` and a `sessions_current` view, as #3 describes. |
| Simple deploy | One `wrangler deploy`; the spike went from nothing to a public HTTPS URL in one command, with the KV store provisioned automatically. |
| A2: admin reads the database directly | `cf d1 raw <database id> --sql "SELECT …"` from the admin's machine; no admin screen needed. |

HTTPS is required for service workers and Web Push; `workers.dev` provides it with no certificate or domain work.

### Alternatives considered

- **A small always-on VM or home server.** Gives full control and any database, but brings OS patching, TLS certificates, process supervision and backups, all for a handful of users. A home server would also need to be exposed to the internet so the PWA can reach it from mobile networks.
- **A backend-as-a-service with a hosted Postgres.** Fits the SQL model, but adds a second platform alongside whatever serves the PWA, and the spike gave no evidence about sending Web Push from it.

Neither has an advantage that matters at this scale, and Workers already has a working push path.

## Consequences

- **Use D1, not KV, for anything read back after a write.** In the spike, KV `list` lagged writes by tens of seconds. KV is not used for sessions or subscriptions.
- **The L6 cron query must not scan the revision history.** D1 bills rows *scanned*, not rows returned. A cron job that runs every minute and derives the current state of every session from all revisions would scan the whole history 1,440 times a day: 3,500 revision rows would already reach 5 million rows read per day. Because revisions are append-only, this grows without any new learners. #3 must give the cron job an indexed way to find only the running sessions and check its `rows_read`.
- **Storage is not a concern.** Five learners with five sessions a day and three revisions each is about 27,000 rows a year; at a few hundred bytes per row that is under 10 MB a year against the 500 MB limit.
- **CPU budget per invocation is 10 ms on Free**, for both HTTP requests and Cron Triggers. Waiting on the network does not count. Each push generates an ECDH key pair, derives a shared secret, runs five HMACs, signs a JWT and encrypts with AES-GCM. Whether a cron run with a few pushes and its D1 work fits in 10 ms has not been measured; #6 measures it. Each run is also limited to 50 subrequests, so at most 50 pushes per run.
- **Day boundaries are UTC.** Free-plan daily limits reset at 00:00 UTC (09:00 JST). This affects quota only; session day attribution stays JST as #3 specifies.
- **Backups.** D1 Time Travel keeps 7 days of point-in-time history on Free. That covers mistakes, not loss of the account. A periodic SQL export through the D1 export API (`cf` has no export command), kept outside Cloudflare, is still needed; it is tracked in #11 rather than in this decision.
- **Hitting a daily limit stops D1 queries until 00:00 UTC.** At koke's scale this is not expected; upgrading to Workers Paid lifts it.
- **Lock-in is moderate.** The data is SQLite and exports as SQL. The Worker code depends on Workers bindings (`env.DB`, `scheduled`), which would need a thin rewrite elsewhere.
- **Domain.** v1 started on the `workers.dev` hostname. As of 2026-12-15 koke is served from a custom domain instead, and `workers.dev` and preview URLs are off (#65). The domain is attached to the Worker outside `cloudflare.config.ts`, so this public repository does not name the deploy target; `cf deploy` leaves such a domain alone as long as the config lists none. Push subscriptions and device cookies are tied to the origin, so moving to another origin means each learner signs in and adds the app to the home screen again.
- The spike Worker stays deployed for trying Cron Triggers in #6 and is deleted afterwards.

Limits quoted from the Cloudflare Workers and D1 documentation as of 2026-11-15.
