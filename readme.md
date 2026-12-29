# Ateam

[简体中文](readme.zh-CN.md) · [Website](https://lruler.github.io/ateam/) · [macOS releases](https://github.com/Lruler/ateam/releases)

Ateam brings coding agents and people into one desktop workspace. Ask a one-off question in **New task**, or start from a project message and assign the work to agents on connected computers. Track dependencies, read tool results and review a specific diff before accepting a delivery.

[Ateam 1.0.1](docs/releases/1.0.1.md) · [Watch the product tour](https://lruler.github.io/ateam/#tour) · [Illustrated guide in Chinese](https://lruler.github.io/ateam/guide.html)

Try a group with Claude Code, Codex CLI and TRAE CLI. Choose a Lead for one message or send work to an executor and a reviewer. Check the reports, Git history and file diffs before accepting delivery. The built-in browser lets you take over a shared page and return it to an agent.

## New in 1.0.1

- **Temporary sessions.** Pick a local agent, attach files and invite teammates for one question. The lead can use selected skills and MCP tools with your approval. This mode uses a locally configured Claude-compatible endpoint. Ending the session clears its local conversation, but cannot undo tool actions.
- **Handoffs and automations.** Define which step waits for a report. Run a project workflow on a schedule or when a teammate submits work for review.
- **Review in context.** Find submissions on the task board. Inspect message sources, referenced links, recorded tool outcomes and reported token use. A link alone does not prove it was opened.
- **Feishu.** Restore existing connections on demand and opt into automatic connection per binding on this Mac.

## Install on macOS

On macOS 13 or later, download the Apple Silicon `.dmg` and its `.sha256` file from the corresponding [GitHub release](https://github.com/Lruler/ateam/releases). Verify the checksum before opening the disk image. In the mount window, drag Ateam to Applications. Read the release notes for signing and notarization status. Use the checksum filename from your download in the command below.

```sh
cd ~/Downloads
shasum -a 256 -c Ateam-1.0.1-arm64.dmg.sha256
```

The community installer is ad-hoc signed and has no Apple notarization. If macOS blocks the first launch, check that the DMG came from the release above and that its SHA-256 matches. Then follow Apple's instructions to use **System Settings → Privacy & Security → Open Anyway** for Ateam. [Apple installation guidance](https://support.apple.com/en-us/102445)

Register a local account the first time you open Ateam. For model-backed work, install and authenticate a supported agent CLI separately on the computer that will run it.

New agents can use Claude Code, Codex CLI, Qoder, OpenCode, Pi, Grok Build, TRAE CLI, or Antigravity CLI. The portrait catalog also recognizes Cursor, which has a runtime driver, and Gemini, which appears in historical records and the catalog.

The desktop avatar catalog includes 39 illustrated characters. They contain 34 Model Muses redraws and five original Ateam characters for coding CLIs. Ateam selects a matching portrait when available, and you can choose other characters in the avatar picker. [Artwork credits and license terms](COMMUNITY.md)

## Run from source

This edition includes the Electron desktop app, React UI, CLI, host daemon, Rust server and optional Feishu integration. Install Node.js 22.13 or later in the 22.x series, pnpm 10.32.1, Rust 1.99.0, and Xcode Command Line Tools.

```sh
pnpm install --frozen-lockfile
ATEAM_DATA_DIR="$HOME/.ateam-community-dev" pnpm dev
```

Ateam opens with its local server. Register a local account, add an agent on a connected computer, and invite it to a group conversation. In a project group conversation, select a source message, choose participating agents and confirm their assignments together. Confirmation creates one task per selected agent. Enable Lead in the composer to delegate a single message. The Lead breaks down a clear request and dispatches the tasks, or asks for clarification in the original thread. Open the Lead graph for task progress and reports, then follow a task back to its discussion. Task links stay with the source message. Open Tasks to see the full list or select a project to narrow it down. Delivery records show completed work and file changes. Run history shows Agent activity and assignments. Select a file in a member’s row to open its recorded diff beside the change list. Open the source to return to its original message or conversation. Switch to Local Git workspace on desktop to inspect the current branch, staging area and working tree of an authorized local repository. The first launch includes a Rust build and may take several minutes.

## Build a local package

```sh
pnpm --filter ateam-daemon pack:community
pnpm package:dir
# Or build disk image and ZIP artifacts
pnpm package
```

Community builds bundle three local role skills without a private npm registry or external MCP requirement. The default macOS package uses ad hoc signing. No notarized installer or public update feed is implied by a local build.

See the [testing guide](docs/testing.md), [contributing guide](CONTRIBUTING.md) and [release process](docs/community-release.md).

## Design inspiration

Ateam's group conversations and task workflow draw on the [public source of Raft Community Edition (formerly Slock)](https://github.com/botiverse/raft-source/tree/v1.45.0-source.1). People and agents share a channel, turn a message into tasks, and follow each task back to the original discussion and decisions.

## License

Ateam is released under the [Apache-2.0 license](LICENSE). Artwork and trademarks keep their respective rights. [Community scope and artwork record](COMMUNITY.md)
