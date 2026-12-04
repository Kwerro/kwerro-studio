# Releasing Kwerro

Releases are built by [.github/workflows/release.yml](../.github/workflows/release.yml) and
drafted on GitHub; a maintainer publishes each draft by hand. Nothing is published
automatically.

> **The icon:** `apps/desktop/build/icon.svg` is the source. After changing it, run
> `node scripts/render-icon.mjs` to remake `icon.png`, which electron-builder turns into every
> platform's icon. Trademark registration (brief §12, decision 2) waits for traction and does
> not block 0.x releases.

## What the maintainer provides

All of these go into the repository's **`release` environment** (Settings > Environments),
with a required reviewer, never into the repository or a workflow file.

| Secret                                                     | What                                                                                                           | Used for                           |
| ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- | ---------------------------------- |
| `MAC_CERTIFICATE_P12`, `MAC_CERTIFICATE_PASSWORD`          | The **Developer ID Application** certificate and its key, exported as `.p12`, base64-encoded, and its password | Signing the macOS app              |
| `APPLE_API_KEY_P8`, `APPLE_API_KEY_ID`, `APPLE_API_ISSUER` | An App Store Connect API key (the `.p8` file's text, its key ID and the issuer ID) with the Developer role     | Notarization                       |
| `WINDOWS_SIGN_COMMAND`                                     | The command that signs one file, with `{file}` where the file goes (see below)                                 | Signing the Windows installers     |
| `UPDATE_SIGNING_KEY`                                       | Kwerro's update key (Ed25519, PEM), made with `node scripts/update-signing.mjs generate <file>`                | Signing the files updates download |
| `GPG_PRIVATE_KEY`, `GPG_PASSPHRASE`                        | An armored GPG key for releases and its passphrase                                                             | Signing `SHA256SUMS`               |

And once:

- **Apple Developer Program** membership (for the certificate and the API key).
- **A Windows signing service.** The plan's choice: ask [SignPath Foundation](https://signpath.org/)
  first (free for open source; the certificate names SignPath Foundation as publisher; check
  that the CLA and the Pro plan fit their terms), otherwise a Certum Open Source cloud
  certificate (your name as publisher; its SimplySign login must be set up on the runner, for
  example with a TOTP seed as a secret). Azure Artifact Signing is open only to individuals in
  the United States and Canada. Then set `win.publisherName` in
  `apps/desktop/electron-builder.yml` to the certificate's name, so updates check it too.
- **The update key's public half** in `apps/desktop/src/main/updates/update-key.ts`
  (`generate` prints it). Without it no build updates itself. Done 2026-12-01.
- **The GPG public key**, published in the repository (`docs/release-key.asc`) and the release
  notes, so people can check `SHA256SUMS.asc`. Done 2026-12-01: "Kwerro Studio Releases",
  Ed25519, fingerprint `116F91338F2ADBDD04BDB22889F3F0FA47AFA80B`, expires 2029-11-30. Extend
  it before then (`gpg --quick-set-expire`) and publish the updated public key.

The private halves of both keys are kept offline by the maintainer, outside the repository.
Losing the update key means every installed build must be reinstalled by hand to get updates.

- **A tap and a bucket** for Homebrew and Scoop (`Kwerro/homebrew-tap`,
  `Kwerro/scoop-bucket`), and a fork of `microsoft/winget-pkgs` for winget pull requests.

## Making a release

1. Update `CHANGELOG.md` (move Unreleased to the version) and run the manual checklists in
   `docs/manual-testing/` that the changes touch.
2. Tag `main` with `vX.Y.Z` and push the tag. The workflow builds every platform, signs,
   checks the packaged app, signs the update files and `SHA256SUMS`, writes the SBOM,
   provenance attestations and package manager manifests, and drafts the release. It fails if
   any secret is missing.
3. Download the draft's files on each platform and run the installer checks of
   [docs/manual-testing/polish-release.md](manual-testing/polish-release.md).
4. Paste the changelog into the draft and publish it. Publishing runs the Website workflow,
   which rebuilds kwerro.com through its Cloudflare deploy hook (the `WEBSITE_DEPLOY_HOOK`
   repository secret), so the site's download links point to the new release.
5. Package managers follow by themselves: the Homebrew tap
   ([Kwerro/homebrew-tap](https://github.com/Kwerro/homebrew-tap)) opens a pull request with the
   new cask within a day (merge it), and the Scoop bucket
   ([Kwerro/scoop-bucket](https://github.com/Kwerro/scoop-bucket)) updates its manifest within
   a few hours. Both read the new version from kwerro.com/download, so they follow the website's
   rebuild. winget waits for signed Windows installers: then submit winget's three files from
   `package-manager-manifests.tar.gz` as a pull request to `microsoft/winget-pkgs`.
6. Update the Microsoft Store by hand ([Kwerro, Store ID 9NL66F8WF7MZ](https://apps.microsoft.com/detail/9NL66F8WF7MZ)):
   in Partner Center, Apps and games > Kwerro > **Update**, which copies the last submission.
   Under Packages, upload the release's `Kwerro-Studio-<version>-win-x64-store.appx` and
   `-win-arm64-store.appx` and remove the previous version's two; under Store listings, put the
   changelog's summary in "What's new in this version"; then **Submit to the Store**.
   Certification of an update usually takes hours, at most three business days. The Store signs
   the packages and updates installed copies itself (Kwerro's own update check is off there).
   The package version is the release's with a fourth `.0`, and must be higher than the last
   one submitted.

### Releasing before the code signing certificates

Until the Apple and Windows certificates are in place, set the repository variable
**`ALLOW_UNSIGNED_RELEASE`** to `true` (Settings > Secrets and variables > Actions > Variables).
A tag then builds macOS and Windows unsigned, with a warning on the run, instead of failing.
`UPDATE_SIGNING_KEY` and the GPG key are still required: they cost nothing. What users see:

- **macOS:** Gatekeeper refuses to open the app. They open it once from System Settings >
  Privacy & Security > Open Anyway. Updates do not install: the macOS updater needs a signed
  app, so they download new versions by hand.
- **Windows:** SmartScreen says "Windows protected your PC"; More info > Run anyway. Updates
  work.
- **Linux:** nothing changes; Linux packages are not code signed.

Remove the variable once both certificates are set up.

To try the workflow without releasing, run it by hand (Actions > Release > Run workflow) on any
branch: everything without a secret builds unsigned, and the files are kept as an artifact.

### Staged rollout and rollback

- **Staged rollout:** the "Share of installs offered the update first" input (0 to 100) sets
  `stagingPercentage` in `latest*.yml`. Raise it later by editing those files in the published
  release.
- **No rollback:** Kwerro never downgrades. To withdraw a bad release, publish a fixed
  higher version. People who need the earlier version reinstall it from its release page.

## What is not reproducible

The installers are built from a frozen lockfile with pinned actions, but they are not
reproducible bit for bit: disk images, installers and archives carry build times. The SBOM and
the provenance attestations say what went in and which workflow run made each file.
