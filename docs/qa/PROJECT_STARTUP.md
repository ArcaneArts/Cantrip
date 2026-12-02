# Measure startup into a project chat

Build the workspace packages, Rust server, and Rust worker from the checkout under test. Pass the executables reported by the builds. Install the Playwright Chromium used by the repository.

```sh
node scripts/qa/project-startup-browser.mjs \
  --server "$CANTRIP_BENCH_SERVER" --worker "$CANTRIP_BENCH_WORKER" \
  --output /tmp/cantrip-startup-browser.json
```

Add `--native` on macOS to measure a new Tauri process with a hidden WKWebView. The fixture builds the desktop app once, seeds a disposable local account, imports its recovery file, and reopens the saved project in further processes. The benchmark checks that the fixture app stays in the background. The native development binary loads compiled frontend assets from the fixture's loopback origin. The test controller uses that same origin and keeps one pending command read so WebView timer throttling does not stall input. The report identifies the setup stage if preparation fails and preserves failed samples alongside successful samples. The browser run measures a headless Chromium reload. Add `--vite-dev` to use a fresh Vite development server. The report includes the marks from the first browser navigation before project fixture setup, then measures the authenticated reloads separately.

Pass `--codex` and `--cli` with local executable paths to measure the first accepted prompt in the final sample. The normal Cantrip worker and Codex runtime use a disposable loopback model endpoint. Both runtimes check that the reply arrives in the chat. This uses no subscription account. Add `--skip-send` to verify launch and navigation independently of model submission while retaining the same console fixture.

The default fixture contains eight projects, a 140-message encrypted transcript, and 1,100 uncommitted changes in an unrelated checkout. Use the same `--projects`, `--worktrees` (additional linked worktrees in the selected project), `--messages`, `--changes`, `--consoles`, and `--samples` values when comparing changes. The default is 20 samples, with 4.5 seconds between launches to limit load from the benchmark itself. Use `--interval-ms 0` for back-to-back launch stress. The final connected sample opens another chat and a repository file.

Use `--scenario restarted` to restart the same fixture server before each measured launch. The report includes the server restart time and begins measuring the next startup after the bootstrap route responds. `restartAndUsableMs` combines those durations. Chromium also supports `cold-cache`, `slow-unrelated`, and `offline`. The cold-cache case bypasses the HTTP cache and discards the project resume snapshot while retaining account keys and saved layout. `slow-unrelated` delays worktree reads for unrelated projects by two seconds. `slow-worker` forces relay transport and adds 500 ms per direction to real worker WebSocket traffic. The offline case stops the fixture worker and measures restored chat and drafting.

Use `--scenario restarted-delayed` in Chromium to hold settings and the full project catalog for 2.5 seconds after a server restart. The live snapshot must be ready to acknowledge before those reads return. `liveRecoverySnapshotMs` is measured from document navigation and reports when the client sent the resync acknowledgement.

Add `--scenario late-server --samples 1` to test the devtop client starting before the local server in headless Chromium or with `--native` for a hidden Tauri process. The test uses the server development launcher with the supplied Rust binary and disposable ports, profile, and Vite origin. It stops the fixture server after saving the workspace, reopens the client, and starts the server after a controlled 125-second wait. Chromium starts the wait at its first failed bootstrap request. The native runner starts the wait when its loading phase or port error appears. Set `--late-server-ms 2500` for a shorter control run. The fixture publishes the build phase during that controlled delay and requires the loading bolt to remain visible. Add `--late-server-unconfirmed` to omit the launcher phase and verify recovery after the connection error screen appears. Add `--late-server-port-conflict --late-server-ms 2500` to occupy the actual Rust listener port, verify the failure shown in Cantrip, and release the port before restarting the server. The report records the screen state, bootstrap attempts, release time, and successful server bootstrap. When automatic recovery fails and Chromium shows **Try again**, the Chromium runner measures manual recovery as a control and still reports the test as failed. These scenarios use a prebuilt server. Use the developer setup timings below to measure Cargo builds.

Use `--scenario slow-navigation` in Chromium to hold settings, the full picker catalog, Explorer inventory, and pane layout by 2.5 seconds. The first Files and Chats rows, saved transcript, and editable draft must appear while pane layout is pending. The final sample adds a message during startup and checks that it arrives. Use `--messages 180` to exercise scrolling for older messages before the pane connects. The harness also checks that the draft survives the transition to the connected pane.

