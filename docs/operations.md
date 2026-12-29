# Operations

How the admin keeps koke's data safe and gets it back, and the Google sign-in setup.

## Google sign-in (ADR 4)

Sign-in uses a Google OAuth client the admin owns in Google Cloud:

- Type "Web application". Authorized redirect URIs: `https://<koke origin>/auth/google/callback`, and `http://localhost:5173/auth/google/callback` for `npm run dev`.
- Consent screen: scopes `openid` and `email` only, publishing status "In production", no logo. A logo makes Google ask for brand verification.
- The Worker reads the client as the secrets `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`. Set them in the Cloudflare dashboard before the first deploy that needs them, since `cf deploy` refuses to deploy without them. For `npm run dev` they go in `.dev.vars`, which is git-ignored.

Who may sign in is decided with `npm run admin -- allow` (`docs/api.md`). Register a Gmail or Google Workspace address: any other address on a Google account never matches (ADR 4).

## Backups of the D1 database

The learners' records live in one D1 database. Two things protect it:

| What | Covers | Use it when |
|---|---|---|
| D1 Time Travel | Any minute of the last 7 days (Free plan) | A mistake: a bad data fix, a bad migration |
| Exports outside Cloudflare (#11) | The time of the export. Daily ones for 90 days, the last one of each month for good | The Cloudflare account or the database is lost, or the point to go back to is older than 7 days |

### Nightly export to S3

At 04:00 JST the `Backup` workflow (`.github/workflows/backup.yml`) exports the production database, restores the export into a throwaway local D1 and compares row counts, and only then uploads it to the S3 bucket `dot-koke-backups`:

- `daily/<date>.tar.gz` is deleted after 90 days
- `monthly/<year-month>.tar.gz` is overwritten by every run and never deleted, so each month keeps its last good backup even when some runs fail

Each backup is one `tar.gz` holding `data.sql` and `meta.json`, so an upload that fails halfway cannot leave files from different runs side by side.

A failed run sends GitHub's usual Actions failure notification. The bucket and the role the workflow assumes are managed in dot/infra (`koke-backup` stack). The role can only put objects into that bucket: it cannot read or delete them.

The workflow needs three repository secrets:

- `CLOUDFLARE_D1_BACKUP_TOKEN`: a Cloudflare API token with D1 Edit on the account.
- `CLOUDFLARE_ACCOUNT_ID`: the account that holds the database. A token with only D1 permissions cannot list its accounts, so the scripts are told which one.
- `AWS_BACKUP_ROLE_ARN`: the `writer_role_arn` output of the `koke-backup` stack. A secret rather than a variable because the ARN holds the AWS account ID, and this repository's logs are public.

This repository is public, so the workflow's log is too. The scripts print row counts and nothing from the rows; keep it that way when changing them.

### Taking a backup now

- To S3: run the `Backup` workflow from the Actions tab (`Run workflow`). It overwrites that day's `daily/<date>.tar.gz` and the month's file; the bucket keeps overwritten versions for 90 days.
- Locally: before a migration or a data fix, run

  ```sh
  op run --env-file .env.op -- npm run db:backup
  ```

  A wrapper that takes the same arguments as `op run`, such as `op-auto run`, works too.

  It writes `data.sql` and `meta.json` into `~/data/koke/<timestamp>/`. `--out <dir>` writes elsewhere.

`.env.op` is git-ignored and holds a 1Password reference to the same token, never the token itself, and the account ID:

```sh
CLOUDFLARE_API_TOKEN="op://<vault>/<item id>/credential"
CLOUDFLARE_ACCOUNT_ID=<account id>
```

Use the item's ID rather than its name: `op` rejects references whose names contain characters such as `(`.

### What a backup holds

- `data.sql`: `INSERT` statements for every table except SQLite's and D1's own, `d1_migrations` and `pairing_guard` (a migration creates its one row; a restored database starts its pairing limit afresh). No schema: a restore applies the migrations first.
- `meta.json`: the migrations applied and the row count of each table when the export was taken.

`db:backup` stops if the export inserts into a table outside the backup. It writes the directory as `0700` and the files as `0600`.

### Checking that a backup restores

```sh
npm run db:restore -- ~/data/koke/<timestamp> --check
```

This applies the migrations to a throwaway local D1, loads `data.sql`, prints each table's restored count next to the count in `meta.json`, and fails on any difference. The counts in `meta.json` are taken from `data.sql` itself, so they always describe the same rows.

### Fetching a backup from S3

The workflow's role cannot read the bucket; use your own AWS profile:

```sh
aws s3 ls s3://dot-koke-backups/daily/
aws s3 cp s3://dot-koke-backups/daily/<date>.tar.gz ~/data/koke/
mkdir -m 700 ~/data/koke/<date> && tar -xzf ~/data/koke/<date>.tar.gz -C ~/data/koke/<date>
npm run db:restore -- ~/data/koke/<date> --check
```

## Restoring

### Within the last 7 days: Time Travel

```sh
cf d1 time-travel restore <database id> --timestamp <ISO 8601 time>
```

This puts the whole database back to that moment, in place. Sessions recorded after it are lost too.

### From an export

```sh
npm run db:restore -- ~/data/koke/<timestamp> --remote
```

- Restores into the database named by the `DB` binding in `cloudflare.config.ts`. Create a new D1 and point the binding at it first, or restore into the existing one only if it is empty: a database with rows is refused before anything in it changes.
- Applies the migrations, then loads `data.sql` in batches of under 100 KB, in the order of the dump, so rows come after the rows they refer to.
- Drops the triggers for the load and recreates them as the migrations defined them. They guard live writes (the previous session is over, nothing new points at a deleted subject), which history loaded table by table cannot satisfy. If a load fails, the triggers are still recreated; start again from a new database.
- A checkout with migrations the backup does not know is fine when they only add tables or columns. A backup taken with migrations the checkout does not have is refused.
- `--local` does the same into the local dev database (`.cloudflare/state`).
