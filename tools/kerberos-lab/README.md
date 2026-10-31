# Kerberos lab

A Kerberos realm and a Kerberos-enabled MongoDB Enterprise server in Docker, for testing
Burrowly's GSSAPI sign-in by hand. CI does not use it: the community server in CI cannot do
Kerberos.

- **Realm:** `BURROWLY.LAB`, with a KDC on `127.0.0.1:18088` (not 88, which macOS may use).
- **User:** `alice@BURROWLY.LAB`, password `alice-lab-password`, with `readWriteAnyDatabase`.
- **Server:** MongoDB Enterprise 8.0 on `localhost:27097`, accepting only Kerberos. Its service
  principal is `mongodb/localhost@BURROWLY.LAB`, so connect to **`localhost`**, not
  `127.0.0.1`.
- **Data:** a `lab.things` collection with two documents.

The passwords are for this lab only. Ports are bound to loopback.

MongoDB Enterprise is MongoDB's software. The image is pulled from Docker Hub when you start
the lab, for development use under MongoDB's terms. Burrowly does not include or redistribute
it.

## Start it

Needs Docker with Compose. From the repository root:

```sh
docker compose -f tools/kerberos-lab/docker-compose.yml up -d --build
```

The first start builds two small images and creates the realm, the server's keytab and the
user. Stop it with `down`; add `-v` to also delete the keytab volume.

## Get a ticket

Point Kerberos at the lab's settings and sign in as alice. Use a separate credentials cache so
your own tickets are not touched:

```sh
export KRB5_CONFIG="$PWD/tools/kerberos-lab/krb5.conf"
export KRB5CCNAME="FILE:/tmp/burrowly-lab-krb5cc"
kinit alice@BURROWLY.LAB        # password: alice-lab-password
klist
```

These variables must also reach Burrowly, so start it from the same terminal:

- **Development:** `pnpm dev`.
- **Packaged app on macOS:** run the binary directly, e.g.
  `apps/desktop/release/mac-arm64/Burrowly.app/Contents/MacOS/Burrowly`. Opening it from
  Finder or with `open` does not pass the variables.
- **Packaged app on Linux:** run `burrowly` from the terminal.

On Windows, Kerberos uses the domain you are signed in to, so this lab does not apply there
without joining a test domain.

## Connect in Burrowly

New connection, then:

- **General:** host `localhost`, port `27097`.
- **Authentication:** method **Kerberos (GSSAPI)**, principal `alice@BURROWLY.LAB`. Leave the
  service name blank (it defaults to `mongodb`).

Or paste:

```
mongodb://alice%40BURROWLY.LAB@localhost:27097/?authMechanism=GSSAPI&directConnection=true
```

**Test connection** should report MongoDB 8.0, and browsing shows the `lab` database.

The integration suite has a test that signs in to the lab. It runs only when asked:

```sh
BURROWLY_KERBEROS_LAB=1 pnpm test:integration
```

## Troubleshooting

- **"Kerberos sign-in failed" with "no credential" or "No Kerberos credentials available".**
  There is no ticket in the cache Burrowly uses. Check `KRB5CCNAME` and run `kinit` again.
- **"Kerberos sign-in failed" mentioning the server or service not found.** You connected to
  `127.0.0.1` or another name. The service principal is for `localhost` only.
- **"Authentication failed" after rebuilding the lab.** The realm was created again with new
  keys, so cached tickets no longer match. Run `kdestroy`, then `kinit`.
- **The server log says "Couldn't find mech GSSAPI".** The mongod image was not rebuilt with
  the Cyrus SASL GSSAPI plugin. Run `up` with `--build`.
- **The server log:** `docker compose -f tools/kerberos-lab/docker-compose.yml logs mongod`.
