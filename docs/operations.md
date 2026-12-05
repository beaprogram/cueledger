# Operation and troubleshooting

## HTTP contract

The Node service listens on port 8771 by default. Send the operator's Bearer key on every `/v1/` request. The demo roles use `cueledger-lab-planner` and `cueledger-lab-director`.

| Endpoint | Response |
| --- | --- |
| `GET /healthz` | Process readiness after the database opens |
| `GET /v1/state` | Latest board, layout version, and per-cue versions |
| `GET /v1/updates?after=N` | Current board if newer, 204 on idle timeout, or 503 with `Retry-After` at capacity |
| `GET /v1/events?after=N` | At most 64 accepted events after revision N |
| `GET /v1/metrics` | Process-local request and decision counters, active watches, and revision |
| `POST /v1/commands` | Snapshot, decision and duplicate flag. Status 200 for applied, 403 for forbidden, 409 for domain conflict, 400 for malformed input, or 413 for oversized input |

One request body is limited to 8 KiB. The default capacity is 32 waiting updates, released on settle or disconnect. HTTP snapshots and metrics carry `Cache-Control: no-store`. The client backs off with jitter on server or transport failures and retains planning commands until it can save a decision locally.

## Restore and debug

- **Stale note**. Compare its captured cue version to the current cue in `/v1/state`. In the web delivery panel, compare the saved and current text before choosing Reapply. That submits against the latest version with a new key. The Android planner opens the saved draft and requires a new save.
- **Uncertain live command**. Look at the current live cue and at `/v1/events`. If the connection dropped after a commit, the event still exists. An operator must recheck the current board before issuing another live command.
- **Repeating alerts**. Compare queue size, rejected and duplicate counters, and the revision. Repeated keys with the same input return the original decision. A different input with the same key returns `KEY_REUSED`.
- **Watch saturation**. Check waiters and overloaded counts in `/v1/metrics`. Close duplicate stations, check client backoff, and reproduce with `npm run bench -- --rounds 20`.
- **Cursor ahead of server**. A client may be holding a snapshot from a different rehearsal or a restored database. Restore the correct rehearsal or use a fresh client profile after copying needed drafts. The client preserves its last known revision.
- **Restart and verify**. Retain the Compose volume or the .local database. Run `npm run verify-replay` against the same database. Take a consistent SQLite backup with a backup-aware client, or stop the writer and preserve the database and any sidecars together. Replay is an integrity check across the ordered event log and snapshot.

## Operator mode and offline boundaries

Use the control-room URL with `?mode=server` for sessions on the local HTTP authority. In browser rehearsal, use **Open another station** to get a second replica in the same profile. The network toggle pauses that station while preserving its local outbox. In the native planner, the button performs the same role. Queued edits live in local profile data. Clearing site data or uninstalling the native app removes that local data.
