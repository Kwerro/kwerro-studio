# Privacy policy

Burrowly is a desktop app. Your connections, queries, documents and files stay on your
computer and on the servers you connect to.

## What Burrowly sends

**Nothing about you or your data.** Burrowly has no telemetry, no analytics and no usage
statistics, and none will be added without a new decision that asks you first.

The only connections Burrowly makes are the ones you ask for:

- to the MongoDB servers, SSH bastions and identity services (Kerberos, AWS) of your
  connections;
- to GitHub, to check for a new version, **only if you turn on updates** in Settings. GitHub then
  sees your IP address and the version of Burrowly you run, as it does for any download. Nothing
  else is sent. Updates are off until you turn them on.

## Crashes

- When part of Burrowly stops unexpectedly, Burrowly can keep a note of it **on your computer**:
  which part stopped, why (Electron's reason, such as `crashed` or `oom`), the time, and the
  versions of Burrowly, Electron and your operating system. For an error in the app itself it also
  keeps the error's name and where in Burrowly's code it happened, without its message or any file
  path.
- It never keeps documents, queries, connection strings, passwords, messages from servers or the
  contents of memory. Burrowly does not write crash dumps ("minidumps"): they copy part of a
  program's memory, which can hold any of those.
- The list is never sent by Burrowly. In Settings → Crashes you can read each entry, delete it,
  delete them all, or stop keeping them. "Report on GitHub" opens a new issue in your browser,
  filled in with that entry, for you to read, change and send yourself, or not.

## What Burrowly keeps on your computer

In Burrowly's user data folder, readable by your account only:

| File                                                   | What                                                                                                       |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------- |
| `connections.json`                                     | Your connections, without passwords                                                                        |
| `secrets.json`                                         | Passwords and keys, encrypted by your operating system's keychain                                          |
| `queries.json`, `pipelines.json`, `shell-history.json` | Query, pipeline and shell history and what you saved, unless history is off for a connection               |
| `sessions/<id>.json`                                   | Each named session: its open tabs and what you typed in them, query text included, unless sessions are off |
| `settings.json`                                        | Your settings                                                                                              |
| `crashes.json`                                         | The crashes described above, if you keep them                                                              |

A session never holds results, documents, connection strings or passwords: it names each
connection by an id only. Turning sessions off (Settings → Sessions) stops writing them and offers
to delete those kept; deleting a connection removes its tabs from every session.

A session's duplicated tab keeps its name (e.g. "orders (duplicate)") in the session file.

Exporting connections writes a file you choose, readable by your account only. It holds your
connections' names, folders, addresses and options; passwords only when you tick "Include
passwords", and then in plain text. Copying a value puts it on your system clipboard, where other
apps can read it.

A data compare keeps nothing on disk. An export of its differences is a file you choose, holding
the documents that differ, readable by your account only.

Logs hold operation names, error codes and counts only: never documents, queries, names of
databases or collections, file paths, server messages or credentials.

## Questions

Open an issue on GitHub, or for anything sensitive use the private reporting described in
[SECURITY.md](SECURITY.md).
