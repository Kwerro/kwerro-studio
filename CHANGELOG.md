# Changelog

All notable changes to Burrowly are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses
[Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- **Milestone 0: Foundation.**
  - pnpm monorepo (`apps/desktop`, `packages/{shared,core,plugin-api,ui}`) with TypeScript
    strict mode, ESLint (type-aware), Prettier and Vitest.
  - Electron app (electron-vite, React) with a hardened setup: context isolation, sandboxed
    renderer, no Node integration, strict Content-Security-Policy, blocked navigation, new
    windows, webviews and permission requests, external links limited to `https:`/`mailto:`,
    single-instance lock.
  - Typed IPC contract with Zod validation of requests and responses, sender checks and a
    result envelope, with `app:get-info` and `system:ping` as the example round trip.
  - Structured main-process logger that redacts credentials and connection strings.
  - First draft of the plugin manifest schema and plugin interfaces.
  - Playwright E2E tests for boot, the IPC round trip, renderer isolation and CSP.
  - GitHub Actions CI on macOS, Windows and Linux; CLA Assistant workflow; Dependabot.
  - License policy check and generated `THIRD_PARTY_NOTICES.md`; SPDX header check.
  - Project documents: LICENSE (GPL-3.0), README, CONTRIBUTING, FEATURE_POLICY, SECURITY,
    CODE_OF_CONDUCT, CLA (draft), TRADEMARK, Makefile.
