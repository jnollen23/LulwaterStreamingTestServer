# StreamingWebsite

Audio streaming site for a self-hosted FLAC library, running entirely on AWS (serverless).

## How it works

```
ADDING MUSIC (manual, S3 console)
FLAC -> S3 raw/ -> Ingest Lambda ──> ffmpeg (in the same Lambda) -> S3 stream/<id>/ (HLS, AAC 64/128/256k)
                     |  reads tags + cover art
                     v
               DynamoDB catalog: PROCESSING -> READY (or ERROR)
                     cover art -> S3 art/<id>.jpg

LISTENING (free: no login; subscribers sign in on the Account tab)
Browser -> CloudFront ─┬─ /          website (React, S3)
                       ├─ /api/*     API Gateway -> API Lambda -> DynamoDB
                       ├─ /stream/*  HLS audio (signed links from /api/tracks/<id>/hls/*.m3u8; no cookies)
                       └─ /art/*     cover art
```

| Folder | What's in it |
|---|---|
| `infra/` | CDK: the blueprint for every AWS resource (`streaming-stack.ts`) |
| `backend/api/` | API Lambda: track list, track detail, play (issues stream cookies) |
| `backend/ingest/` | Runs when a FLAC lands in `raw/`: tags, cover art, ffmpeg HLS transcode, marks READY/ERROR |
| `backend/shared/` | Catalog (DynamoDB), stream cookie signing, sign-in check (`auth.ts`), listener plans (`accounts.ts`) |
| `frontend/` | React + hls.js website and player |
| `scripts/setup-keys.ts` | Creates the key pair CloudFront uses to verify stream cookies |
| `scripts/fetch-ffmpeg.ts` | Downloads the static ffmpeg build the ingest Lambda runs (`layers/ffmpeg/`) |

## One-time setup

1. **AWS CLI**: install it from https://aws.amazon.com/cli/, then run `aws configure` with an IAM user's access key and your region (e.g. `us-east-1`).
2. **Install dependencies**:
   ```bash
   npm install
   npm --prefix frontend install
   ```
3. **Create the signing keys** (also uploads the private key to SSM Parameter Store):
   ```bash
   npm run setup-keys
   ```
4. **Download ffmpeg** (static Linux ARM64 build, MD5-checked; saved to `layers/ffmpeg/bin/ffmpeg`):
   ```bash
   npm run fetch-ffmpeg
   ```
5. **Bootstrap CDK** (once per AWS account + region):
   ```bash
   npx cdk bootstrap
   ```

## Deploy

```bash
npm run deploy
```

At the end, CDK prints:
- `SiteUrl`: the website
- `MediaBucketName`: where the music goes

The first deploy takes about 5–10 minutes (CloudFront is slow to create). Later deploys are faster.

## Adding music

1. In the AWS console, open **S3**, then the `MediaBucketName` bucket.
2. Create a folder named `raw`, open it, and **Upload** your `.flac` files.
3. Each file takes roughly 10–30 seconds to transcode, then appears on the site. Lambda stops at 15 minutes, which is far beyond any normal album track (multi-hour recordings would need splitting).

Title, artist, album, track number, year and cover art come from the FLAC tags. If a file has no title tag, the filename is used.

### Making a tagged FLAC from a WAV

