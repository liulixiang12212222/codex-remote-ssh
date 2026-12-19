# Codex Remote SSH

Codex stays on this computer. Windows OpenSSH connects it to a Linux server, where project files, commands and the interactive terminal run. Choose a remote directory in this Codex conversation with the remote_workspace tool. That directory becomes the root for this thread.

The plugin supplies one `remote_workspace` MCP tool for SSH host discovery, remote workspace selection, browsing, editing, text search, shell commands and an SSH terminal. Its compact tool view is an embedded MCP App. After binding a remote workspace, use “打开完整面板与交互终端” to open the larger local browser panel with a remote file tree, editor and terminal. Codex runs the model locally and sends remote operations over SSH.

The plugin also advertises the MCP Structured Settings extension in the plugin settings page. It provides editable default connection fields and opens the full connection manager for adding, editing, testing, saving, importing and removing hosts. Enter passwords in that connection manager, which uses a masked password field. Codex's current native Settings schema renders string fields as regular text inputs, so the settings page does not expose a password field.

The Codex plugin package is self-contained and can be installed from this repository or distributed as the `codex-remote-ssh` folder on its own. It includes a marketplace manifest whose source path is the package root.

## Install

From PowerShell in this repository, run `powershell -ExecutionPolicy Bypass -File .\outputs\codex-remote-ssh\scripts\install.ps1`. The installer uses the repository marketplace manifest, installs plugin dependencies and installs it through the Codex CLI. Reload Codex to load its MCP server and skill. A standalone `codex-remote-ssh` folder installs with the same command from that folder. Its manifest points to itself, so the installer does not need to copy or remove plugin files. When updating, reload Codex after installation so it starts the new plugin version.

Requirements are Windows OpenSSH Client, Node.js 20 or newer, Codex CLI and Windows PowerShell. The plugin reads `%USERPROFILE%\.ssh\config` and uses OpenSSH host key verification for SSH-config, key and agent connections. You can also add a host in the Codex panel and choose key, SSH agent or password authentication. Password authentication uses `ssh2` and Windows DPAPI with the current Windows account. The saved state contains only a DPAPI-protected password and an SSH host-key fingerprint. Passwords and private key contents are not returned to Codex tools or settings. Password authentication does not currently support `ProxyJump`.

Remote file operations start Python 3 on the server through SSH. The interactive terminal uses Windows OpenSSH with a PTY. Its remote size is set when the terminal connects. Reconnect it after changing the terminal panel size. The server does not need Codex CLI or Node.js.

## Use

Open **Settings → Plugins → codex-remote-ssh** and select **Open SSH connection manager** to add, edit or import a server. The manager provides the host fields and a masked password field. Select **Test connection**, then save after a successful test. The password is protected with Windows DPAPI before it is written to local state. You can open the remote workspace panel to select a saved host and its project directory.

You can also call `remote_workspace` with operation `host.test` to test the supplied connection fields, `host.add` to test and save a host, or `hosts` to list available servers. Use `directory.browse` to inspect folders, then `workspace.open` to bind a chosen remote root to this Codex conversation. Subsequent file, search, command and terminal operations use that workspace.

File saves compare the SHA-256 from the last read, preserve UTF-8 BOM and newline style, then atomically replace the remote file. External edits trigger a conflict and leave the newer file intact.

## Source

This is a Codex port of ZhangFengshun/dsh-remote-ssh. It adapts selected POSIX path, shell quoting, file safety and UTF-8 BOM/newline handling from the DSH release under MIT. The current port provides one MCP tool and does not port the DSH profile manager, local mirror sync, or remote `@` completion. See THIRD_PARTY_NOTICES.md and LICENSE.

Codex MCP App rendering requires a current desktop session. The local MCP server and CLI packaging can be checked separately from the in-chat presentation, which requires a Codex reload.
