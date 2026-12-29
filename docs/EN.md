# Codex DualBoot Sync

Continue a Codex conversation across Windows and macOS using a private, encrypted directory. This community plugin includes a CLI, five MCP tools and a Codex skill. It uses only built-in Node.js modules.

## Install the 0.3.0 source preview

This branch includes the sidebar dashboard and portable generated images. The 0.2.0 package predates both changes. Back up both Codex homes before trying a new build. The plugin uses experimental Codex storage formats.

Run these commands on each system with Git, Node.js 22.16 or newer and a recent Codex installation that supports plugins and paginated history.

```sh
git clone --depth 1 --branch mac-20261229-sidebar-images https://github.com/s17765152890-gif/codex-dualboot-sync.git
cd codex-dualboot-sync/plugins/codex-dualboot-sync
node src/cli.mjs --version
node src/cli.mjs install
```

Keep that directory for subsequent commands. Installation preserves pairing and the automatic sync preference. On a paired installation, skip setup. Run `node src/cli.mjs pause` before reopening the app if you want to review changes first.

### Sidebar dashboard

Fully quit and reopen the desktop app, then pin **Codex 双系统会话同步** under More or Customize sidebar if supported by your client. Opening the dashboard reads local status. An online index only confirms that the shared file is visible locally. Preview estimates changes. A confirmed sync rechecks the latest state before writing.

If the sidebar entry is hidden, try `codex://plugins/codex-dualboot-sync@dualboot-tools/app/sync_panel` or run `node src/cli.mjs panel` from the plugin directory. The fallback uses a temporary loopback port and exits after 15 minutes of inactivity. Keep its launch URL private. To roll back, run the install command from a saved version and reopen the app.

### Generated images

For a completed generation with an embedded PNG and an absolute path from the other system, the receiving end saves a local copy under `$CODEX_HOME/dualboot-sync/portable-images/`. Comparisons and outgoing history use the sender's original path to preserve branch identity. The receiver does not open the sender's path. Existing cache entries must match the image bytes. Keep the local PNG cache private. External files without embedded data are outside this feature.

## Pair two installations

For a new pair, open Codex and sign into your intended receiving ChatGPT workspace on each system. Both must have read and write access to the same private shared directory, for example when alternating between operating systems. Keep the vault outside any repository or public cloud folder. Use only one OS at a time.

The default mode requires the same account and workspace on both ends. **For a single person's CC Switch profiles**, add `--unified` to both setup commands. It includes locally readable sessions from other profiles, older sessions, and archives under the same Codex home. Each system receives into the account active at setup. Other profiles can contribute histories to the same vault. Only use this mode if all records and both endpoints belong to you and can be combined.

On the first system select an empty, dedicated directory. These examples use manual mode. Replace the example paths with the same private folder as mounted on each system.

```powershell
node src/cli.mjs setup --manual --no-install --shared 'S:\SyncExample'
node src/cli.mjs pair-code
```

Keep the pairing key private. Store it separately from the shared disk. Never put it in chat or command-line arguments. On the second system select the same directory using its local path.

```bash
node src/cli.mjs setup --manual --no-install --join --shared '/Volumes/Shared/SyncExample'
```

Enter the key at the hidden local prompt. On each system in turn, run `node src/cli.mjs preview --brief`. After reviewing the scope, run `node src/cli.mjs sync --brief` to exchange histories. Use `node src/cli.mjs resume` on each system to opt in to automatic sync. When enabled and loaded in Codex, the server checks on startup and on changes to the session folders and vault index. Closing Codex stops that watcher. Before rebooting, wait for active turns to finish and run `sync` if necessary. A disk that was disconnected may need a manual sync after remounting.

## Manage your library

The plugin provides `sync_panel`, `sync_status`, `sync_preview`, `sync_search` and `sync_now`. In the examples below, substitute `node src/cli.mjs` for `codex-dualboot-sync` when using the source checkout.

```text
codex-dualboot-sync status --brief
codex-dualboot-sync preview
codex-dualboot-sync sync --brief
codex-dualboot-sync library --search demo
codex-dualboot-sync label --id <branch-id> --label "Demo project"
codex-dualboot-sync map --map "D:\Work=/Volumes/Shared/Work"
codex-dualboot-sync audit
codex-dualboot-sync pause
codex-dualboot-sync resume
```

`publish-local` writes only to the paired vault. Imported links use device-local thread IDs. The library keeps stable branch IDs. A linear continuation appends missing turns after local checks. Divergence keeps the local title and creates numbered branches such as `(fork) Demo`, `(fork2) Demo` and `(fork3) Demo`. Namesakes alone do not trigger merges. Title synchronization requires explicit opt-in. No removal instruction propagates to the other OS.

A missing project directory falls back to a private directory. Define path maps before the first import on each system. Mappings affect future imports. Source trees, external files and credentials are outside the transfer. Historical messages and tool output may contain secrets. When you resume and send a message, the receiving provider may receive this context.

## Optional organization and a local browser view

Run `view` to generate the offline, bilingual `$CODEX_HOME/dualboot-sync/library.html`. Open the returned local file to search by folder, title, label or ID and jump to a native thread. The snapshot contains plaintext metadata. Keep it private. It has no transcript bodies, remote scripts or pairing keys. Regenerate it to refresh.

Use `--organize` on both setup commands for title propagation, existing-folder project registration and verified duplicate archiving. Add `--manual` to preview before the first transfer. For upgrades, pause on each device, run `organize-on`, `audit --index`, `preview --brief` and `sync --brief`, then `resume`. The index pass reads the entire vault, updating older encrypted fingerprints after verification. Skip it for a new vault.

Native titles outrank date placeholders and generated names. Initial competing native titles favor macOS. Later observed manual edits take precedence. Existing project assignments and explicit detachments are respected. Dedicated roots beat ambiguous multi-root matches. No missing source directories are created. Some desktop builds maintain a separate sidebar list. Use `view` if native project metadata is present but the sidebar is stale.

A candidate must share verified history and a local folder. Readback checks precede archive. `duplicates` lists local decisions. Use `restore-duplicate --id <copy-thread-id>` to undo a local archive and protect the copy. `organize-off` stops further organization. The library hides verified equivalent histories and keeps the underlying versions available. A matching title alone has no effect.

`/Volumes/DataE` and `/Volumes/E` both resolve to `E:\`. Use `map --fallback "D:\Work=/Volumes/Archive/Work"` on macOS to choose an existing, unique alternative only if the main path is missing. `map --exclude "X:\"` excludes a root from project-path resolution. These rules do not filter the local session catalog.

A `recovery` record represents a worker, a historical file revision or a history that cannot be resumed reliably. Use `extract --id <id> --out <absolute-path>` only if you want a private, unencrypted copy. The command creates a new file, leaving any existing path intact. See the [implementation notes](architecture.md) for checks, limitations, and troubleshooting.

## Uninstall

```sh
codex-dualboot-sync pause
codex plugin remove codex-dualboot-sync@dualboot-tools
codex plugin marketplace remove dualboot-tools
```

Existing chats, the vault and local pairing data under `$CODEX_HOME/dualboot-sync` remain available. A lost pairing key cannot be reconstructed from the vault. This independent community project is distributed under MIT.
