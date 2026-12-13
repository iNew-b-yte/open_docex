# open_docex — Execution Plan

| | |
|---|---|
| **Status** | Active. The orchestrator (main agent) owns this file and keeps the Status column current (AGENTS.md §4). |
| **Built from** | `HLD.md`, `LLD.md` (§0 wins over Parts 1–3) and `VERSION_PLAN.md` |
| **Rules** | AGENTS.md. Never start a task whose dependencies aren't `done`. Tasks with the same track and disjoint file scopes may run in parallel. |

**Status values:** `todo`, `in-progress`, `review`, `done`, `blocked (reason)`.

**Columns:**
- **Files:** the only paths the task may create or change. Every task also owns its own tests under the package's `test/` mirror of those paths.
- **LLD:** the sections to implement.
- **Deps:** task IDs that must be `done` first.

**Every task's acceptance** also includes the AGENTS.md §5 definition of done.

---

## V1 — Collaborative text documents

### V1 parallelism map

```
V1-00 ─┬─ V1-01 ─┬─ V1-02 ───────────────┬─ V1-18 ─┐
       │         ├─ V1-03 ─ V1-04 ───────┤          │
       │         ├─ V1-10, V1-11, V1-12, V1-13 ─────┼─ V1-15 ─ V1-16, V1-17 ─ V1-19 ─ V1-20 ─┬─ V1-40 ─ V1-43
       │         └─ V1-30 ─ V1-31 ─ V1-32 ──────────┘                                       │
       ├─ V1-S2 (spike) ─ V1-14a ─ V1-14b ────────────────────────────────────────────────── ┤
       ├─ V1-S3 (spike) ─ V1-33 ─ V1-34 ─ V1-35 ─ V1-36 ────────────────────────────────────┘
       └─ V2-S1 (spike; may run during V1)          V1-41 and V1-42 after V1-20
```

### V1 tasks

