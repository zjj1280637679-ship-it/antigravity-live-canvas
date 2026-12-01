# Changelog

All notable changes to **Antigravity Live Canvas** are documented in this file.

## [1.0.0] - 2026-12-01

### Added
- **Zero-Dependency Native Antigravity Sidecar Plugin**: Full-bleed upward reverse-waterfall attention sliding window with two-stage character-by-character playback, high-resolution Unicode Braille standby Star-Cat art, and automatic dark/light theme sync.
- **Full Tool-Action Lifecycle Capture (`hooks/capture.mjs`)**: Captures `PreInvocation`, `PostToolUse(*)`, `PostInvocation`, and `Stop` events across file edits, reads/inspections, searches, terminal commands, web lookups, and subagent delegations with cross-process directory locks and `O_APPEND` writes.
- **Patience Diff Stage Director (`server/stage-director.mjs`)**: $O(N \log N)$ diffing and bounded theatrical slice generation with lockfile/binary filtering.
- **Zero-Coupling Extension Host (`window.LiveCanvasHost`)**: Dynamic discovery via `/api/extensions` (supporting bundled `extensions/`, `~/.gemini/config/live-canvas-extensions/`, and `LIVE_CANVAS_EXTENSIONS_DIR`) and path-sandboxed `/api/ext-asset` serving.
- **Bundled Showcase Extension (`extensions/pet-stage-fx`)**: 7 procedural Canvas 2D avatars (`gemini`, `whale`, `spider`, `angel`, `cat`, `skeleton`, `odm`) with live event choreography and an in-canvas switcher popover.
- **Automated Test Suite & CI**: Zero-dependency Node.js smoke tests (`tests/smoke.test.mjs`) guarding JS syntax, manifest compliance, zero parent-to-extension coupling, privacy hygiene, Patience diff slicing, and 6-way parallel hook concurrency on Ubuntu and Windows.
