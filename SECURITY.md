# Security policy

Burrowly handles database credentials and data, so we take security reports seriously.

## Reporting a vulnerability

**Please do not open a public issue for security problems.**

Report vulnerabilities privately through GitHub's
[private vulnerability reporting](https://github.com/prakashselvam/burrowly/security/advisories/new)
("Report a vulnerability" on the repository's **Security** tab).

Please include:

- a description of the issue and its impact,
- steps to reproduce or a proof of concept,
- the Burrowly version and operating system,
- any suggested fix.

We aim to acknowledge reports within **3 working days** and to agree on a fix and disclosure
timeline with you. We are happy to credit reporters in the release notes unless you prefer to
stay anonymous.

## Supported versions

Burrowly is pre-release. Until 1.0, only the latest release (and `main`) receive security
fixes.

## Scope

Examples of issues we especially want to hear about:

- ways for renderer content to reach Node.js, Electron internals or arbitrary IPC channels,
- bypasses of the Content-Security-Policy, navigation or `window.open` restrictions,
- credentials, connection strings or document contents written to logs or disk in plain text,
- remote code execution through crafted documents, imports or plugin manifests.

Vulnerabilities in MongoDB itself, or in third-party dependencies with no Burrowly-specific
impact, should be reported to those projects.

## Our security baseline

- Renderers run with `contextIsolation`, `sandbox` and without `nodeIntegration`.
- A strict Content-Security-Policy forbids remote code and `eval`.
- The preload exposes only named, typed functions; every IPC message is validated with Zod in
  the main process, and the sender is checked.
- Credentials will be stored with Electron `safeStorage` (OS keychain), never in plain text
  (arrives with connection management in Milestone 1).
- Logs are structured and redacted; telemetry and crash reporting are off unless you opt in.
