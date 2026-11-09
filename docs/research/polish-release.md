# Polish and release (Milestone 10): research

Status: **built 2026-11-10** (Milestone 10). Part 1: themes, keyboard, palette, accessibility,
crash list. Part 2: opt-in signed updates and the release workflow. This note records what the plan rested on: what was
measured, what the platforms and tools document, and what each decision costs.

Date: 2026-11-09. Electron 45, electron-builder 26, macOS 26 on Apple silicon for the
measurements.

## How this was checked

- **Contrast** was computed from the values in `packages/ui/src/tokens.css` with the WCAG 2.2
  relative-luminance formula, for every pair the UI draws (section 1.2).
- **The code** was read for every keyboard handler, ARIA role, focus style and animation in
  the renderer and `packages/ui`.
- **Public documentation** for the rest: Electron's
  [`nativeTheme`](https://www.electronjs.org/docs/latest/api/native-theme),
  [`Menu`](https://www.electronjs.org/docs/latest/api/menu) and
  [`crashReporter`](https://www.electronjs.org/docs/latest/api/crash-reporter);
  electron-builder's [auto update](https://www.electron.build/docs/features/auto-update),
  [macOS](https://www.electron.build/docs/mac) and
  [notarization](https://www.electron.build/docs/notarization) pages; Microsoft's
  [Artifact Signing quickstart](https://learn.microsoft.com/azure/artifact-signing/quickstart);
  [SignPath Foundation](https://signpath.org/) and
  [Certum](https://shop.certum.eu/open-source-code-signing-on-simplysign.html); the WAI-ARIA
  Authoring Practices for the combobox, grid and tree patterns. No other product's menus,
  shortcut maps or code were used.

## 1. Themes

### 1.1 One switch for every window

Electron's `nativeTheme.themeSource` (`system`, `light` or `dark`) sets what
`prefers-color-scheme` answers in every renderer. The tokens already follow that media query,
and Monaco's themes already follow `matchMedia`, so setting it in main reaches the main window,
the password prompt and the editors with no message per window. The choice is kept in
`settings.json`, which main reads before the first window opens; each window's
`backgroundColor` is the page's own, so a dark theme does not flash white while loading.

### 1.2 Contrast (WCAG 2.2 AA)

Text needs 4.5:1 and the edges of controls 3:1 (1.4.3 and 1.4.11). Measured before this
milestone, the pairs that failed:

| Theme | Pair                                                   | Ratio       | Change                                   |
| ----- | ------------------------------------------------------ | ----------- | ---------------------------------------- |
| Light | `danger`, `warning`, `success` text on `hover`         | 4.33 – 4.24 | darker: `#b42833`, `#8a5100`, `#1a6c44`  |
| Light | `accent` as text (numbers in documents, a link)        | 2.70 – 3.38 | a `number` token `#b23a26` for text      |
| Both  | `border` around inputs, selects and segmented controls | 1.09 – 1.47 | a `control-border` token of at least 3:1 |

Every other pair passes in both themes. Dividers keep the light `border`: lines that only
separate regions are not controls, so 1.4.11 does not apply to them.

### 1.3 Contrast and motion settings of each system

| System  | Setting                    | What the page sees             | Burrowly                                      |
| ------- | -------------------------- | ------------------------------ | --------------------------------------------- |
| Windows | Contrast themes            | `forced-colors: active`        | system colours; Monaco's high-contrast themes |
| macOS   | Increase contrast          | `prefers-contrast: more`       | stronger borders and muted text               |
| Linux   | GNOME or KDE high contrast | nothing dependable in Chromium | not covered; a manual theme can come later    |
| All     | Reduce motion              | `prefers-reduced-motion`       | no transitions or animations                  |

Focus rings are `outline`s, not shadows, so they stay visible in forced colours.

## 2. Keyboard

- There was no application menu, so Electron's default one shipped, with Reload and the
  developer tools in packaged builds.
- Keys were handled per component: the query and shell editors (Monaco actions), the trees,
  the tab strip, dialogs and the plan graph. Monaco's own keys stay where they are; a single
  registry lists every command for the menu, the command palette and the shortcut sheet.
- Menu items do not register their accelerators (`registerAccelerator: false`): the menu shows
  the key, and the page handles it, so a key Monaco takes in an editor is not stolen by the
  menu. Edit, Window, zoom and full screen use Electron's roles, so copy and paste work in
  every field on macOS.
- Changing shortcuts is left for later; the registry is built so overrides can be layered on.

## 3. Crash reports

Electron's crash reporter writes minidumps: the crashed process's threads, stacks and some
memory regions. Burrowly's memory holds documents, passwords while they are hashed and
connection strings, and no documented way exists to keep those out of a dump, so minidumps are
neither written nor sent. Burrowly keeps a list of crashes on the machine instead (which
process, why it ended, versions), and the user can send an entry themselves.

## 4. Updates and signing

- `electron-updater` reads the release's `latest*.yml` and checks the downloaded file against
  its hash. That proves the file is whole, not who made it, so Burrowly also checks an Ed25519
  signature made in CI over each update, with a public key in the app. Windows checks the
  publisher's signature and macOS the code signature as well.
- deb and rpm installs are not updated by the app: it would need root, and the system's package
  manager owns them. AppImage updates itself.
- Windows signing: Artifact Signing is open to individuals in the United States and Canada only
  (and to organisations with about three years of history); SignPath Foundation signs open
  source for free under its own name; Certum sells a cloud certificate for open source.

## 5. Releases, as built

- **macOS:** one universal app. `kerberos`'s prebuild is itself universal, so both halves hold
  the same file and electron-builder's merge keeps it. The packaged check runs the x64 half
  under Rosetta (`arch -x86_64`), measured on an arm64 Mac: both halves load `kerberos` and run
  the shell. Under the hardened runtime the app needs only `allow-jit`.
- **Windows:** electron-builder refuses a signing hook outside the app's folder, so it lives in
  `apps/desktop/build/sign-windows.mjs` and runs whatever `signtool` command the release
  environment holds, which fits SignPath, Certum or any other service.
- **Linux:** electron-updater replaces only an AppImage (it knows by `APPIMAGE`); for deb and rpm
  it would run the package manager as root, so Burrowly only reports the new version.
- **Workflow:** `workflow_dispatch` works only once the workflow is on the default branch, so
  the first dry run follows the merge.