| ID | Task | Track | Files | LLD | Deps | Acceptance | Status |
|---|---|---|---|---|---|---|---|
| V1-00 | **Monorepo bootstrap** | tooling | root `package.json`, `package-lock.json`, `tsconfig.base.json`, `tsconfig.json`, `eslint.config.js`, `vitest.config.ts`, `.gitignore`, `.github/workflows/ci.yml` (jobs `static`, `test`, `test-windows` only), `scripts/`, `shared/package.json`, `backend/package.json`, `frontend/package.json`, `shared/src/env.d.ts`, `frontend/vite.config.ts` (minimal lib-mode settings of P1 §1.5 only) and each package's tsconfig, Vitest config and `src/index.ts` stub | P1 §1; §0 L-1 | — | `npm ci`, `build`, `typecheck`, `lint` and `test` pass locally. CI runs on Node 22/24/26 with LibreOffice installed. The licence check passes. The `.gitkeep` files are removed. | done |
| V1-S2 | **Spike S2: LibreOffice ↔ flat ODF round trip**, covering every V1 feature (§8.1, PO-20/21/22/24/25) for .docx and .odt, timings, concurrent profiles on Linux and Windows, and EMF/WMF/TIFF/SVG → PNG | spike | `spikes/S2/**`, `docs/spikes/S2.md`, `backend/test/fixtures/text/**` (corpus) | HLD §20 S2; P2 §14 | V1-00 | A written report gives, per feature, whether it imports, exports and round-trips. The fixture corpus is committed. Any blocker goes to the project owner. | done (Windows measured; the Linux run is covered by the `*.lo.test.ts` suites that CI runs on Ubuntu from V1-14a on, 2026-11-24) |
| V1-S3 | **Spike S3: pagination prototype** in ProseMirror: page frames, whole-block moves, overflow (PO-23), header/footer copies, a 200-page document | spike | `spikes/S3/**`, `docs/spikes/S3.md` | HLD §20 S3; P3 §10–§11 | V1-00 | The report gives measured re-layout times and the chosen approach. | done (outcomes in LLD §0.5) |
| V1-01 | **shared: ids, errors and util,** including the `CLIENT_*` codes and `computeAssetId` | shared | `shared/src/{ids,errors,util}/**` | P1 §3, §4; §0 R-12, L-16 | V1-00 | Every HLD §11.2 code is in `ERROR_CATALOGUE`. `toClientError` strips the cause. Unit tests. | done |
| V1-02 | **shared: protocol.** All messages, validation, encode/decode, binary frames and close codes, plus `WS_SUBPROTOCOL` and `DOC_QUERY_PARAM` | shared | `shared/src/protocol/**`, `shared/fixtures/protocol/**` | P1 §5, §6; §0 R-3, R-4, R-5, R-10, R-12, R-13 | V1-01 | Contract fixtures exist for every message, including V4/V5 shapes. Invalid input is rejected. | done |
| V1-03 | **shared: the `OtType` interface and the text schema.** Includes `textDefaults`, the paragraph and heading attributes, `page_field`, `colwidth`, image size, the href allowlist, and text chunk/assemble. | shared | `shared/src/ot/**`, `shared/src/text/schema*.ts`, `shared/src/text/chunk.ts`, `shared/src/text/{steps,href,page,index}.ts` | P1 §7, §8.1–§8.2; §0 R-14, R-17, L-2 | V1-01 | The schema round-trips JSON. Unsafe hrefs are refused. `chunk` then `assemble` gives an identical document. | done |
| V1-04 | **shared: text OT.** `rebaseSteps`, `rebaseOverMaps`, `rebaseStepsOnDoc`, `applyStepsWithDrop`, `TextOtType` and `textOpsEqual` | shared | `shared/src/text/{rebase,apply,ot,equal}.ts`, `shared/test/ot/laws.ts` | P1 §8.3–§8.6; §0 R-6 | V1-03 | The fixed concurrency scenarios converge, including BRD §3 "cat", overlapping deletes, a split versus typing, and a dropped step with dependents. Prefix consistency holds. Spike S5 is covered. Enforces §0.5 S-20 (page_field only in header/footer) and S-27 (colwidth = colspan, margin fit). | done |
| V1-10 | **server: options, validation, events, logger and error mapping** | server | `backend/src/api/{options,validate-options,events,typed-emitter}.ts`, `backend/src/log/**`, `backend/src/errors/**` | P2 §2–§3, §19; §0 L-7, L-8, L-9, R-20 | V1-01; options/validate/events also V1-02, V1-12, V1-13 (§0.5 S-22) | Invalid config fails with the right `CONFIG_*` code. Defaults match HLD §12. | done |
| V1-11 | **server: persistence.** Layout, atomic files, journal, snapshots, meta (including `auditEmittedRev`), assets and the data-dir lock | server | `backend/src/persistence/**` | P2 §10; §0 R-19 | V1-01 | Journal append and replay; a crash mid-write leaves no corrupt entry; fsync modes; hashed names only. | done |
| V1-12 | **server: storage.** The port, `LocalFsStorage`, the storage router and the conformance kit | server | `backend/src/storage/**`, `backend/test-kit/storage/**` | P2 §11, §21 | V1-01 | `LocalFsStorage` passes the conformance kit. Path traversal is rejected. | done |
| V1-13 | **server: the queue port and `MemoryQueue`** | server | `backend/src/queue/{queue-adapter,memory-queue}.ts` | P2 §9.1–§9.2 | V1-01 | FIFO per document; per-document and global bounds give `QUEUE_FULL`; one consumer per document. | done |
| V1-14a | **server: codec infrastructure.** Pool and thread, LibreOffice locate/runner/profile, zip guard, hardened XML reader, ODF units | server | `backend/src/codec/{codec-service,codec-pool,codec-thread,libreoffice-locate,libreoffice-runner,lo-profile,zip-guard,xml-reader,odf-units}.ts` | P2 §14.1–§14.4 | V1-S2, V1-10 | Concurrency cap, timeout and kill work. A missing LibreOffice gives `CONFIG_LIBREOFFICE_NOT_FOUND`. A zip bomb and XXE fixtures are rejected. | done |
| V1-14b | **server: `FodtMapper` and the unsupported-content detector for text.** Import and export of every V1 feature, page fields, image → PNG conversion notices, and the L-10 rules | server | `backend/src/codec/{fodt-mapper,unsupported-detector}.ts`, `backend/src/codec/codec-thread-entry.ts` (the compiled thread entry calling `startCodecThread(mapper)`; S-43), `backend/test/unit/codec/**`, `backend/test/codec/**` | P2 §14.5–§14.7; §0 PO-20/21/22, L-10, R-15, R-17 | V1-14a, V1-03 | The S2 corpus round-trips for the supported features. Every unsupported fixture produces the right finding. | done |
| V1-15 | **server: Core.** Runtime, registry, factory, kind policy, `DocumentInstance`, dedupe, op history, load streamer and session record | server | `backend/src/core/**` | P2 §7–§8; §0 PO-16, R-1, R-2, R-6, R-8, R-9 | V1-02, V1-04, V1-11, V1-12, V1-13 | With a fake codec: ordering is journal → ack → broadcast → audit; ack with `committed`; dedupe on resend; fault isolation; replay for an old epoch; read-only for unsupported content. | done (core-entry.ts → V1-19, audit boot replay → V1-17, reloadFromStorage → V1-16; S-36) |
| V1-16 | **server: `FlushScheduler` and `RecoveryManager`** | server | `backend/src/flush/**`, `backend/src/recovery/**`, `backend/src/core/document-instance.ts` (`reloadFromStorage()` only; S-36) | P2 §12–§13; §0 L-11 | V1-11, V1-12, V1-15 | The HLD §11.3 machine with a fake clock: retries at 1/5/15 min, PENDING, CONFLICT, and restart persistence. | done |
| V1-17 | **server: `AuditEmitter`,** delivered at least once with `replayed` | server | `backend/src/audit/**` (including the R-19 audit replay at boot; S-36) | P2 §15; §0 PO-17, R-19 | V1-11, V1-15 | Re-emits after a simulated crash with `replayed: true`. | done |
| V1-18 | **server: `EngineChannel` (IPC and in-process) and `Supervisor`** | server | `backend/src/channel/**`, `backend/src/supervisor/**` | P2 §5–§6 | V1-02, V1-10 | Heartbeat timeout, backoff of 1/2/4/8/16 s, FAILED after 5 restarts in 10 min (fake timers). Typed IPC messages. | done |
| V1-19 | **server: Gateway and engine facade.** `createEngine`, `defineWorkerConfig`, upgrade with `authorize`, session table, send queue with slow-consumer close, and the admin APIs | server | `backend/src/gateway/**`, `backend/src/api/{create-engine,engine-facade}.ts`, `backend/src/index.ts`, `backend/src/core/core-entry.ts` (S-36) | P2 §2, §4; §0 L-3 (V1 part: `purpose: 'document'`), L-7 | V1-14b, V1-16, V1-17, V1-18 | Frames are forwarded without parsing. 401/403 handling. Close code 4001 on restart. `canSubmit` works. Calls `RecoveryManager.close()` on shutdown and re-exports the recovery types (S-38). Wires `AuditEmitter` per LLD §0.5 S-40: enable it, `replayAll()` at boot before sessions and instances, `flush()` on shutdown. | done |
| V1-20 | **server: integration suite** in main mode and worker mode, with real LibreOffice: crash and restart, storage failure through recovery, conflict, dedupe after resend, at-least-once audit | server | `backend/test/integration/**` | P2 §21; HLD §17 | V1-19 | All HLD §10 flows pass in both modes. | done (S-48) |
| V1-30 | **client: scaffold.** Options, events, labels, theme, `mount` skeleton, error policy (including L-12), href security | client | `frontend/src/{index,mount,options,events,labels,theme}.ts`, `frontend/src/errors/**`, `frontend/src/security/**`, `frontend/vite.config.ts` (completion of the V1-00 minimal config) | P3 §1–§2, §15–§16; §0 L-12, L-13, L-14, L-16 | V1-02 | `mount` and `destroy` leave no leaks (jsdom). Every error code has a policy. | done |
| V1-31 | **client: `Connection`, backoff, close codes, `ChunkLoader`, `DocumentSession`** | client | `frontend/src/{net,load,session}/**` | P3 §3–§5; §0 R-5, R-8, R-9 | V1-30 | Reconnect with jitter; resume; resync followed by a full load; remotes buffered until `load-done`. | done |
| V1-32 | **client: `TextSyncClient` and `collabSyncPlugin`** | client | `frontend/src/sync/{collabSyncPlugin,TextSyncClient,xform,types}.ts` | P3 §6–§7; §0 PO-16, PO-18, R-6, R-8, L-15 | V1-04, V1-31 | Against a fake server: one batch in flight; `committed` correction; `QUEUE_FULL` retry; the rescue path with its notice; no history (no undo). Implements `SessionSync` from `frontend/src/session/ports.ts` (S-35). | done |
| V1-33 | **client: `TextEditorView`.** Plugins, commands, toolbar commands, images (toolbar, paste, drop, resize), `AssetCache`, table column resize, undo keys disabled | client | `frontend/src/text/{TextEditorView,plugins,commands,imageUpload}.ts`, `frontend/src/text/nodeviews/**`, `frontend/src/assets/**` | P3 §9, §13; §0 PO-18, PO-24, PO-25, R-10 | V1-03, V1-30 | Each V1 feature can be edited. Image types are enforced. Blob URLs are revoked on destroy. | done |
| V1-34 | **client: `PaginationPlugin` and `HeaderFooterRegions`,** with page fields | client | `frontend/src/text/{PaginationPlugin,HeaderFooterRegions,geometry}.ts` | P3 §10–§11; §0 PO-21, PO-23 | V1-33, V1-S3 | Matches the S3 measurements. Tall blocks overflow. Header copies are read-only. | done |
| V1-35 | **client: React shell.** Shell, Toolbar, StatusBar, UnsupportedBanner (findings and conversions), ReadOnlyBadge, ShareButton, ErrorScreen, EditorHost, useSession, dialogs | client | `frontend/src/ui/**` (except UploadButton and AnnotationsPanel), `frontend/src/labels.ts` (new strings only; S-33), `frontend/src/options.ts` (add `'paragraph'` to `TextToolbarItemId` only; S-39) | P3 §14; §0 PO-22, L-12 | V1-30, V1-33 | Component tests (Testing Library). "Edit anyway" calls `onEditAnyway`. The Paragraph dialog edits PO-20 formatting via `formatParagraph` (S-39). | done |
| V1-36 | **client: end-to-end `mount` wiring** of session, editor and shell | client | `frontend/src/mount.ts` (completion), `frontend/src/ui/EditorHost.tsx`, `frontend/src/session/{ports,DocumentSession}.ts` (S-37, S-39, S-41 wiring only), `frontend/src/options.ts` (add `'paragraph'` to `TEXT_TOOLBAR_ITEMS`), `frontend/src/index.ts` (CSS imports), `frontend/src/ui/shell.css`, `frontend/src/text/editor.css` (S-41, S-42: includes the three page-frame rules) | P3 §2–§3 | V1-31, V1-32, V1-34, V1-35 | `mount()` works against a scripted fake server in jsdom and `destroy()` leaks nothing. The check against the real V1-19 server moves to V1-40 (2026-11-24). | done |
| V1-40 | **End-to-end suite (Playwright)** on Chromium, Firefox and WebKit: two users converge, view-only, reconnect, slow consumer, read-only for unsupported content and "edit anyway", paste images, engine restart | e2e | `e2e/**`, `playwright.config.ts`, `.github/workflows/ci.yml` (`e2e` job) | P3 §17; HLD §17; §0 L-6 | V1-20, V1-36 | The editor from `mount()` works against the real V1-19 server (moved from V1-36). Green on all three engines in CI. | done (the CI `e2e` job, which runs Chromium, Firefox and WebKit, passed in runs 45962452641 and 45987896343; row restored 2026-12-08 from commit cf43850, because commit 552754c had replaced it with its status note) |
| V1-41 | **Benchmark (S4)** of connections per Core, op latency p50/p99, IPC fan-out and export time, followed by a **proposal** for new default limits | perf | `bench/**`, `docs/benchmarks/V1.md` | HLD §16; PO-4 | V1-20 | Numbers are reported, including typing work at 300 pages in a real browser against the S-6 budget (p95 ≤ 8 ms; S-42). Any change to the defaults goes to the project owner as an HLD/LLD change. | done (docs/benchmarks/V1.md, re-measured; N3 idle met, active missed) |
| V1-42 | **Adopter documentation:** README per package (install, LibreOffice requirement, configuration, `authorize`, worker config module, security notes, error-code table) | docs | `shared/README.md`, `backend/README.md`, `frontend/README.md` | HLD §12, §14, §18 | V1-20, V1-36 | Each example in the docs runs. | done |
| V1-43 | **V1 release gate.** `ship` skill checklist, CHANGELOG, versions, `npm publish --dry-run`. The real publish happens only on the project owner's go (they own the `@open-docex` npm org). | release | `CHANGELOG.md`, `*/package.json` (version), `.github/workflows/release.yml` | AGENTS.md §5–§6 | V1-40, V1-41, V1-42 | The project owner approves. | done (2026-12-08, project owner. The project owner published 0.1.0 of all three packages on 2026-11-27 at 09:45 UTC and 0.1.1 at 09:56–09:57 UTC, from their own machine; `release.yml` was not used. CI run 45987896343 on 5db576c passed all six jobs.) |

