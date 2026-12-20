# Codex DualBoot Sync

A local community plugin for continuing Codex conversations between Windows and macOS. It includes a Node.js CLI, a stdio MCP server and a Codex skill. No cloud storage account or third-party runtime dependencies are required.

**Public beta 0.2.0.** This tool uses experimental Codex storage formats. Back up both Codex homes first. The Windows app-server has been tested with separate local profiles. The macOS path rules have automated coverage. A native macOS run is still needed.

## Pair two installations

Use Node.js 22.16 or newer and a recent Codex installation with plugin and paginated thread support. Open Codex and sign into your intended receiving ChatGPT workspace on each system. Both must have read and write access to the same private shared directory, for example when alternating between operating systems. Keep the vault outside any repository or public cloud folder. Use only one OS at a time.

The default mode requires the same account and workspace on both ends. **For a single person's CC Switch profiles**, add `--unified` to both setup commands. It includes locally readable sessions from other profiles, older sessions, and archives under the same Codex home. Each system receives into the account active at setup. Other profiles can contribute histories to the same vault. Only use this mode if all records and both endpoints belong to you and can be combined.

On the first system select an empty, dedicated directory.

```powershell
npx --yes @baixiangguo/codex-dualboot-sync@0.2.0 setup --shared 'E:\CodexDualBootVault'
npx --yes @baixiangguo/codex-dualboot-sync@0.2.0 pair-code
```

Keep the pairing key private. Store it separately from the shared disk. Never put it in chat or command-line arguments. On the second system select the same directory using its local path.

```bash
npx --yes @baixiangguo/codex-dualboot-sync@0.2.0 setup --join --shared '/Volumes/DataE/CodexDualBootVault'
```

Enter the key at the hidden local prompt. Wait for the initial sync to finish and restart Codex. For manual operation use `--manual` on first setup. When the plugin is loaded in Codex, the server checks on startup and on changes to the session folders and vault index. Closing Codex stops that watcher. Before rebooting, wait for active turns to finish and run `sync` if necessary. A disk that was disconnected may need a manual sync after remounting.

## Manage your library

Use the plugin's `sync_status`, `sync_preview`, `sync_search` and `sync_now` tools. You can also install the CLI with `npm install -g @baixiangguo/codex-dualboot-sync`.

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