`scripts/make-flac.py` turns a WAV plus song details into one tagged FLAC (lossless; needs [uv](https://docs.astral.sh/uv/), which fetches the Python libraries itself). Put each song in its own folder with one `.wav`, an `info.txt`, and optionally `lyrics.txt` and a `.jpg`/`.png` cover:

```
npm run make-flac -- --new "C:\Music\My Song"     # writes a blank info.txt to fill in
npm run make-flac -- "C:\Music\My Song"           # makes "Artist - Title.flac" next to the WAV
npm run make-flac -- "C:\Music" --out "%USERPROFILE%\Downloads\lullwater-flac"   # every song folder inside
```

Title, Artist and Genre are required. Several genres/artists/producers are separated with `;`. Besides the tags above it writes `PRODUCER` (used by the royalty report), `LYRICS`, `COPYRIGHT` and `AI_INFO` (shown in the song's About popup; songs uploaded before this was added need re-uploading to pick them up), and any other `Key: value` line as its own tag.

**If a track never shows up:** open DynamoDB, then the `TracksTableName` table, and find the item. `status` will be `ERROR` with an `error` message. The Lambda logs are in CloudWatch (`/aws/lambda/StreamingWebsite-IngestFn…`); ffmpeg's last lines of output are included in the `error` message.

## Accounts (sign-in)

Free listening stays anonymous. Accounts are for subscribers (and later playlists, favorites and buying).

- **Sign-in:** a Cognito user pool (`Listeners` in `infra/streaming-stack.ts`). The website's Account tab has its own
  forms (create account, 6-digit email code, sign in, forgot password) and talks to Cognito directly; there's no
  redirect to an AWS page. Passwords: at least 8 characters, no other rules.
- **No browser storage:** the sign-in is held in memory only (the client's no-cookies rule), so reloading the page
  signs the listener out. Free listening is unaffected.
- **Plans live on the server:** the `AccountsTableName` table has one row per account (`userId` = Cognito `sub`,
  `email`, `tier`). `GET /api/me` returns `{ user, tier }`; the website never decides the plan itself. Routes use
  `tierOf(user)` from `backend/shared/accounts.ts` (spend switch, play log).
- **Pretend payments:** while `MOCK_PAYMENTS` is `true` in `infra/constants.ts`, Subscribe saves the plan through
  `POST /api/me/plan` with no payment. Anyone signed in can give themselves any plan, so turn it off before going
  live; the payment provider's webhook will call `setTier()` instead.
- **Change a plan by hand:** DynamoDB console, then the accounts table, then edit the listener's `tier`
  (`free` / `basic` / `premium` / `corporate`). Takes effect on their next request.
- **Codes are emailed by Cognito's own sender** (no-reply@verificationemail.com, about 50 a day). Switch to SES with a
  Lullwater address before launch.
- **Local dev:** `npm --prefix frontend run dev:mock` fakes Cognito in memory; the email code is always `123456`.
  Against the deployed site (`SITE_URL=...`), `/auth-config.json` is proxied so real sign-in works.
- `requireAuth: true` on a route in `backend/api/routes.ts` makes it reject anonymous callers with 401.

## Website layout

One phone-shaped layout everywhere; on desktop it's a centered 480px column.

- **Home:** search, now-playing bar, 5 most common genres + "Show all" stay on screen; only the song list scrolls.
- **Now playing:** opened by tapping a song or the now-playing bar. Never scrolls. Left/right half of the cover = -10/+10 s. Loop cycles off -> loop -> repeat one; shuffle toggle.
- **Bottom bar:** Home, About, Donate (PayPal link), Shop (coming soon).
- **Genres** come from the FLAC `GENRE` tag (several values can be separated with `;`, `,` or `/`). Tracks added before genres were stored have none; re-upload them to pick up their genres.

### Updating a song

To change a song's tags, art or audio, upload the new FLAC to `raw/` with **exactly the same filename**. Once the new copy has finished transcoding it replaces the old one: likes carry over, and the old catalog entry, stream files and art are deleted. If the new upload fails, the old song stays up. A different filename counts as a new song, so the old one stays too.

Open reminders in the code are marked `TODO(<topic>)` (find them with `git grep -n TODO`). Each one has a GitHub issue: https://github.com/jnollen23/LulwaterStreamingTestServer/issues

To check the layout without the deployed backend (sample songs, playback won't work):

```bash
npm --prefix frontend run dev:mock
```

## Local frontend development

```powershell
$env:SITE_URL = "https://xxxx.cloudfront.net"; npm --prefix frontend run dev
```

This proxies `/api`, `/stream` and `/art` to the deployed site.

## Tests

```powershell
npm test            # run once
npm run test:watch  # re-run on every save
```

Automated tests for the logic (Vitest), in `test/`. AWS is mocked, so they run offline in about a second, cost
nothing and touch nothing deployed. They cover the API routes and their checks, the play log (30-second play rule, caps
on faked reports), the spend switch (thresholds, overrides, alert emails, Eastern midnight across daylight saving),
stream signing, playlist rewriting, ingest tag helpers, the royalty-report math and the genre filters. Screens and the
audio player aren't covered; check those by hand. Run `npm test` and `npm run typecheck` before each deploy.

## Not done yet

- Upload page on the website (planned behind login)
- Deleting tracks: currently a manual job (delete the DynamoDB item, plus `stream/<id>/`, `art/<id>.*` and `art/thumb/<id>.jpg` in S3). Replacing one is automatic — see "Updating a song"
- Custom domain name (currently uses the `*.cloudfront.net` address)

## Costs (rough)

- Idle: about $0–1/month. Lambda, API Gateway and DynamoDB are pay-per-use, and SSM standard parameters are free.
- Per upload: Lambda time while ffmpeg runs, typically 10–30 seconds per song at 3 GB memory, roughly $0.001 per track.
- Per listener: CloudFront transfer, about $0.085/GB. One hour at the 256k rendition is about 115 MB.
- Storage: S3, about $0.023/GB-month. FLAC originals are kept in `raw/`.

`npm run destroy` removes everything **except** the media bucket and the catalog table. Those are kept on purpose so the library is never lost by accident.

## Spend switch (free listeners)

Every 5 minutes the spend-guard Lambda adds up today's CloudFront traffic (since midnight US Eastern) and sets
the mode for **free** listeners — subscribers are never throttled:

| Today's traffic | Mode | Free listeners get |
|---|---|---|
| under `DEGRADED_AT_GB_PER_DAY` | normal | 64/128/256k as usual |
| from `DEGRADED_AT_GB_PER_DAY` | degraded | 64k only |
| from `OFF_AT_GB_PER_DAY` | off | "Free listening is paused for today" |

It goes back to normal by itself after midnight Eastern. Thresholds live in `infra/constants.ts` (placeholders until
the client confirms). Mode changes are logged as `SPEND SWITCH` in the SpendGuardFn CloudWatch logs and emailed to `ALERT_EMAILS`
(`infra/constants.ts`). After the first deploy, click the "Confirm subscription" link AWS emails to each address **within 3 days**:
AWS deletes unconfirmed subscriptions, and a redeploy will not recreate them. If one expires, re-subscribe with
`aws sns subscribe --topic-arn <SpendAlerts topic ARN> --protocol email --notification-endpoint <address> --region us-east-2`.

The same addresses are emailed if the spend guard itself breaks: errors in 3 of its last 4 runs, or no run for
15 minutes. Either way the switch is stuck in its current mode until it's fixed; `npm run streaming-mode -- degraded`
is a safe stopgap. A second "OK" email arrives once it recovers. Expect one or two of these right after a deploy
while the alarms get their first data.

Force a mode by hand (stays until you set `auto` again; takes effect within about 6 minutes):

```
npm run streaming-mode -- off
npm run streaming-mode -- auto
npm run streaming-mode            # show current mode
```
