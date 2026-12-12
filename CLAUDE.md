# koke

- Language: English for everything checked in (README, docs, code comments, commit messages, issues). Japanese stays in chat only.
- Purpose: a self-motivation heatmap for each learner. Do not add management, sharing or nudging features without being asked.
- Data: sessions are append-only revision rows. Never add UPDATE/DELETE paths to session data.

## Keep design, use cases and issues consistent

`docs/use-cases.md` is the source of truth for what koke does; issues are the units of work derived from it. Every time a design or implementation step lands, run this check before reporting it done:

1. Name the use case(s) (L1–L11, A1–A2) the change serves. A change that serves none is out of scope: stop and ask.
2. Re-read those use cases and confirm the behaviour matches, including the ground rules (no nagging, learners see only their own records, only admin-approved accounts, fixed constants in v1).
3. Re-read the issue being worked on and confirm the change stays inside its Scope / Behaviour / Done-when. If the work reveals the issue is wrong or incomplete, update the issue (or file a new one) before continuing; do not quietly widen it.
4. If the use case document itself turns out to be wrong, propose the edit to `docs/use-cases.md` and get it agreed before building against the new reading.
   - Record the change on an issue: what changes, why, and the options weighed. Note the agreement there as a comment.
   - Commit the edit to `docs/use-cases.md` on its own, apart from the code that builds it, with the reason in the body and `Refs #N`. Then `git log -p docs/use-cases.md` or `git blame` on a line leads to the reason and the issue.
5. In the PR or commit message, state which use case and issue the change serves.

## Cloudflare tooling

The Worker is configured in `cloudflare.config.ts` and driven by the `cf` CLI (`npm run dev` / `deploy`, `cf d1 ...`); there is no Wrangler config.

- `npm run dev` (Vite plugin) and `cf ... --local` share the local state in `.cloudflare/state`.
- `cf d1` takes the database ID, not the name: the `DB` binding's `id` in `cloudflare.config.ts`.
- Use `cf d1 raw` for SQL. `cf d1 query` has no local equivalent, and `raw` returns only the last statement's rows.