Use `--scenario chat-reconnect` with `--codex` and `--cli` to restart the fixture worker while the saved transcript and draft are visible. The final sample records when the browser detects reconnect and when the first prompt is accepted. It switches away during the response and checks that the completion badge clears when the chat is reopened. Add `--consoles 12` to populate retained managed consoles through the normal worker before the restart. The fixture admits the worker for encrypted chat and creates the retained conversations without opening panes for them. The browser report also lists the unopened surface inventories requested before the startup milestone.

Use `--scenario active-server-restart --samples 1` with `--codex` and `--cli` to verify a real turn accepted before the server exits. The provider holds its answer while the original worker and the browser connect to the replacement server. The test then checks that the reply renders once and that Cantrip submitted the turn only once.

Use `--scenario worktree-files` in Chromium to switch to a linked worktree while a Primary directory response is held. The final sample releases the old response, opens files and creates two files in the linked checkout, verifies that both writes reuse one Explorer, and switches to an attached external folder with distinct contents.

Use `--scenario large-worktree` in Chromium to put the changed files in the active checkout. The final sample makes another real change, observes its bounded App Live status summary, and reads every changed path through revision-bound pages of up to 250 files.

Use `--scenario warm-resume --samples 1` in Chromium to close the app with an encrypted resume snapshot, add a chat message, and replace a root file. Hold the fresh reads on launch and verify that Cantrip shows the saved data until the new message and file arrive. Reopen after deleting the disposable project to check that its snapshot is discarded. Add `--warm-resume-directory-failures` to exhaust the normal directory retry budget with controlled HTTP 503s. The saved rows must stay visible and refresh when Retry gets a successful response.

## Time the full devtop command

Run the macOS launcher probe with disposable ports and a hidden desktop.

```sh
node scripts/qa/devtop-startup.mjs \
  --server-target "$CANTRIP_BENCH_SERVER_TARGET" \
  --desktop-target "$CANTRIP_BENCH_DESKTOP_TARGET" \
  --codex "$CANTRIP_BENCH_CODEX" --cli "$CANTRIP_BENCH_CLI" \
  --output /tmp/cantrip-devtop-startup.json
```

Pass isolated Cargo target directories. The probe uses the real Cargo build and inserts a controlled 125-second wait before the server build. The report separates that wait from Cargo and records the native process, server listener, native session, and worker connection. Chromium observes the loading bolt and automatic bootstrap on the same dev frontend. Add `--hold-ms 0 --reuse-profile /tmp/cantrip-devtop-startup.json` and choose a new output path to time an unchanged relaunch with the same disposable profile, ports, and artifacts. For a clean build, pass empty target directories, use `--hold-ms 0`, and set `--timeout-ms` to suit the machine. Do not reuse a fixture report from an active run.

## Read the report

- `usableMs` ends when the selected project, saved transcript, draft input, and real sidebar rows have been exercised. Files and Chats use separate sidebar tabs. The harness switches between them as part of the measurement.
- `firstFileMs`, `firstChatMs`, `transcriptMs`, `composerMs`, `freshMessagesMs`, and `firstSendMs` show when each operation completed. The first-send sample starts sending after the other checks pass.
- Webview marks start at document navigation. Browser frame marks depend on the runtime scheduling animation frames. The native runner's launch times start before spawning the desktop process.
- API traces include time to finish the response and response body bytes observed at the fixture proxy. Server-Timing values measure database connection acquisition and awaited worker commands inside the request task. Parallel waits can overlap. Detached work has its own logs.
- The JSON report stores host, fixture, scenario, individual requests and samples, and p50 and p95 estimates. The fixture keeps worker and server logs under the printed `.qa/editor-*` directory.
- For developer setup timings, set `CANTRIP_DEV_STARTUP_TIMINGS=1` when running `pnpm devtop`. The log records the handoff to the concurrent services and the local worker artifact. Measure Vite availability, native application launch, local server health, and worker connection separately. Cargo checks build freshness on every launch. Vite and the desktop can start before the local worker finishes preparing Codex. The native benchmark reports its desktop preparation separately. Its measured launches begin only after the fixture verifies that the encrypted resume snapshot contains the expected transcript and a real root file.
