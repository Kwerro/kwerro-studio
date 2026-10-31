# Manual tests: AWS IAM and Kerberos

CI runs against a community `mongod`, which supports neither AWS IAM nor Kerberos. CI proves
everything up to the server's answer: settings reach the driver, credentials are looked up,
failures get the right message, and no secret reaches a log. Signing in for real needs the
checks below. Run them before a release that changes connection or authentication code, and
record the result (date, platform, build) in the release notes.

Use a packaged build (`pnpm package:dir`) where possible, since that is what users run.

## Kerberos, with the lab (macOS and Linux)

Set up [tools/kerberos-lab](../../tools/kerberos-lab/README.md), get a ticket with `kinit`, and
start Burrowly from the same terminal.

| #   | Step                                                                                  | Expected                                                                   |
| --- | ------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| K1  | New connection: `localhost:27097`, Kerberos (GSSAPI), principal `alice@BURROWLY.LAB`. | No Password choice (macOS and Linux). Test connection reports MongoDB 8.0. |
| K2  | Save, connect and expand the connection in the sidebar.                               | The `lab` database and `things` collection are listed and open.            |
| K3  | Run `kdestroy`, disconnect and connect again.                                         | "Kerberos sign-in failed", with a hint to run `kinit`.                     |
| K4  | `kinit` again, then change the host to `127.0.0.1` and test.                          | "Kerberos sign-in failed"; details say the server is not found.            |
| K5  | Change the service name to `other` with host `localhost`, and test.                   | "Kerberos sign-in failed".                                                 |
| K6  | Switch to Connection string mode and back.                                            | Principal and service settings unchanged.                                  |
| K7  | Read the log in the terminal Burrowly was started from (it logs to stderr).           | No ticket data or passwords; only error codes.                             |

## Kerberos, other platforms

| #   | Platform and step                                                                               | Expected                                                                                  |
| --- | ----------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| K8  | Windows x64, signed in to a domain with a Kerberos-enabled MongoDB Enterprise: Existing ticket. | Signs in as the domain user.                                                              |
| K9  | Same, with Password and another principal's password.                                           | Signs in as that principal. The password is asked for when connecting if not saved.       |
| K10 | Windows on Arm build (if it shipped without Kerberos): choose Kerberos.                         | A notice in the editor; connecting gives "Kerberos is not available" with the x64 advice. |
| K11 | Linux without `libgssapi-krb5-2` (e.g. a minimal container with the AppImage): choose Kerberos. | The app starts; Kerberos shows the install command. Other connections work.               |

## AWS IAM

Needs an Atlas cluster with a database user of type AWS IAM, mapped to an IAM user or role
you can get credentials for.

| #   | Step                                                                                        | Expected                                                           |
| --- | ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| A1  | Access keys: key ID and secret key of the IAM user, no session token.                       | Connects.                                                          |
| A2  | Access keys with temporary credentials (`aws sts get-session-token`) including the token.   | Connects. Without the token: "Authentication failed".              |
| A3  | Named profile with keys in `~/.aws/credentials`.                                            | Connects.                                                          |
| A4  | Named SSO profile after `aws sso login`; then `aws sso logout` and connect again.           | Connects; then "AWS sign-in needed" with the `aws sso login` hint. |
| A5  | Named profile that assumes the mapped role (`role_arn` + `source_profile`).                 | Connects.                                                          |
| A6  | Default chain, app started from the Dock or Start menu with only `~/.aws/credentials`.      | Connects using the `default` profile.                              |
| A7  | Default chain on an EC2 instance or ECS task with the mapped role and no other credentials. | Connects using the instance or task role.                          |
| A8  | A profile name that does not exist.                                                         | "No AWS credentials found", without contacting the server.         |
| A9  | Leave the secret key unsaved and connect.                                                   | A prompt for the "AWS secret access key"; connects after it.       |
| A10 | Start Burrowly from a terminal and read its log (stderr) after A1 to A9.                    | No access key IDs, secret keys or session tokens.                  |

## Packaging

| #   | Step                                                                                 | Expected                                |
| --- | ------------------------------------------------------------------------------------ | --------------------------------------- |
| P1  | `node scripts/check-packaged-native.mjs` after `pnpm package:dir`, on each platform. | `kerberos` loads in every packaged app. |
| P2  | Universal macOS build: run K1 natively and under Rosetta (`arch -x86_64`).           | Both sign in.                           |
| P3  | `.deb`: `dpkg -I` the package.                                                       | `Recommends: libgssapi-krb5-2`.         |
