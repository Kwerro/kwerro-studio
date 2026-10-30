# Feature policy

> **Anything a single developer needs day to day is free forever.**

Burrowly is open core. The community edition is licensed under GPL-3.0-or-later and contains
every basic feature without limits: no row caps, no time limits, no nag screens, and no license
key checks that disable functionality.

A future **Pro** edition may add _enhanced_ features. Pro will never take away, cripple or
gate anything listed as free below.

## Always free (community edition)

- **Connections:** URI and form-based setup, TLS/SSL, SSH tunnels, SRV, replica sets,
  authentication mechanisms (SCRAM, X.509, LDAP, Kerberos, AWS IAM where the driver supports
  them), saved connections and folders.
- **Browse:** databases, collections, views, indexes and documents in tree, table and JSON
  views.
- **Query:** filter, projection, sort, skip/limit, JSON and shell editors, query history,
  multiple queries in one editor, each runnable on its own with results in tabs.
- **Sessions:** query windows autosaved to named session files (`Unnamed-1`, `Unnamed-2`, …),
  a session picker on start-up, and automatic reconnection to the connections a session used.
- **Builders:** visual query builder and stage-by-stage aggregation pipeline builder with live
  preview.
- **Shell:** built-in MongoDB shell with mongosh-compatible behavior.
- **CRUD:** insert, edit, clone and delete documents; bulk operations.
- **Data movement:** import/export of JSON, CSV and BSON; collection and database
  dump/restore.
- **Analysis:** index management, visual explain plans, schema analysis.
- **Tools:** basic data compare, GridFS browser, user and role viewer.
- **Workspace:** themes, keyboard shortcuts, tabs and workspaces on a single machine.

## Candidate Pro features (enhanced only)

- Team sync of connections, queries and snippets; shared workspaces
- AI assistant and natural-language-to-query
- Data masking, advanced audit and compliance exports
- SSO and enterprise policy management
- Scheduled and automated tasks, CLI/CI automation
- Advanced data migration and cross-database sync
- Priority support

## How the boundary is enforced

- Pro is a **separate, proprietary package** loaded through the public plugin API
  (`packages/plugin-api`).
- The open-source core **never contains Pro code** and **never checks a license key** to
  disable basic functionality.
- The core app uses the same plugin API where practical, which keeps the boundary honest.

If you believe a feature on the Pro list is something individual developers need every day,
open an issue. This policy can move features to the free list, never the other way.
