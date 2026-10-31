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
- Credentials are encrypted with Electron `safeStorage` (OS keychain) and kept apart from
  connection profiles; the renderer never receives them. On Linux without a keyring the UI warns
  that protection is weak, and passwords can always be left unsaved.
- SSH tunnels pin the server's host key on first use and refuse a changed key until the user
  trusts it. The local SOCKS5 proxy behind each tunnel listens on loopback only, with random
  credentials.
- Connection errors shown to users and written to logs are redacted and never include
  connection strings, AWS access key IDs or session tokens.
- AWS credentials never go into connection strings. Saved AWS secret keys and Kerberos
  passwords are stored like any other password. Burrowly reads AWS profiles and Kerberos
  tickets from the system where they already are; it never copies or stores them.
- The native `kerberos` module is downloaded at build time from its GitHub release, checked
  against pinned SHA-256 sums, and loaded only when a Kerberos connection needs it.
- Database reads run only in the main process. Their errors are reported by code: server
  messages, which can quote document values, are never shown or logged, and document contents
  are never written to logs.
- Queries are parsed by Burrowly's own parser; nothing typed is ever evaluated as JavaScript,
  in the renderer or in main. The renderer sends query text, and main parses it again. Queries
  and exports only read.
- The one exception to never showing server messages: when the server refuses a query
  (unknown operator, invalid regex), its message is shown to the user, shortened. It is never
  logged.
- Query text, document values and export paths are never logged; only error codes and
  counts. Query history and saved queries are kept in `queries.json`, readable by the user
  only, and history can be turned off per connection.
- Exports are written only to a file the user picks in a dialog shown by main; the renderer
  never names a path. Exported files are readable by the user only, and a cancelled or failed
  export leaves no file behind.
- Logs are structured and redacted; telemetry and crash reporting are off unless you opt in.
