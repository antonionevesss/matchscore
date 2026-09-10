# Changelog

All notable changes to Matchday Control are documented here.

## [2.0.3] - 2026-09-10

### Added

- Support for a backup OBS WebSocket host/IP (`obs.backupHost`) with automatic connection failover, candidate retry, and status display in the web panel.

### Changed

- Transitioning to the second half (`SECOND_HALF`) now starts with the timer paused at 45:00, matching the first half behavior so the operator can start the clock on the referee's whistle.

## [2.0.2] - 2026-09-09

### Fixed

- Prevented OBS text sources from observing an empty output file by updating existing scoreboard files without truncating them before the replacement content is written.
- Kept the web/mobile clock aligned on high-latency connections by calibrating its server offset only from HTTP responses with measured round-trip timing; unmeasured SSE timestamps no longer drag the clock behind.
- Replayed an operator command once after a version conflict, preventing simultaneous controls on two devices from silently dropping a goal or clock action.
- Replaced raw browser network errors with the localized offline/reconnecting state while preserving the cached match snapshot.
- Added bounded automatic retries when the OBS preview projector is not ready during the first connection attempt.
- Added regression coverage for concurrent output readers, high-latency clock synchronization, multi-panel conflicts, offline errors, and projector recovery.

## [2.0.1] - 2026-09-09

### Fixed

- Eliminated clock second skipping on OBS and web/mobile UI by replacing `renameSync` with direct in-place writes (`writeFileSync`) for scoreboard files, avoiding Windows `EPERM` handle sharing collisions with OBS Studio.
- Reduced failed write backoff delay for the match clock from 1000ms to 50ms (next tick), preventing 1-second write lockouts.
- Increased server clock evaluation frequency from 100ms to 25ms (`CLOCK_TICK_MS = 25`), aligning `Clock.txt` file updates within ~12ms of the second transition and eliminating beat-frequency aliasing with OBS's 1.0s file polling timer.
- Decoupled SSE snapshot broadcasting from disk I/O so client updates fire immediately when the mathematical clock second changes.
- Synchronized client UI clock extrapolation to continuous monotonic server epoch time (`estimatedServerNowMs()`), eliminating phase jitter and stutters caused by network latency variations over 5G and Tailscale.
- Accelerated UI display timer to 50ms for responsive, seamless second transitions.

## [2.0.0] - 2026-09-08

### Added

- Offline App Shell caching via a dedicated Service Worker (`/sw.js`), ensuring instant 0ms reload and completely eliminating browser network error screens during cellular roaming, weak signal, or Tailscale reconnection.
- Outbound keepalive ping endpoint (`GET /api/ping` 204 No Content) and 15-second client keepalive to maintain carrier 5G CGNAT port mappings active.
- Immediate route waking and SSE reconnection on mobile `visibilitychange` when turning on the screen.
- Offline state persistence in `localStorage` for instant rendering of teams, scores, periods, and custom OBS scene buttons upon boot or reload.
- Non-blocking OBS scene button feedback with localized pending state (`.btn--pending`) and animated spinner.
- Bilingual timeout notice when the server cannot be reached within the 3.5s limit.

### Changed

- Replaced global UI locking (`ui.obsBusy`) on scene buttons with decoupled individual button pending states.
- Reduced OBS scene switch network timeout from 6s to 3.5s for fast failure feedback on mobile networks.
- Streamlined SSE watchdog with 12s timeout and 3s interval for quick recovery from dead cellular sockets.

## [1.9.0] - 2026-08-30

### Fixed

- Replaced blocking PowerShell and `tasklist` subprocess execution with native sub-millisecond Win32 FFI calls (`kernel32.dll` and Toolhelp32 snapshots) for process lifecycle checks.
- Cached matchday state in RAM on the server, eliminating 600 SQLite queries and JSON parses per minute during clock ticks (`tickClock` runs in ~0.01ms).
- Decoupled clock display updates from full DOM reconstruction in the web interface, rendering smoothly at 60 FPS without tearing, garbage collection stutter, or button lag.
- Locked UI clock rendering directly to the server-authoritative second emitted on disk updates, guaranteeing 100% mathematical synchronization between the UI and OBS `Clock.txt`.
- Hardened HTTP and SSE streams with 6-second `AbortController` timeouts, automatic SSE keep-alive watchdogs, and screen wake / visibility resynchronization for resilient wireless operation.
- Eliminated self-destructive watchdog process termination and routine disk write probes during health checks.
- Added micro-retries for atomic file writes on Windows NTFS to tolerate transient OBS file read locks.

### Changed

- Configured Windows scheduled task installer (`install-service.cmd`) with unlimited execution time (`ExecutionTimeLimit = 0`) and automatic restart resilience.
- Throttled OBS WebSocket retry logging to state transitions, eliminating disk I/O churn and log bloat when OBS is offline.

## [1.8.2] - 2026-08-29

### Fixed

- Fixed a regression where OBS could miss or skip `Clock.txt` updates while the control panel clock continued normally.
- Moved periodic OBS process detection off the synchronous event loop so it cannot interrupt clock ticks.
- Kept the UI, SSE snapshots, and text output aligned to the same server-authoritative timestamp.

### Changed

- Added the authoritative clock period limit to server snapshots so every client uses the configured match limit.
- Hardened runtime file parsing and lifecycle cleanup, and simplified shared process and diagnostic helpers.

## [1.8.1] - 2026-08-29

### Fixed

- Fixed clock synchronization between the control panel and `Clock.txt`.
- The control panel now interpolates from the server-authoritative timestamp, avoiding visible stalls and jumps between SSE updates.
- Clock start, pause, adjustment, SSE snapshots, and text output now share the same timestamp reference.

## [1.8.0] - 2026-08-29

### Added

- Reorganized the control panel into Game, Status, and Settings pages with hash navigation.
- Added an operational status dashboard for the server, output files, OBS connection and process, active scene, projector, and last checks.
- Added structured persistent logs with timestamps, categories, levels, search, filters, and export.
- Added OBS recovery controls for launch, retry, focus, preview projector, active scene feedback, and configurable scene buttons including initial music.
- Added bilingual English and Portuguese (Portugal) interface support throughout the new pages.

### Changed

- Reworked the interface with a black/graphite and gold visual system, responsive mobile layout, accessible focus states, and compact segmented navigation.
- Improved the mobile layout with compact two-column status cards and reduced redundant page headings.
- Redesigned notifications with severity styling and quick dismissal by clicking the notification, using the close button, or pressing Enter/Space.
- OBS is launched independently so closing Matchday Control does not close OBS.

### Fixed

- Prevented duplicate OBS/projector requests when an existing visible instance or window is already detected.
- Improved projector/process detection and reconnection feedback.
- Added startup diagnostics persistence for failures that occur before the server is ready.

[2.0.3]: https://github.com/antonionevesss/matchscore/releases/tag/v2.0.3
[2.0.2]: https://github.com/antonionevesss/matchscore/releases/tag/v2.0.2
[2.0.1]: https://github.com/antonionevesss/matchscore/releases/tag/v2.0.1
[2.0.0]: https://github.com/antonionevesss/matchscore/releases/tag/v2.0.0
[1.9.0]: https://github.com/antonionevesss/matchscore/releases/tag/v1.9.0
[1.8.2]: https://github.com/antonionevesss/matchscore/releases/tag/v1.8.2
[1.8.1]: https://github.com/antonionevesss/matchscore/releases/tag/v1.8.1
[1.8.0]: https://github.com/antonionevesss/matchscore/releases/tag/v1.8.0
