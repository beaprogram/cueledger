# Design and project selection

CueLedger coordinates a live production running order. A stage manager can take or complete a cue while a backstage planner changes notes, even when the planner loses Wi-Fi. Planning edits can wait for delivery. Live commands have a different deadline and require fresh state.

## Hiring signals

| Signal in the 48-posting sample | Implementation and evidence |
| --- | --- |
| API contracts, 39 | One versioned command and snapshot protocol shared by a React control room, a native Android planner, and test clients |
| Design-to-release ownership, 34 | Local server, container with persistent state, emulator workflow, automated verification, and public browser rehearsal |
| Performance and latency, 33 | File-backed benchmark with concurrent writes, latency percentiles, and tested overload responses |
| Distributed services and scalability, 32 | Explicit replica boundaries, bounded watchers, idempotency receipts, and a documented single-writer limit |
| TypeScript or JavaScript, 27, React or Next.js, 21 | Strictly typed reducer and transport, React control room, and browser-native persistence |
| Debugging and monitoring, 27 | Decision codes, lag and capacity signals, ordered accepted events, and deterministic replay |
| Testing, 22, reliability and recovery, 20 | Transaction fault injection, real HTTP races, offline reloads, service-worker caching, and a persistence check after container restart |

See the [market audit](market-audit.md) for track-level results and source postings. Java uses the native Android widget and lifecycle APIs and gives the client a build independent of the web toolchain. The local service uses Node 24's SQLite binding. An emulator alone is sufficient to run the native client.

A to-do or generic CRUD app mainly tests individual record updates. Generic chat makes delivery relevant but usually leaves ordering and conflict policy to a provider. Weather and personal trackers mostly read or replace records. Basic storefronts are familiar, but stock concurrency is the one common invariant in an otherwise broad feature set. CueLedger puts concurrent writers, durable reconnect, human conflict resolution, stale live actions, and cross-client verification in one workflow.

The capstone depth comes from identifying which writes can commute, enforcing multi-cue invariants in the authoritative transaction, separating transport retry from the operator's intent, and producing repeatable evidence when the transport or writer fails. A candidate can explain who owns a decision, show the smallest counterexample to last-write-wins, and walk from a client conflict to the database receipt. Those are the design decisions behind the screens.

## Concurrency contract

| Operation | Compare-and-set scope | Reconnect |
| --- | --- | --- |
| Edit a queued cue note | Cue version | Durable outbox, review if stale |
| Add a cue or move a queued cue by one slot | Layout version | Durable outbox, review if stale |
| Take, complete, or skip a cue | Global board revision and director role | Explicit online action only |

Note edits on independent cues can both commit even if they originate from the same snapshot. Reordering preserves prerequisites. A skipped prerequisite blocks dependent cues. The server accepts a first take only when no cue is live and its prerequisite is satisfied. Accepted commands advance one global revision. A duplicate returns its original decision plus the current snapshot. The accepted log alone reconstructs the board.

## Scope

One show and one authoritative writer keep the ordering model explicit. SQLite WAL and synchronous FULL put accepted snapshots, events, and receipts in one transaction. The process serializes writes and wakes local subscribers. Running multiple HTTP processes over the same file would require a cross-process wake mechanism. The board is capped at 128 cues, so full snapshots stay bounded. SQLite history grows with usage. Archive and checkpoint policies are a separate operational decision for a long-running installation.

The project uses synthetic rehearsal data. The static website runs the same transition function in IndexedDB, shares state between tabs in the same browser profile, and supports offline reload. Independent devices use the local server. Its lab keys identify roles for testing and each key is shared. Network exposure for a real installation would require unique users, TLS, isolated shows, backup and retention procedures, and authorization tied to each show. The project has no connection to stage hardware.
