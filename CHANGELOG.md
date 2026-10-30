# Changelog

All notable changes to Burrowly are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses
[Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- **Milestone 1: Connect.**
  - Connection manager: a sidebar of saved connections in nested folders with colors and live
    status; a details view to connect, disconnect, edit, duplicate and delete (with
    confirmation).
  - Connection editor with form mode (general, authentication, TLS, SSH tunnel, advanced URI
    options) and connection-string mode over the same settings, field-level validation and a
    cancellable connection test.
  - Authentication with SCRAM (SHA-1/SHA-256), X.509 and LDAP (PLAIN); TLS with CA and client
    certificate files, certificate key passwords and opt-in insecure modes.
  - SSH tunnels with password, encrypted private key or agent authentication, through a local
    SOCKS5 proxy so replica sets, sharded clusters and `mongodb+srv` work. The host key is pinned
    on first use, and a changed key must be trusted explicitly.
  - Credentials encrypted with Electron `safeStorage`, never in profiles or logs. There is a
    warning on Linux without a keyring, and passwords can be left unsaved and entered when
    connecting.
  - Connection status pushed live to the UI, automatic reconnection, and a clear message and
    suggested fix for each kind of failure (authentication, DNS, refused, timeout, TLS, SSH,
    missing password and others).
  - Integration tests against real `mongod` (`pnpm test:integration`, also in CI) and E2E tests
    for the full connection flow.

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