---

## V2 — Collaborative spreadsheets

| ID | Task | Track | Files | LLD | Deps | Acceptance | Status |
|---|---|---|---|---|---|---|---|
| V2-S1 | **Spike S1: Univer** (pinned version). Local vs `fromCollab` mutations, applying remote mutations with the selection kept, display of cached values with formula execution off (PO-19), the mutation list for V2 content, blocking unsupported features (L-17) | spike | `spikes/S1/**`, `docs/spikes/S1.md` | HLD §20 S1; P3 §12 | V1-00 (may run during V1) | The report confirms or corrects every "VERIFY IN SPIKE S1" mark in P3 §12. Any correction is an LLD change. | done (2026-12-09; Univer 1.5.2; report `docs/spikes/S1.md`; corrections C1–C29 applied, LLD §0.5 S-54) |
| V2-01 | **shared: sheet model and OT.** Ops, the transform table, the per-field same-cell rule, formula shifting including sheet rename/remove, unshiftable detection, row chunking | shared | `shared/src/sheet/**`, `shared/package.json` (the `./sheet` export only; §0.5 S-52 says V2-01 adds it back), `shared/src/index.ts` (the sheet re-export only; P1 §2 root export rule) | P1 §9; §0 PO-28, PO-29, L-4, R-18 | V1-04 | The transform table is tested for every op pair. Formula fixtures pass, including `#REF!`. | done (2026-12-08; LLD §0.5 S-53) |
| V2-02 | **server: `FodsMapper` and `odf-formula`** (ODF ↔ A1), with sheet unsupported detection | server | `backend/src/codec/{fods-mapper,odf-formula}.ts`, `backend/src/codec/unsupported-detector.ts` (sheet rules), `backend/test/fixtures/sheet/**`, `backend/src/codec/codec-thread-entry.ts` (install a mapper that picks `FodtMapper` or `FodsMapper` by format; S-55), `backend/src/codec/codec-service.ts` (validate sheet snapshots with `SheetOtType`; S-55) | P2 §14 (V2 parts); §0 PO-28; §0.5 S-55 | V2-01, V1-14b | The .xlsx/.ods corpus round-trips V2 content. Advanced features are flagged. | done (2026-12-12; helper v2-02, diary task T-efd1de, branch `task/V2-02-fods-mapper`; LLD §0.5 S-57) |
| V2-03 | **server: wiring the sheet kind.** Kind policy, factory, and audit `superseded` values | server | `backend/src/core/{kind-policy,instance-factory}.ts`, `backend/src/audit/audit-emitter.ts`, `backend/src/core/core-entry.ts` (`createDocument` for sheets; S-55), `backend/src/flush/storage-io.ts` (`serializeModel` for sheets; S-55), `backend/src/core/document-instance.ts` (superseded values into the audit event; S-55), `backend/src/api/events.ts` (`superseded` and `SupersededCell` only; S-58), `backend/src/index.ts` (the `SupersededCell` type export only; S-58), `backend/src/persistence/journal.ts` (the optional `superseded` field of sheet entries only; S-58), `backend/test/integration/**` (S-58) | P2 §8, §15; §0.5 S-55, S-58 | V2-01, V1-20 | Sheet integration tests run in both modes. | done (2026-12-13; helper v2-03, diary task T-c9e368, branch `task/V2-03-sheet-kind`; LLD §0.5 S-58) |
| V2-04 | **client: `SheetSyncClient`** | client | `frontend/src/sync/SheetSyncClient.ts` | P3 §8; §0 R-7; §0.5 S-55 (shared `xformSheetOps`) | V2-01, V1-31 | Against a fake server: convergence and the same-cell rule. | done (2026-12-12; helper v2-04, diary task T-d6a646, branch `task/V2-04-sheet-sync-client`; LLD §0.5 S-56) |
| V2-05 | **client: `SheetEditorView` and `UniverBridge`.** Setup with formula execution off, mapping, selection mapping, blocked features, formula text display, undo disabled, `sheet.css` | client | `frontend/src/sheet/**`, `scripts/licence-exceptions.json` (the `tslib@2.9.1` 0BSD entry only; §0.5 S-54), `frontend/package.json` (Univer 1.5.2 and `rxjs` dependencies, the `./sheet.css` export; S-59), `package-lock.json` (S-59), `frontend/src/mount.ts` (the sheet binding only; S-59), `frontend/vite.config.ts` (only if emitting `sheet.css` needs it; S-59), `frontend/src/options.ts` and `frontend/src/index.ts` (`toolbar.sheet` and `SheetToolbarItemId`, after the project owner answers the toolbar-id question; S-59) | P3 §1, §2.1, §12; §0 PO-18, PO-19 (revised), PO-30, L-17, L-18; §0.5 S-54, S-59; `docs/spikes/S1.md` and its recorded fixtures in `spikes/S1/results/fixtures/` | V2-S1, V2-04 | Each V2 feature can be edited. Unsupported Univer actions are blocked. | done (2026-12-13; helper v2-05, diary task T-057d4e, branch `task/V2-05-sheet-editor`; LLD §0.5 S-60. UI parts are covered by Playwright in V2-06) |
| V2-07 | **Follow-up to V2-05 (owned by the lead, project owner 2026-12-13):** the licence-exceptions test expects the `tslib` entry; the shell shows no text toolbar for sheets; a sheet chunk that fails to load reaches a terminal error | client/tooling | `scripts/test/check-licenses.test.mjs`, `frontend/src/ui/Shell.tsx`, `frontend/src/session/**`, `frontend/src/mount.ts` (the chunk-failure path only), and their tests | P3 §3, §14, §16; §0.5 S-60 | V2-05 | The root suite passes. A sheet mount shows no text toolbar. A failed sheet chunk shows the error screen. | done (2026-12-13, lead; LLD §0.5 S-61) |
| V2-06 | **End-to-end tests and the V2 release gate** | e2e/release | `e2e/tests/sheet/**` and `e2e/harness/**` (helper v2-06; S-62), `CHANGELOG.md`, versions, `backend/README.md` and `frontend/README.md` (the V2 content only; lead; S-62) | P3 §17; §0.5 S-62 | V2-02, V2-03, V2-05 | The project owner approves the release. | in-progress (2026-12-13; e2e part done and merged, helper v2-06, diary task T-85e845, 72 Playwright tests pass in Chromium and Firefox; release gate: lead, done locally 2026-12-13 with version 0.2.0 and the ship checklist passing; CI run and the project owner's approval pending) |

## V3 — External queues

| ID | Task | Track | Files | LLD | Deps | Acceptance | Status |
|---|---|---|---|---|---|---|---|
| V3-01 | **`RedisStreamsQueue`** (node-redis; tested on Redis and Valkey) | server | `backend/src/queue/redis-streams-queue.ts` | P2 §9.4 | V1-20 | Bounds; FIFO across a restart; redelivery is deduplicated. | todo |
| V3-02 | **`KafkaQueue`** (`@confluentinc/kafka-javascript`), plus the S6 install test | server | `backend/src/queue/kafka-queue.ts`, `.github/workflows/ci.yml` (`queues` job) | P2 §9.5; HLD §20 S6 | V1-20 | Per-document order; commit low-watermark; crash replay. | todo |
| V3-03 | **Epoch lineage acceptance, integration tests and the V3 release gate** | server/release | `backend/src/core/document-instance.ts` (lineage), `backend/test/integration/queues/**` | P2 §8.6 | V3-01, V3-02 | The project owner approves the release. | todo |

## V4 — End-user upload

| ID | Task | Track | Files | LLD | Deps | Acceptance | Status |
|---|---|---|---|---|---|---|---|
| V4-01 | **server: `UploadService`,** `?upload=1` on the Gateway, `AuthorizeContext.purpose`, and the `onUploaded` hook | server | `backend/src/upload/**`, `backend/src/gateway/upgrade.ts` | P2 §16; §0 L-3 | V1-20 | Size and zip validation; the unsupported check; the file is created in storage. | todo |
| V4-02 | **client: `UploadButton` and the upload flow** | client | `frontend/src/ui/UploadButton.tsx`, `frontend/src/net/upload.ts` | P3 §14 | V1-36, V4-01 | Progress display; errors. | todo |
| V4-03 | **End-to-end tests and the V4 release gate** | e2e/release | `e2e/upload/**` | — | V4-02 | The project owner approves the release. | todo |

## V5 — Bookmarks and side notes/reviews (text documents only, PO-27)

| ID | Task | Track | Files | LLD | Deps | Acceptance | Status |
|---|---|---|---|---|---|---|---|
| V5-01 | **shared:** the `bookmark` node, the `annotation` mark and annotation messages | shared | `shared/src/text/annotations.ts`, `shared/src/protocol/annotations.ts` | P1 §5, §8 (V5) | V1-04 | Schema and contract tests. | todo |
| V5-02 | **server:** `AnnotationService` and the `AnnotationStore` port; view-only sessions read only | server | `backend/src/annotation/**` | P2 §17; §0 PO-31 | V5-01, V1-20 | A conformance kit for the store. | todo |
| V5-03 | **client:** `AnnotationsPanel` and the anchor UI | client | `frontend/src/ui/AnnotationsPanel.tsx`, `frontend/src/text/annotations/**` | P3 §14 | V5-01, V1-36 | Component tests. | todo |
| V5-04 | **End-to-end tests and the V5 release gate.** The main (own-OT) BRD scope is complete. | e2e/release | `e2e/annotations/**` | — | V5-02, V5-03 | The project owner approves the release. | todo |

## V6 — Section B features (separate version, on the own-OT engine)

| ID | Task | Deps | Status |
|---|---|---|---|
| V6-00 | **Design update.** HLD/LLD sections for B1–B6 and B8–B10, notably B2 undo with collaboration and B3 formula authority. Needs the project owner's approval. | V5-04 | todo |
| V6-01…V6-n | One task per B item, created by V6-00 | V6-00 | todo |

## V7 — ShareDB-based version (separate version)

| ID | Task | Deps | Status |
|---|---|---|---|
| V7-00 | **Design update.** LLD for the ShareDB core:<br>• the database adapter on Persistence and storage<br>• the queue feeding submit<br>• the pub/sub adapters, including a custom Kafka one<br>• registration of the shared OT types<br>• an own chunked load path (ShareDB 8.0.0 sends the whole snapshot, verified 2026-11-18)<br>Needs the project owner's approval. | V5-04 | todo |
| V7-01…V7-n | Tasks created by V7-00, plus a V1–V5 parity suite | V7-00 | todo |

---

## Resume point (updated 2026-12-09)

**V2 wave 1 is done (2026-12-09):** V2-01 (merge e16c453; full suite 93 files passed, 7 skipped, 2,453 tests passed) and V2-S1 (merge c768cf1). `main` is c768cf1, 13 commits ahead of `origin/main` (5db576c, not pushed). The wave 1 branches `task/V2-01-sheet-ot` and `task/V2-S1-univer-spike` are merged into `main`; they and their worktrees under `.claude/worktrees/` still exist. The V2-S1 worktree has 44 uncommitted changes to `spikes/S1/results/**`.

**V1 is complete (2026-12-08).** Every V1 task is done, including V1-43 (project owner, 2026-12-08). npm has `@open-docex/shared`, `server` and `client` 0.1.0 and 0.1.1, published by the project owner on 2026-11-27. The local package versions are 0.1.1. On 2026-12-08, before V2 started, `main` (5db576c) matched `origin/main`, with no task branches, worktrees or tags. CI run 45987896343 (5db576c) passed all six jobs; the run before it, 45977431369 (59bf463, the 0.1.1 commit), failed `test-windows`. `release.yml` has never run on GitHub.

**Done and merged on `main` (as of 2026-11-25):** every V1 task except the owner's approval in V1-43: V1-00 to V1-04, V1-10 to V1-20, V1-30 to V1-36, V1-40 to V1-42, V1-S2 and V1-S3. On `main` (2026-11-25), build, typecheck, lint, `check:versions`, `check:licenses` and `audit:prod` pass, and the full suite with real LibreOffice shows 91 files, 1,708 tests passed, 3 skipped; E2E passes on Chromium (17) and Firefox (17). Nothing is in progress and no task branches are open.

**CI status (2026-11-25).** Run 45551669411 (the first push of the real-LibreOffice tests) failed on every `test` job. After the S-46/S-47 fixes, run 45606138640 passed `static`, `e2e` (with WebKit) and the three Ubuntu `test` jobs, and failed `test-windows` (two storage-flush timeouts, fixed by S-50 and not yet re-run on CI). Run 45959951252 (after the S-51 install retry): `static`, `e2e` (with WebKit) and all three Ubuntu jobs passed; on `test-windows` LibreOffice installed and every test file passed except one new test of mine (`local-fs-storage.windows.test.ts` compared a path with its 8.3 short form `RUNNER~1` against the real path `runneradmin`; test bug, fixed locally, not yet re-run on CI). Run 45962452641 (commit 4b95f19, 2026-11-27) is FULLY GREEN: `static`, `e2e` (Chromium, Firefox, WebKit), `test` on Node 22, 24 and 26, and `test-windows`. The notes below are the history of run 45551669411:
- **Fixed, Ubuntu:** `libreoffice-draw` and fonts were missing (EMF/WMF/TIFF/SVG → PNG). That caused 3 of the 5 failures per job. `ci.yml` now installs them.
- **Fixed, Windows:** the 2 failures in `document-instance.test.ts` were `vi.waitFor` at its fixed 1 s. All 83 backend `vi.waitFor` calls now use `backend/test/wait-for.ts` (20 s), and the backend project has a 30 s `testTimeout`. The log shows no file-locking error, but the cause is unconfirmed until CI re-runs.
- **Fixed, Node 22 only:** the real-LibreOffice timeout test used 400 ms and a fast runner finished in time. It now uses 1 ms.
- **Fixed, Ubuntu, `.docx` round trip (S-47):** `features.docx` and `features-word.docx` lost the right alignment of "ALIGN-RIGHT paragraph". Cause: LibreOffice 26.2.7.3 gives no `w:jc` to a paragraph the mapper wrote as `fo:text-align="end"`. The mapper now writes `right`. Reproduced and verified locally on a TDF-signed 26.2.7.3 build (all three fixtures round-trip equal on 26.2.7.3 and 26.8.3.1). The Linux CI run is still to be confirmed.

**Next, in order:**
1. **V2, run through the agent-context-skill team lead** (decided 2026-12-08 by the project owner). The project owner starts it with `/agent-context-skill:team-lead <goal>` in a session launched with the plugin (`claude --plugin-dir <global npm root>/agent-context-skill`); the skill is user-invoked only. Wave 1: V2-S1 and V2-01 together (V2-S1 start approved 2026-12-08; done 2026-12-09). Wave 2: V2-02, V2-03 and V2-04 (all need V2-01), at most 2 at once. The first pair is V2-04 and V2-02 (project owner, 2026-12-09). V2-04 and V2-02 are done and merged (2026-12-12). V2-03 is done and merged (2026-12-13), so wave 2 is complete. V2-05 is done and merged (2026-12-13). V2-07 (the lead's follow-up) is done (2026-12-13). V2-06 is in review (2026-12-13): the e2e part is merged, and the release gate is done locally (0.2.0). Waiting for the CI run and the project owner's approval; the real publish is the project owner's. Then V2-05 (needs V2-S1 and V2-04), then V2-06.
2. Known V1 limits, all in `CHANGELOG.md`: no real server `QUEUE_FULL` end-to-end test (S-49); thousands of ACTIVE connections missed (N3); two unexplained multi-minute LibreOffice stalls on the local machine.

**Standing rules:** apply recommendations on project code and record them as LLD §0.5 S-rows; ask before anything outward-facing; no co-author trailers; never push unless asked; workers (team-lead helpers included) on Sonnet, at most 2 at once (confirmed 2026-12-08), short reports.

## Open questions

The orchestrator records questions here and asks the project owner.

**Resolved 2026-12-09 (project owner, V2 wave 2 start):**
1. Wave 2 runs through `/agent-context-skill:team-lead`, started by the project owner. The skill is user-invoked only (`disable-model-invocation: true`).
2. The first pair is V2-04 and V2-02. V2-03 starts when one of them is done.
3. V2-02 and V2-03 file scopes are extended for the V1 code that rejects sheets:
   - V2-02 gains `codec-thread-entry.ts` (only `FodtMapper` is installed today) and `codec-service.ts` (`defaultValidate` rejects every kind but text).
   - V2-03 gains `core-entry.ts` (`createDocument` rejects sheets), `flush/storage-io.ts` (`serializeModel` rejects sheets) and `document-instance.ts` (the audit event has no `superseded`).
4. V2-04 uses shared `xformSheetOps`, and `frontend/src/sync/xform.ts` is not changed. LLD P3 §8 and §19 C-6 are updated.

All four are LLD §0.5 S-55. Diary decision events: 6d45fbf6, cb9f33da, e0ab184a, f3d30225.

**Resolved 2026-12-09 (project owner, V2-04 review):** the SheetSyncClient seams stay as built: `mapSelection` and the starting workbook are injected, and the client locks editing through `SheetBridge.setReadOnly`. `ReloadReason` gains `'sheet-commit-mismatch'`, LLD P3 §8 is reworded for the dropped-ops list and the reload on a dropped remote op, and a remote whose apply drops an op reloads. All in LLD §0.5 S-56. Diary decision events: b6acd178, 6f43ed61, 71199241, b05f863e.

**Resolved 2026-12-12 (project owner):** V2-03 waits until V2-02 is verified and merged, so that its sheet integration tests can use FodsMapper (decision 9653a8aa). V2-04 is merged now, with the S-56 corrections in the merge commit (decision a33dcbd4).

**Resolved 2026-12-12 and 2026-12-13 (project owner, V2-03 review):** a new blank spreadsheet is one sheet named `Sheet1`, 1000 rows by 26 columns (decisions 783a1c26, 5f6732b9). V2-03's two deviations are recorded as built: the superseded loop is in the sheet policy's `rebaseApply`, and the sheet `dropped` count is a lower bound after a rebase (f6c3e2db). The stale LLD lines (§8.3, §8.4, §15, §19.2) are fixed in the merge commit (f98e2d69). All in LLD §0.5 S-58.

**For V2-06 (from V2-03, decision f98e2d69):** `backend/README.md` line 180 (`load.chunk.sheetRows` "Not used in V1"), line 273 (the audit event field list has no `superseded`) and line 370 ("Text documents only") are stale for V2. They are fixed at the V2 release gate, because the README describes the published package and V2-05 is not built yet.

**Resolved 2026-12-12 (project owner, V2-03 start):** V2-03 may also change `backend/src/api/events.ts` and `backend/src/index.ts` (the LLD §15 `superseded` field and `SupersededCell` type), `backend/src/persistence/journal.ts` (sheet journal entries store superseded values, so replayed audit events carry them) and `backend/test/integration/**` (the suite's fake codec, rig and worker-mode Core entry only make text documents). LLD §0.5 S-58. Diary decisions 024aef7d, cf232c2b, 6b24f2f9; split approved 00065654.

**V2-02 interruption (2026-12-09):** the helper `v2-02` stopped on an API rate limit (5-hour limit), with 2 commits on `task/V2-02-fods-mapper` (0ab5414, 8dae027) and uncommitted work in its worktree. It was resumed with its saved context on 2026-12-12 and finished.

**Resolved 2026-12-12 (project owner, V2-02 review):** the 99 measured `COM.MICROSOFT.` names stay; a sheet comment is reported as `comments`; frozen panes and recalculation on export are accepted as documented LibreOffice limits; the detector ids `formula-reference` and `formula-syntax` stay (reported as `other`). All in LLD §0.5 S-57. Diary decision events: 19aa5481, 90978c35, 12329f55, 2d16b435, 28617e59.

**Resolved 2026-12-08 (project owner, V2 wave 1):** the split is approved: helper `v2-s1` owns `spikes/S1/**` and `docs/spikes/S1.md`; helper `v2-01` owns `shared/src/sheet/**`, `shared/test/sheet/**`, the `./sheet` export in `shared/package.json` and the sheet re-export in `shared/src/index.ts`. Spike S1 pins every `@univerjs/*` package at exactly **1.5.2**, the version LLD P3 §0 L9/L10 was verified against (npm's latest stable on 2026-12-08 is 1.6.3). Diary decision events 28f60fdb and 70f6274d.

**Resolved 2026-12-08 (project owner, V2-01 review):** the insert-at-the-edge TP1 divergence of range extents (45 of 8,649 pairs) is accepted and documented as a §9.5 known corner, and the L-4 value-field rule stays as implemented (the later write replaces `v` and `f` together, with explicit clears). Both are LLD §0.5 S-53.

**Resolved 2026-12-09 (project owner, V2-S1 review):** (1) the cell editor: register `sheets-formula` (with `NO_CALCULATION`) and `sheets-formula-ui`, with formula execution still off; PO-19 and HLD CL-16 are revised. (2) `tslib@2.9.1` (0BSD) gets an entry in `scripts/licence-exceptions.json` when V2-05 adds `rxjs`; 0BSD is not added to the allowlist. (3) Sizes stay in pt; the bridge converts at 1 pt = 4/3 px. (4) Corrections C1–C29 from `docs/spikes/S1.md` are applied to LLD P3. (5) A freeze that is not top-left is cancelled. (6) Remote clients refit row heights locally after a remote `setCells`. All in LLD §0.5 S-54.

**Resolved 2026-12-13 (project owner, V2 release gate):** version 0.2.0 for all three packages (daf2b30d); push `main` so CI runs before the approval (bf3bf049); block the sheet tab's Unhide menu item (c19cce75). LLD §0.5 S-63.

**Resolved 2026-12-13 (project owner, V2-06 start):** the sheet e2e specs go in `e2e/tests/sheet/**`, and V2-06 may change `e2e/harness/**` (fe7368fe); the release gate updates `backend/README.md` and `frontend/README.md` (305c1dd7); helper v2-06 writes the e2e part and the lead runs the release gate (272639bc). LLD §0.5 S-62.

**Resolved 2026-12-13 (project owner, V2-05 review):** `toolbar.sheet` takes the 20 measured item ids, all on by default (224e8a7c); shrink-to-fit, text rotation, subscript and superscript are blocked (5de76137); the sheet editor's UI is tested with Playwright in V2-06 (b48a27af); the licence test, the shell toolbar on sheets and the failed-chunk path are a follow-up task owned by the lead, V2-07 (4f367110); V2-05's 11 deviations are recorded as built (6a6e7b36). All in LLD §0.5 S-60.

**For V2-06 (from V2-05):** Playwright specs for the sheet editor's UI (boot, menus, typing, blocked undo, the cell editor), and `frontend/README.md` must tell adopters to import `@open-docex/client/sheet.css` on sheet pages only (Univer's CSS has a global `*` rule).

**Resolved 2026-12-13 (project owner, V2-05 start):** V2-05 may also change `frontend/package.json`, `package-lock.json`, `frontend/src/mount.ts` and `frontend/vite.config.ts` (decision 646ac6d2). For the sheet toolbar option, the helper proposes the `SheetToolbarItemId` list for the project owner to decide, and then adds it to `options.ts` and `index.ts` (009a735e). Split approved 889d27c7. LLD §0.5 S-59.

**Open for V2-05 (orchestrator note, not yet asked):** V2-05 must add the Univer, React-peer and `rxjs` dependencies to `frontend/package.json`, which is not in its Files column today. `frontend/src/mount.ts` builds only `TextEditorView` and `TextSyncClient` (`mount.ts:225`, `:238`), and no V2 task's Files column contains `mount.ts` (checked 2026-12-09). Its C8 wording leaves "read the cells below a decreased row count after apply, or reject the decrease" to be settled with a test.

**Resolved 2026-12-08 (project owner):** V2-S1 starts together with V2-01 in the first team-lead run. V1-43 is done. Workers stay on Sonnet, at most 2 at once, also in `/agent-context-skill:team-lead` runs (the skill itself allows up to 4). The three answers are recorded in the agent-context-skill project diary as decision events b6f072de, 160b21c4 and 2cea9339.

**Resolved 2026-11-25 (project owner chose to diagnose locally):** the `.docx` round-trip difference on LibreOffice 26.2.7.3 was the mapper writing `fo:text-align="end"` (LLD §0.5 S-47). The orchestrator ran the real import and export code against a TDF-signed 26.2.7.3 Windows build extracted into its scratchpad, with the owner's go, and nothing was installed or pushed.

**Resolved 2026-11-22 (project owner):**
- V1-00 scope extended with root `tsconfig.json`, `eslint.config.js`, root `vitest.config.ts`, `package-lock.json` and `shared/src/env.d.ts`, which its acceptance needs (P1 §1.1–§1.4).
- V1-00 creates a minimal `frontend/vite.config.ts` (P1 §1.5 lib mode) so the root `build` works. V1-30 completes it.
- V1-00's `ci.yml` has the `static`, `test` and `test-windows` jobs. V1-40 adds `e2e`, V3-02 adds `queues`, and V1-43 adds `release.yml`.
- After V1-00 is merged, the orchestrator may push `main` to origin once, to verify the CI acceptance.

**Resolved 2026-11-22 after V1-00 (project owner):**
- ESLint type-aware linting uses each package's `tsconfig.test.json`, so test files are linted (LLD P1 §1.6 updated).
- `@types/ws`, `@types/yauzl`, `@types/react` and `@types/react-dom` were added as devDependencies (LLD P1 §1.3 updated).
- LLD P1 §1.7 (`*.lo.test.ts` use `describe.skipIf`) and §1.9 (packages flagged dev, including peers of dev tools, are report-only per L-1) were updated to match the implementation.

**Resolved 2026-11-22 during V1-01 (project owner):**
- Catalogue entries for the three `CLIENT_*` codes and a new `ErrorCategory` value, `'client'` (LLD P1 §4; the catalogue now has 30 codes).
- The five codes marked "never sent" get the client message "The editing service hit a server problem." (LLD P1 §4).
- shared's root index re-exports every public module. The server re-exports `OpenDocexError` from `@open-docex/shared/errors` (LLD P1 §2, P2 §2.1).
- `env.d.ts` also declares `crypto.subtle.digest`. ids depends on errors. P3 §13 AssetCache uses the `CLIENT_*` codes (LLD P1 §1.4, §2; P3 §13).

**Resolved 2026-11-22 at the Wave 2 checkpoint (project owner approved all recommendations):** the S2 and S3 findings and the V1-01 `is()` point are recorded as LLD §0.5 S-1 to S-17. V1-14a, V1-14b, V1-33, V1-34, V1-40 and V1-41 must read §0.5.

**Resolved 2026-11-22 during V1-03 (project owner):** LLD §0.5 S-18 to S-21 (textDefaults, paragraph formatting, page_field, generic chunk type and the V1-03/V1-04 split).

**Resolved 2026-11-22 during V1-10 (project owner):** LLD §0.5 S-22 to S-25. V1-10 is re-sequenced. AuditEvent is in V1-10, toWire in V1-18, and RecoveryResolution/ShareInfo in V1-19. The main-process lint rule allows type-only imports. AuthorizeDenial is added. purpose is 'document' in V1. NODE_ENV test strictness applies to log fields. V1-17's, V1-18's and V1-19's tasks follow S-22.

**Resolved 2026-11-22 (project owner):** V1-02 gap-fills are §0.5 S-26 and V1-03 gap-fills are S-27. V1-04 enforces the cross-attribute rules.

**Resolved 2026-11-22 at the Wave 4 review (project owner):** LLD §0.5 S-28 (storage), S-29 (memory queue) and S-30 (text OT, which also corrects S-27's snapshot error code).

**Resolved 2026-11-22 (project owner):** LLD §0.5 S-31 (server options), S-32 (persistence; WebP removed from P2 §10.5) and S-33 (client scaffold; sideEffects and the innerHTML lint rule applied on main).

**Resolved 2026-11-24 (project owner):** V1-15 gap-fills are LLD §0.5 S-36. `core-entry.ts` → V1-19, audit boot replay → V1-17, `reloadFromStorage()` → V1-16.

**Resolved 2026-11-24 (project owner):** LLD §0.5 S-37 (text sync; caret stays before remote text at the caret), S-38 (flush/recovery), S-39 (text editor; Paragraph dialog for PO-20; pageSettingsFit exported). V1-35, V1-36 and V1-19 scopes updated.

**Notes for later tasks (from the V1-00 review):**
- V1-30: `frontend/package.json` has `"sideEffects": false`. Because `./style.css` is exported, V1-30 must check that bundlers keep the CSS import, and raise it if not.
- V1-43 (from V1-41, diagnosed 2026-11-25): (1) The load failures at scale were a HARNESS limit, not an engine bug (400 simultaneous connects overflowed an accept queue of about 234: `ECONNREFUSED`; the harness now bounds connects in flight to 128). RE-MEASURED 2026-11-25 with the fixed harness (full parameters, both modes, 0 failed to load in every step): idle 250 to 8000 clients all loaded (ramp ended there, ceiling not found, CPU under 3%); typing (1 in 5 clients at 2 ops/s) passes at 1000 clients (p99 75 ms main, 86 ms worker) and fails the 100 ms p99 line at 2000 (153 ms, 159 ms); latency 1000 clients x 500 documents p99 176 ms in both modes (the old 61 and 78 ms were understated). HLD N3 therefore: MET for thousands of idle connections, MISSED for thousands of ACTIVE ones (ceiling between 1000 and 2000). Many small rows show a p99 floor of about 30 to 35 ms that was not investigated. (2) Adopter impact is unconfirmed: a Windows deployment that receives more than about 230 new connections in one burst may see refusals; the listening socket belongs to the adopter's `http.server`. DONE 2026-11-27: a "Capacity" section in `backend/README.md` states the measured idle and active figures and the burst observation (Windows only, cause not established), with every number checked against `bench/results/full`. (3) Two unexplained multi-minute LibreOffice stalls on the local machine (a 553 s worker-suite run, and a 1160 s run of `bench/test/docgen.test.mjs` that passes in 32 s on re-runs): not reproduced, cause unknown (the machine also suspended during two worker runs on 2026-11-25). (4) The proposal (about 500 clients per process in main mode, 1000 in worker mode; new options `limits.maxClientsPerDocument` and `limits.maxConnections`; keep the other defaults) is for the project owner to accept or reject.
- V1-43 (from V1-42): (1) `shared/package.json` exports `./sheet` but `shared/src/sheet` does not exist (V2), so that path cannot resolve in a V1 tarball: remove or defer it. (2) DONE 2026-11-25 with the project owner's go: the `CLIENT_ASSET_TOO_LARGE` remediation said "Raise limits.maxAssetBytes", an option that does not exist (the limit is the fixed `MAX_ASSET_BYTES`, S-48). It is now "Use a smaller image." in `shared/src/errors/catalogue.ts`, LLD P1 §4 and the three READMEs.
- V1-43: `dist/tsconfig.tsbuildinfo` is included in the npm tarballs. Decide whether to exclude it.
- V1-36/V1-40: one full-suite run during V1-35 failed 1 frontend test that wasn't captured; later runs were clean. Watch for a timing-sensitive frontend test.
- V1-20 (S-45): make the Core send `load-start.limits.maxAssetBytes` (its file scope may include `backend/src/core/load-streamer.ts` for this only, with a test), and consider narrowing `ApiArgs`/`ApiResult` in `channel/messages.ts` instead of the facade's local map.
- V1-40: the restore-notice banner stays hidden if the same notice fires again after the user dismissed it, because `ShellSession` has no way to clear the notice. E2E should cover it, and a small fix may follow.
- V1-36 fixed the flaky `asset-cache.test.ts` by mocking `computeAssetId` (the cause was a real `crypto.subtle.digest` finishing on another thread under load).
- V1-20: one run of the core, flush and recovery unit tests failed 18 tests while the machine was busy (twice the normal duration). Later runs passed every time. V1-20 should check these suites for timing sensitivity (real timers or short timeouts) and make them load-tolerant.

## Change log

| Date | Change |
|---|---|
| 2026-11-19 | Plan created from the HLD and LLD. |
| 2026-11-22 | V1-00/V1-30/V1-40/V1-43/V3-02 file scopes adjusted per the resolved questions above. V1-00 started. |
| 2026-11-22 | Wave 2: V1-01 done; V1-S3 done (LLD corrections pending); V1-S2 in review (Linux run owed). |
| 2026-11-22 | Wave 3: V1-02 and V1-03 done (442 tests on main); V1-10 part 1 merged, rest re-sequenced (S-22). |
| 2026-11-22 | Waves 4–5: V1-04, V1-10, V1-11, V1-12, V1-13 and V1-30 done (846 tests on main). |
| 2026-11-22 | V1-00 done (CI run 45012148604 green). Post-review fixes to lint, @types and LLD §1.3/§1.6/§1.7/§1.9 approved and applied. |
| 2026-11-25 | V1-43 gate run locally (S-52): version 0.1.0, CHANGELOG, `release.yml`, tarballs and consumer test checked; not published. Pushed `main` (run 45606138640: Ubuntu, static and e2e green; Windows red, fixed by S-50). V1-40, V1-41 and V1-42 done locally. V1-19 and V1-20 done (1,701 tests with real LibreOffice, S-48). First CI run of the real-LibreOffice tests failed; fixes for Ubuntu packages, Windows timing and the timeout test merged (S-46). The 26.2 `.docx` round-trip difference was the mapper writing `end` for right alignment; fixed (S-47). V1-20 started. |
| 2026-12-08 | V1-43 done (project owner); V1 complete. V1-40 row restored from cf43850 (552754c had replaced it with its status note). V2-01 file scope gains the `./sheet` export in `shared/package.json` (S-52) and the sheet re-export in `shared/src/index.ts` (P1 §2). V2 starts with V2-S1 and V2-01 through the agent-context-skill team lead; workers on Sonnet, at most 2 at once. |
| 2026-12-08 | V2-01 done (helper v2-01, branch `task/V2-01-sheet-ot`): `shared/src/sheet`, the `./sheet` export and the root re-export; 774 sheet tests, shared suite 1,209 passed. LLD §0.5 S-53 and the §9.5 corner added; `shared/README.md` lists `/sheet`. V2-S1 in progress. |
| 2026-12-09 | V2-S1 done (helper v2-s1, branch `task/V2-S1-univer-spike`): `spikes/S1` prototype on Univer 1.5.2, 134 Playwright probes pass on Chromium, recorded fixtures, report `docs/spikes/S1.md`. LLD P3 §0 L6, §1, §12, §15, P1 §9.1, §0.1 PO-19 and HLD CL-16 updated (C1–C29, §0.5 S-54). V2-05 scope gains the tslib licence exception. Wave 2 (V2-02, V2-03, V2-04) is next. |
| 2026-12-09 | V2 wave 2 decisions (project owner): the first pair is V2-04 and V2-02, and V2-03 follows. The V2-02 and V2-03 file scopes are extended for the V1 code that rejects sheets, and V2-04 uses shared `xformSheetOps`. LLD P3 §8, §19 C-6 and §0.5 S-55 updated. Wave 2 is started by the project owner with `/agent-context-skill:team-lead`. |
| 2026-12-09 | Wave 2 started through `/agent-context-skill:team-lead` (split approved, diary decision 2977771d). V2-04 (helper v2-04, task T-d6a646) and V2-02 (helper v2-02, task T-efd1de) are in progress, on Sonnet, one worktree each. |
| 2026-12-12 | V2-04 done and merged: `frontend/src/sync/SheetSyncClient.ts` and three test files under `frontend/test/unit/sync/sheet-*`. `ReloadReason` gains `'sheet-commit-mismatch'`; LLD P3 §8 and §0.5 S-56 updated. V2-02 was resumed after a rate-limit stop. V2-03 waits for V2-02 (project owner). |
| 2026-12-12 | V2-02 done and merged: `fods-mapper.ts`, `odf-formula.ts`, the sheet mode of the detector, the format-picking thread entry and sheet snapshot validation, a sheet fixture corpus with its build script, and unit and real-LibreOffice tests. LLD §14.6 and §0.5 S-57 updated (frozen panes and export recalculation are documented LibreOffice limits). V2-03 is next. |
| 2026-12-12 | V2-03 file scope extended (LLD §0.5 S-58) and V2-03 started through the team lead (helper v2-03, split approved 00065654). |
| 2026-12-13 | V2-03 done and merged: the sheet kind policy and factory, superseded values in the journal and the audit event (live and replayed), `createDocument` and `serializeModel` for sheets, the blank workbook (Sheet1, 1000 × 26), and sheet integration scenarios in both modes with the fake codec and real LibreOffice. LLD §8.3, §8.4, §15, §19.2 and §0.5 S-58 updated. Wave 2 is complete; V2-05 is next. |
| 2026-12-13 | V2-05 file scope extended (LLD §0.5 S-59) and V2-05 started through the team lead (helper v2-05, split approved 889d27c7). |
| 2026-12-13 | V2-05 done and merged: `frontend/src/sheet/**` (Univer 1.5.2 setup, mapping, capture, remote apply, reconcile, selection mapping, blocking, the bridge, the editor view and the lazily loaded sheet binding), `toolbar.sheet` with 20 ids, `sheet.css`, and the Univer and `rxjs` dependencies with the `tslib` exception. LLD §0.5 S-60, L-17, §2.1 and §12.6 updated. V2-07 added for the follow-up. |
| 2026-12-13 | V2-07 done (lead): the licence test expects the `tslib` entry, the shell shows only shell items on sheets, and a failed sheet chunk shows the error screen with `CLIENT_CONNECT_FAILED`, whose Retry loads the chunk again (decision 0f2433fc). LLD §0.5 S-61. Root suite green again. V2-06 is next. |
| 2026-12-13 | V2-06 started: file scope set by LLD §0.5 S-62; helper v2-06 writes the sheet e2e specs, and the lead runs the release gate afterwards. |
| 2026-12-13 | V2-06 e2e part merged: `e2e/harness/**` serves sheet documents in main and worker mode, and `e2e/tests/sheet/**` covers the §12.6 Playwright list, the sheet editor UI (S-60), a sheet reconnect and a worker-mode restart. Full Playwright suite: 72 passed (36 Chromium, 36 Firefox). The release gate is next. |
| 2026-12-13 | V2 release gate (lead), local part: Unhide menu item blocked (56d5c25), version 0.2.0, CHANGELOG [0.2.0] and the corrected [0.1.1] date, both READMEs updated for V2. Ship checklist: build, Vitest 3,337 passed, real LibreOffice 214 passed, Playwright 72 passed (Chromium, Firefox), typecheck, lint, versions, licences, audit and the three publish dry runs all pass. LLD §0.5 S-63. Next: push for CI, then the project owner's approval. |
