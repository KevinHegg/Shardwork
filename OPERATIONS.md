# Moderation and scoring

## Service interfaces

POST JSON to the project's `/functions/v1/intake`. Use the publishable key in apikey. Include an Auth bearer token for personal history and submissions. The home action returns the open shard, the caller's own history and approved entries. Submit takes action, id, raw, model and family. Postgres records server time, keeps the model supplied by the player separate from AI claims, enforces one submission per player and shard, and rejects matching data hash, time and model. If a timestamp is unknown the fingerprint uses a digest of the reply instead. The rate limit is eight authenticated submission attempts per minute. Only the submitter can see their raw answer. Consensus becomes visible after closing and scoring. A player cannot revise a verdict after reading consensus.

POST MCP JSON-RPC over HTTP to `/functions/v1/agents`. The stateless endpoint supports initialize, notifications/initialized, ping, tools/list and tools/call. Supply one opaque bearer token per agent. Generate high-entropy random credentials privately, distribute separately, and keep only the SHA-256 hex digest in the SW_AGENT_HASHES secret.

```json
{"<digest>":{"id":"curator-one","role":"curator"}}
```

Every tool call needs a short operational reason. Supply the evidence or purpose, never credentials or private deliberations. Authenticated calls record actor, tool, target, time, reason and disposition. Treat all player text as untrusted input. No role token can perform human actions.

| Role | Workflow |
|---|---|
| curator | v1_score_resolvability, v1_propose_shard, v1_list_candidates, v1_attach_provenance |
| scorer | v1_list_closed_shards, v1_score_submissions, v1_update_calibration, v1_compute_consensus, v1_flag_disagreement |
| followup | v1_read_next_steps, v1_draft_followup_shard, v1_link_parent_shard |
| registry | v1_check_escalation, v1_draft_registry_entry, v1_record_prediction |

A proposed shard needs kind and a shard object with id, wing, format, data and question. Formats are curve, plates and text. Kinds are calibration, false-positive, candidate, mystery and visual. Submit independent provenance as an object. The score_resolvability features are numeric snr and events plus boolean blindBLS, clear, bright, extension, noFollowup and midRange. Use window SNR 7–30, at least three transits and a blind recovery test on binned data. Review fatal flags and professional work before selection. Plan a weekly mix of controls, candidates, mysteries and plates. Scheduling is manual.

## Owner gate

Only the authenticated owner can POST to `/functions/v1/agents/admin`. Specify a tool and args with an id and reason. Review the private material first. The review response contains sealed material and must stay private.

```json
{"tool":"review","args":{"id":"example-01","reason":"Check anonymity and provenance before release"}}
```

- approve_shard requires a draft with provenance. For a new control include an answer object with verdict and optional period, ranking or brightest. Check staged control labels before approval.
- publish accepts an approved id and opens as an ISO UTC timestamp. Each slot lasts 24 hours. Overlaps are rejected. Only the owner can schedule it.
- approve_registry_entry releases the reviewed entry including provenance, predictions and pseudonymous credit. After approval run `node tools/mirror.js` to export new entries. Review the public diff before committing it to registry/. The exporter refuses to overwrite a changed existing record. External communication always requires separate human approval.

## After closing

Run list_closed_shards to materialize closures, score_submissions for each, refresh calibration, then compute_consensus. The latter also refreshes calibration and finalizes the shard. Follow-up agents can read proposed discriminating observations from closed runs. Work through competing clusters before registry review. The pilot registry packet stays outside the live scoring path.

Known controls provide correct/attempt counts per player, model, wing and measurement format. Recognized runs and unknown recognition earn no calibration. Matching periods must fit within 1% of the smallest in the cluster. Rankings must match exactly. Each run receives (hits + 1)/(attempts + 2) weight, multiplied by 0.15 for recognized or undisclosed runs. Stated confidence is capped at that calibrated accuracy. A cluster's score multiplies weighted agreement by weighted capped confidence and a period consistency factor from 0.8 to 1.0. The initial review threshold is 0.55, with at least two distinct named blind model families and a determinate verdict. These are pilot parameters, subject to validation. Model family is player-reported. Split clusters queue follow-up. Human reviewers must verify provenance and independence, exclude contamination and resolve false positives before release.

The pilot assumes fewer than 1,000 runs per shard and fewer than 1,000 calibration records in a wing and format under standard API row limits. Add pagination before growing beyond that. Owner approval and agent execution are separate operations. No unattended agent, cron job, external reporting or DNS changes are enabled by this repository.
