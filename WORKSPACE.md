# MarsL working handoff

## Start here (2026-11-29)

- Source of truth: [main](https://github.com/gidang98/MarsL/tree/main). Check HEAD and GAME_VERSION in server.js before editing. Never reuse a release number for a different commit.
- Active task ledger: [#108](https://github.com/gidang98/MarsL/issues/108). Shared AI claims/handoffs: [#1](https://github.com/gidang98/MarsL/issues/1). Read latest comments before starting, before integrating and before deploying. Record blockers and verification evidence there; do not make a main-only documentation commit that triggers a same-version deployment.
- Latest successful production deployment: 1.0.597, commit 6a90647c, [run 46773287129](https://github.com/gidang98/MarsL/actions/runs/46773287129), all three worlds. Check the ledger for newer verification.
- Use Node 22, npm ci, npm test, node --check server.js, node scripts/build-release.js, node --check dist/server.js, node scripts/smoke-release.js. PR verification additionally runs mobile Chromium and WebKit with BROWSER_SMOKE=1. Use isolated temporary data, never production databases for tests.
- Source: server.js (game/backend/version/patch notes), client/game-page.js (active browser template), scripts/build-release.js (standalone dist/server.js). Search symbols with bounded reads. Never deploy a scratch copy.
- Main pushes automatically deploy to all three servers. Manual verify is read-only. Merge only reviewed, tested, fresh candidates; do not merge outdated release branches wholesale.

## Current release scope

1.0.608 candidate: the Room is isometric. `GRID` in `lib/room.js` is now 12x12 with 8 hanging places (4 per wall); layouts saved on the first 8x6 floor stay valid (a test keeps that). The `room` chunk draws the floor, two walls, window and pieces in code from blocks (`roomBox`, `roomPt` project a cell; x runs to the lower right, y to the lower left, 48x24 px per cell) and has zoom buttons. Still decoration only; no server logic changed apart from the grid. The release also has 48 pieces (24 new, appended after the old ones in each category). Counted sources (crate, trade, quest) now use thresholds with catch-up in `pieceFor`: a player with fewer pieces than steps reached gets the next piece on the next action, so a longer list never skips players who are ahead. To add a piece: append it to `PIECES` in its category, add one step to that source in `SOURCES` (the test checks one step per piece), draw it in the room chunk (`roomArt`, `roomHang`, `roomWindow` or `roomPal`) and add its 12 translations.

1.0.607 candidate: the Room, a separate page (🛋️ button in the top buttons, view `room`) where a player furnishes an 8x6 room with 24 code-drawn pieces. Rules, earning and the layout check are in `lib/room.js` (pure, inlined into `dist/server.js` by `scripts/build-release.js`); server glue is the `THE ROOM` block in `server.js` (tables `decor_owned`, `decor_prog`, `room_layout`; `GET/POST /api/room`, `POST /api/room/seen`; `roomNew` in the colony snapshot; hooks wrapped in try/catch in setMilestone, giveBadge, `/api/daily`, meteor crate claim, `/api/npc-trade`, `/api/quest`). The client code is its own lazy chunk `room` (`room[A-Z]*` functions in `lib/lazy-chunks.js`; styles are injected when the chunk loads). Pieces are decoration only. Tests: `tests/room.test.js`, `tests/room-page.test.js`.

1.0.600 cleanup: removed the unused modular copy (config/, routes/, render/, most of game/ and lib/, stale client files, their tests, five dependencies and dead functions). The live code is server.js, client/game-page.js, game/battle-odds.js, game/trade-schedule.js and lib/ (css-split, gateway, lazy-chunks, lazy-plan.json, runtime-timing). lib/migrate.js and migrations/ remain for Docker only. Older notes below may mention removed files.

1.0.598 candidate: new names for the wandering traders (`TRADER_NAMES`, mirrored in `config/ui.js`; `tests/trader-names.test.js` keeps them distinct and in sync). Caravans already on the map keep their old name until they expire. Nothing else changes.

1.0.596 candidate (former PR #133, renumbered after 1.0.595): compact commander display and rolling Hunt encounters. Server-side encounter IDs reject stale tap batches; the five-minute clock restarts on a catch without carrying damage or refilling tap credits. Offline catch-up remains bounded. A legacy wall-clock checkpoint protects the roster against replay on code rollback. Verify the candidate and live release before updating the production marker.

1.0.595 startup split: `lib/lazy-chunks.js` serves the game script as a public core (start page, signup, login, server choice) plus a `game` chunk and per-sheet chunks; `lib/css-split.js` serves the start page a stylesheet without game-only rules, and the complete one loads with the game file. Both use `lib/lazy-plan.json`, which since 1.0.597 also lists the drawn icons (gi-…) the start page never shows; those join the sprite from the game file (`LZ_icons`). Anything not on the plan stays in the core, so new code is safe; after larger start-page or login changes run `NODE_PATH=<acorn+playwright> node scripts/plan-lazy-chunks.js` (tests report a stale plan). Smoke boots a logged-in game on Chromium and WebKit.

1.0.592 combines compact battle report titles, landing previews captured from isolated demo accounts, and the hosted archive rollback rehearsal. Use the manual landing capture workflow to refresh previews. The release also includes the account erasure and player safety changes from PR #127. Check issue #108 for the verified production revision.

1.0.580 building art: versioned atlases and manifest in `assets/buildings/`, 72 registry-matched sprites extracted by `scripts/extract-building-art.py`. The colony list, build cards and detail panel use tribe/type artwork with responsive dimensions and separate level badges. Deploy preflight compares public WebP checksums, archives original changed sprites, uploads changed files only, restarts normally and verifies all 72 live bytes per server. The code-only rollback workflow does not restore original artwork; use the separate pre-deployment building-art backup for that if required. Never overwrite unrelated art or player data.

1.0.579 startup recovery: independent boot/media/action request budgets, no-store shell, immutable current asset hashes, retired-script one-shot navigation recovery, startup watchdog/manual retry and Retry-After handling. HTTP and browser regression checks added. Root HTTP cause on the reported device is not yet independently reproduced. Verify candidate and deployed release.

1.0.578 performance: bounded IP/account protection; indexed SQLite lookups, batched farmlist/alliance/ranking/league/market queries; paginated inbox/reports/ranking; cached public projections; persistent bounded noncritical mail retries; verified release archive and explicit rollback workflow. SQLite is in-process; no network pool is needed. WAL only on supported local filesystem. No configured SMS or player upload service; artwork uses SFTP. Keep game ticks transactional.

## Production checks

- OpenTest: https://marsl-game.com/api/config (open-test)
- Classic: https://classic.marsl-game.com/api/config (classic)
- Speed: https://speed.marsl-game.com/api/config (speed-test)
- Verify exact version, release commit, server ID and homepage asset loading. Check art/unit-alien-spitter.webp on each world.
- Provider edge DDoS controls, current disk/journal mode, physical mobile devices and rollback rehearsal remain tracked in #108. Never send attack traffic, expose credentials, or replace player data. A real rollback requires compatible schema and recent backup confirmation.
- Use .github/workflows/deploy-alwaysdata.yml; archived releases are produced only after successful verification. Rollback workflow restores code only. Database backups use VACUUM INTO or sqlite3 .backup; never copy a live WAL database unsafely.

## Rehearse code and artwork rollback

Run **Verify release candidate** with `rollback_run_id` set to the previous successful all-world deployment and `rollback_from_run_id` set to the newer deployment whose backup was captured immediately before that deploy. Both runs must be on `main` and their artifacts must still be available. An artwork-changing fixture is 46147059290 → 46146166424. The verification job checks the archive digests and each world's backup, then tests the two archived builds against the same temporary database and verifies all managed sprite checksums before and after. Supplying only `rollback_run_id` rehearses code rollback from the checked-out build.

## Source navigation

- Storage: capacityAt, storageOf, capacities
- Market: TRIBE_PERKS, swapRate, marketData, /api/swap, /api/redistribute
- Funding UI: ndCanFund, ndFund, data-fund, data-nd-go
- Movements: TRAFFIC, renderTraffic, movesSheet
- Releases: GAME_VERSION, PATCH_NOTES, RELEASE_COMMIT
- Server setup: SERVER_LIST, THIS_SERVER, DATA_DIR
- State: withColony, snapshot, update
- Icons: GI_MAP, GI_RE, GI_RE_G, giWalk, #gi-sprite (outline copy gio and gib-* body).
- Discord bot is separate in discord-bot/; real Discord setup needs owner token.

## Historical records

Older candidate notes, abandoned base hashes and stale release instructions remain accessible in Git history. Do not follow old REBASE.md instructions. For earlier release evidence consult the original commit, PR and Actions run. Preserve unmerged work on its original branch rather than overwriting main.

## Binary artwork delivery (no local Git login required)
- Keep generated artwork in versioned atlases and include manifest SHA-256, canonical RGBA hashes and exact registry keys. Field atlas layout: 4 columns (stages), 4 rows (wood, stone, metal, food); all three tribes; absolute level thresholds 5, 10, 16.
- If local Git/SFTP is unavailable, package exact binary bytes as base64 text in a generated installer/transfer artifact. A connected GitHub session can read that text and submit the base64 directly using the Git Data API create-blob endpoint. Compare returned blob SHA to `git hash-object` of the original file. Do not copy giant base64 strings into chat or use lossy screenshot bytes.
- Use Git Data API tree + commit based on the current main HEAD; include atlas blobs, manifest, registry, tests and a unique GAME_VERSION in one commit. Never force-push or deploy code that selects sprites before those sprites are available. If source file reads hit size limits, use its tree blob SHA and fetch the blob.
- The existing Actions pipeline extracts and validates all artwork, backs up changed live art, uploads only changed files and verifies HTTP checksums on OpenTest, Classic and Speed. Check Actions and live commit/version before declaring deployment complete. A connector with no write authorization must still be reconnected; this procedure does not bypass permission checks.

- For a ChatGPT transfer text file, retain the original prepared bytes, manifest and checksums; read the visible file by stable file ID in contiguous bounded line ranges, join only the base64 body, confirm decoded byte length and original Git blob SHA, and submit directly to the connected Git Data API. Do not copy the base64 through conversational output, use image previews, or ask the owner to reattach a file already readable by ID. If the file is unavailable, materialize the original asset and prepare a new transfer artifact. Never claim deployment until the versioned candidate and all live checks pass.
