# Contributing to Ateam

Ateam connects people and coding agents through group conversations. Before changing how work is represented, decide which record owns the fact you are displaying. A conversation preserves context, an assigned task describes responsibility, a runtime reports activity, and a file event or commit supplies evidence of a change. Each has its own visibility rules.

## Develop locally

Use macOS for the desktop workflow. Install Node.js 22.13+ (22.x), pnpm 10.32.1, the Rust toolchain required by `rust/Cargo.toml`, and Xcode Command Line Tools.

```sh
pnpm install --frozen-lockfile
DONE_DATA_DIR="$PWD/.cache/contributor-profile" pnpm dev
```

A fresh profile has no teammates or project history. Create a project and open its group chat. To run a model, install and authenticate a supported CLI on the computer hosting that agent. The team overview remains usable without provider credentials.

## Verify a change

- Use `pnpm --filter @silverhand/app-ui test` and `pnpm --filter @silverhand/app-ui typecheck` for shared React changes. Follow [Testing](docs/testing.md) for backend and desktop changes.
- Test both language packs. For navigation changes, open a deep link and return to the original conversation. Check keyboard focus, a narrow window and the existing dark theme.
- Use synthetic test projects. Leave personal profiles, captured conversations, tokens, terminal output with secrets and company-specific tools out of a contribution.
- For a change to agent visibility, test a viewer who cannot open the underlying conversation. Preserve that restriction in counts, lists and links.
- Describe the behavior and verification in the pull request. Include before/after screenshots for visible changes, and identify any checks you could not run.

The repository retains the upstream copyright and [Apache-2.0 license](LICENSE). Include the license and attribution for any third-party material you contribute.
