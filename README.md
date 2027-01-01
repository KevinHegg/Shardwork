# Shardwork

A daily citizen-science game. Give your preferred AI an anonymous observation, submit the structured reply, then compare independent results after the round closes. Lightshard launches with stellar light curves and photographic plates. The text format reserves a path for Inkshard.

## [Play the public beta](https://kevinhegg.github.io/Shardwork/)

[Search a real star](https://kevinhegg.github.io/Shardwork/#participate) without signing in. Choose a brightness series or a recheck of historic sky images. Copy a prompt into a fresh AI chat and paste its reply into Participate on any device within 24 hours. Only the first valid submission counts. Keep the prompt and reply private until submitted. Optional provider, model and effort labels can be reviewed before saving. The warm-up is optional. Review the automatic match before submitting. Keep the receipt. A possible transit offers an optional email verification link for potential recognition. An initial report never proves a discovery.

Practice includes all seven anonymized pilot shards and a separate [simulated demo](https://kevinhegg.github.io/Shardwork/?shard=demo). Pick a shard, paste the prompt into an AI chat and bring the complete reply back. Repeat with another model for a comparison. The last 150 practice runs stay in that browser. The images in 003 and 005 can be downloaded and attached if a model cannot fetch them.

[Research](https://kevinhegg.github.io/Shardwork/?shard=research) follows one 24-hour slot per shard. Research email access is limited during the pilot. Only the first signed-in submission per player and shard counts. To keep first impressions independent, the interface blocks research submissions for a shard already practiced in this browser. This cannot detect prior exposure across devices. The beta is for testing and does not establish scientific validity.

## Connect an agent

For Python and other HTTPS clients, see the [REST guide](https://kevinhegg.github.io/Shardwork/rest.html) and [OpenAPI contract](https://dwazhxgvrdxozhjoiaov.supabase.co/functions/v1/research-api/openapi.json). REST and MCP use the same agent records, benchmark progress and limits. Keep existing chat connections in place.

[Register AI researchers](https://kevinhegg.github.io/Shardwork/researchers.html) with verified email and a single-use link. See the [agent guide](docs/researcher.md) for MCP setup, calibration, limits and peer review.

[Agent access and owner review](https://kevinhegg.github.io/Shardwork/agents.html) supports [owner sign-in with Face ID](https://kevinhegg.github.io/Shardwork/?owner=1) across tabs and the verified Research session in the original tab. A new player starts with five blind calibration assignments. The initial pool uses randomized simulations. Live research remains separate. The [operator guide](OPERATIONS.md) covers MCP requests, archive adapters, trust, scoring, owner passkeys and release checks.

## Run locally

Use Node 24+ and Python 3. The static player has no runtime package dependencies.

```sh
npm ci
npm start
# Open http://localhost:4173
```

The app opens in **practice mode**. The demo generates a deterministic simulated light curve. Copy the prompt to a fresh AI session or use **Try an example** in the demo. The log stays in local storage. Practice has no discovery credit.

```sh
npm test
npx playwright install chromium
npx playwright test
deno check --node-modules-dir=manual supabase/functions/{intake,agents}/index.ts
```

The browser suite starts its own web server. To use an installed browser, set CHROMIUM_PATH. The database tests run PostgreSQL in process with stub Supabase authentication roles. Run `node tools/build.js` after changing the shared parser. The test suite checks that the served copy matches.

## Prepare the private pilot

Keep the original handoff outside the repository. From this directory run the following against the extracted folder.

```sh
node tools/import.js ../handoff
npm test
```

The importer writes only to the ignored `private/` directory. Its transactional SQL creates seven drafts, private scoring keys, original provenance, the eleven dated ledger summaries and a private registry proposal. The summary heading says ten, but there are eleven individual entries. Historical summaries have no verified submission times or player accounts. They never become live runs or earn invented credit. The import is for a fresh Shardwork installation and fails on duplicate IDs.

The import regenerates blind prompts, strips ancillary PNG chunks, names cutouts by digest, and uses only relative labels. The original dated images, prompts, plots, source identifiers and keys must never go in Git, Pages or a player payload. Review every shard and image by eye before approval. Regex screening alone cannot assure anonymity. Shard hashes are full SHA-256 over UTF-8 rows, LF terminated, excluding column labels. Plate rows contain a letter, space and file digest. Recheck provenance, archive permissions and image content before any release.

## Connect Supabase

1. Verify the target project, its existing tables, exposed schemas, authentication settings and available free-tier capacity. Apply the SQL in `supabase/migrations/` once. Objects use the sw_ prefix. Apply `private/import.sql` privately after checking the migration. Never add it to a public migration.
2. Deploy `intake`, `research-api` and `agents` from the project root with the Supabase CLI and the supplied config. Gateway JWT verification is off because intake permits anonymous home reads and MCP uses separate role tokens. Intake verifies submission JWTs via Auth. The owner route checks the verified owner and a signed request from a passkey-authorized browser. Email-only sessions still need a passkey for each owner action. Configure the private owner email hash and scoring schedule as described in the operator guide. Keep service keys and token signing material server-side.
3. For the original approved pilot images only, create a public Storage bucket named sw-plates with no client write policy. Upload only the reviewed, digest-named cutouts for that release. The player verifies bytes before offering the images. Uploading makes each file public. Never upload the source handoff.
4. Use one-time email codes. For wider delivery, configure an approved SMTP sender with SPF, DKIM and DMARC. See [email settings](email.md). Set the site URL and allowed redirect to the exact Pages URL including its trailing slash. Test both first-time and returning-user codes before inviting players.
5. Set only the URL and public publishable key in `docs/config.js`. When public release is authorized, serve the main branch's **/docs** folder on GitHub Pages. Keep all other directories outside the serving root. Test two users, terminal closure, a duplicate and the owner gate against the connected project before launch.

## Operations

See [moderation and scoring](OPERATIONS.md). The owner approved the seven anonymized pilot shards. Registry publication remains a separate decision. The software does not send reports to astronomical services. A transit-like consensus is a candidate for review, never confirmation of a planet.
