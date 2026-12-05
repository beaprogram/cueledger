# CueLedger

[![Verify and publish](https://github.com/beaprogram/cueledger/actions/workflows/verify.yml/badge.svg)](https://github.com/beaprogram/cueledger/actions/workflows/verify.yml)

CueLedger is a running-order system for live productions. The React control room and native Android planner share a versioned API. A planner can save a draft during a network outage. A director advances each cue against the current board revision, and the board allows one live cue at a time.

[Live App](https://beaprogram.github.io/cueledger/) · [Design decisions](docs/design.md) · [API and operations](docs/operations.md) · [48-posting market audit](docs/market-audit.md)

## Try the workflow

1. Open the rehearsal, then choose **Open another station**. It opens a planner in the same browser profile.
2. Put the planner offline and save a note on **House to half**.
3. In the control room, save different text on the same cue.
4. Reconnect the planner. Compare both versions in **Delivery**, then decide whether to reapply the draft.
5. In the control room, take and complete a cue. Dependent cues become available after their prerequisite finishes.

The public browser rehearsal uses IndexedDB and a service worker. State is shared by stations in one browser profile. The local backend provides shared state across browser contexts and Android. Both use synthetic rehearsal data.

## Hosted shared rehearsal

Choose **Start shared rehearsal** on the [live app](https://beaprogram.github.io/cueledger/), then open the planner invite on another browser or device. Each rehearsal gets an isolated in-memory SQLite board and distinct director and planner capabilities. Only the director can send live commands. The invite carries the planner capability in its URL fragment.

The [hosted API](https://cueledger-demo-api.onrender.com/healthz) allows browser requests from `https://beaprogram.github.io`. Rehearsals expire after 20 minutes, and Render can reset them when it restarts or idles. The browser rehearsal starts immediately and keeps its own state in IndexedDB. Use fictional data.

## Architecture

```mermaid
flowchart LR
    W[React control room] --> WQ[IndexedDB outbox]
    A[Android planner] --> AQ[Private durable outbox]
    WQ --> H[Versioned HTTP API]
    AQ --> H
    W -->|Online live controls| H
    H --> T[Serialized transition]
    R[Public browser rehearsal] -->|Same transition| I[IndexedDB authority]
    T --> S[(SQLite WAL)]
    S --> B[Board snapshot]
    S --> E[Ordered accepted events]
    S --> D[Idempotency receipts]
```

Cue edits compare the cue version. Adds and moves compare the layout version. Live commands compare the full board revision and require the director role. The server commits the board, event, and idempotency receipt in one transaction. A reconnect sends the original planning key and preserves a stale draft for review. Live commands are never placed in an outbox.

| Path | Contents |
| --- | --- |
| `src/` | Protocol, pure transition, replay, and client synchronization |
| `server/` | HTTP API, file-backed ledger, and serving the local web build |
| `web/` | React control room, IndexedDB, and service worker entry |
| `android/` | Native Java planner with an app-private outbox |
| `tests/`, `tools/` | Unit, HTTP, browser, container and Android checks, load runner and teardown |
| `docs/` | Design, benchmark evidence, operations, market audit, and release checklist |

## Run locally

Use Node 24.12+ and npm. The reference run used Node 24.22.1.

```sh
npm ci
npm run build
npm start
```

Open [the HTTP control room](http://127.0.0.1:8771/?mode=server). The default database is `.local/cueledger.db`. Stop the server with Ctrl+C. Local lab users are selected in the UI. Use a separate database for a second rehearsal by setting `CUELEDGER_DB`.

```sh
npm run typecheck
npm test
npx playwright install chromium
npm run test:e2e
npm run bench
npm run verify-replay
```

## Run in Docker

```sh
docker compose up --build --wait
curl -fsS http://127.0.0.1:8771/healthz
docker compose exec -T control npm run verify-replay
./tools/teardown.sh
```

On a disposable rehearsal, run `node tools/container-smoke.ts` to write a cue note, restart the service, and check its snapshot, event and duplicate receipt. `./tools/teardown.sh --purge-rehearsal` removes the CueLedger data volume as well as the containers. The default teardown preserves it. No cloud account is required.

## Run on Android

Install a JDK 17+, Android SDK platform 35, Build Tools 36.0.0, platform tools, and an API 35 emulator image. Set `JAVA_HOME` and `ANDROID_HOME` to those installations. Start an emulator through Android Studio and leave the host server running on port 8771. The standard emulator host alias is `10.0.2.2`.

```sh
./tools/build-android.sh
"$ANDROID_HOME/platform-tools/adb" install -r dist/android/cueledger.apk
"$ANDROID_HOME/platform-tools/adb" shell am start -n io.cueledger/.MainActivity
```

To verify restart recovery in a fresh emulator session, run `python3 tools/android-smoke.py` with `adb` on the PATH or under `$ANDROID_HOME/platform-tools/`. Set `ANDROID_SERIAL` when multiple devices are attached. The test updates the selected cue in the local rehearsal database. Use a disposable file through `CUELEDGER_DB` for that run. To remove the test app from the emulator, run `adb uninstall io.cueledger`.

## Reference benchmark

`npm run bench -- --output docs/benchmark.json` reproduces the 160-wave, 12-request burst workload. The reference run used loopback HTTP and file-backed SQLite WAL with synchronous FULL on an ARM64 Mac.

| Check | Result |
| --- | ---: |
| Write requests, including retries | 1,920 |
| Accepted writes / stale proposals / duplicate sends | 560 / 1,040 / 320 |
| Write latency p95 / p99 | 7.63 ms / 9.53 ms |
| p95 time to observe a newer revision during each burst | 7.23 ms |
| Write requests per second over the workload | 2,841.6 |
| Final snapshot readers that saw the same board | 6 of 6 |
| Extra watchers correctly rejected at the eight-slot test limit | 12 of 12 |
| Reconstructed board | Equal to stored revision 560 |

The conflict mix is controlled by the workload. The observed update timing starts at dispatch of the watch and burst, and includes localhost HTTP and JSON parsing. Results are a reference measurement for a single process and a six-cue board. See [raw benchmark output](docs/benchmark.json) for the environment and results.

## Hosting and scope

GitHub Actions verifies the system and publishes the static rehearsal to GitHub Pages. It needs no paid infrastructure or secrets. To publish a fork, select **GitHub Actions** under **Settings → Pages** and run **Verify and publish rehearsal** on its main branch. To remove public access, unpublish the Pages site from the same settings page.

The Compose and Android instructions run a separate local authority backed by a file-based SQLite database. The demo uses shared lab role keys with a loopback binding. See [the release checklist](docs/repository-checklist.md) for deployment boundaries.
