# Codex Remote SSH

English | [简体中文](./README.zh-CN.md)

Codex stays on this computer. Windows OpenSSH connects it to a Linux server, where project files, commands and the interactive terminal run. Choose a remote directory in this Codex conversation with the remote_workspace tool. That directory becomes the root for this thread.

The plugin supplies one `remote_workspace` MCP tool for SSH host discovery, remote workspace selection, browsing, editing, text search, shell commands and an SSH terminal. Its compact tool view is an embedded MCP App. After binding a remote workspace, use “打开完整面板与交互终端” to open the larger local browser panel with a remote file tree, editor and terminal. The plugin runs locally and sends remote operations over SSH.

The plugin also advertises the MCP Structured Settings extension in the plugin settings page. Select **Manage SSH connection** to open the full connection manager for adding, editing, testing, saving, importing and removing hosts. Enter passwords in that connection manager, which uses a masked password field.

The Codex plugin package is self-contained and can be installed from this repository or distributed as the `codex-remote-ssh` folder on its own. It includes a marketplace manifest whose source path is the package root.

## Install

### From a GitHub marketplace

With Git, Node.js 20 or newer, npm and Codex CLI installed, run the following commands.

```powershell
codex plugin marketplace add liulixiang12212222/codex-remote-ssh --ref main
codex plugin add codex-remote-ssh@codex-remote-ssh-local
```

Reload Codex after installation. On the first launch, the plugin installs its locked runtime dependencies using npm. Installation progress appears in the MCP server log, and the initial startup allows up to five minutes. Later launches reuse the installed dependencies.

The marketplace name is `codex-remote-ssh-local`, including when the source is GitHub. To refresh the repository snapshot, run the following commands, then reload Codex.

```powershell
codex plugin marketplace upgrade codex-remote-ssh-local
codex plugin add codex-remote-ssh@codex-remote-ssh-local
```

### From a local checkout

From PowerShell in this repository, run `powershell -ExecutionPolicy Bypass -File .\scripts\install.ps1`. The installer uses the repository marketplace manifest, installs plugin dependencies and installs it through the Codex CLI. Reload Codex to load its MCP server and skill. A standalone `codex-remote-ssh` folder installs with the same command from that folder. Its manifest points to itself, so the installer does not need to copy or remove plugin files. When updating, reload Codex after installation so it starts the new plugin version.

### npm and the public plugin directory

The current release is distributed through the GitHub marketplace. An npm package named `codex-remote-ssh` has yet to be published. Codex supports npm packages as marketplace sources. Listing in the public plugin directory requires submission and review. [Plugin packaging and marketplaces](https://developers.openai.com/plugins/build) · [Submission process](https://developers.openai.com/plugins/deploy/submission)

Requirements are Windows OpenSSH Client, Node.js 20 or newer, Codex CLI and Windows PowerShell. The plugin reads `%USERPROFILE%\.ssh\config` and uses OpenSSH host key verification for SSH-config, key and agent connections. You can also add a host in the Codex panel and choose key, SSH agent or password authentication. Password authentication uses `ssh2` and Windows DPAPI with the current Windows account. The saved state contains only a DPAPI-protected password and an SSH host-key fingerprint. Passwords and private key contents are not returned to Codex tools or settings. Password authentication does not currently support `ProxyJump`.

Remote file operations start Python 3 on the server through SSH. Interactive terminals use a remote PTY through Windows OpenSSH for SSH-config, key and agent connections, or through `ssh2` for password connections. OpenSSH terminal dimensions are set at connection time, while password terminals support resizing.

## Use

Open **Settings → Plugins → codex-remote-ssh** and select **Manage SSH connection** to add, edit or import a server. The manager provides the host fields and a masked password field. Select **测试连接** (Test connection), then **保存** (Save) after a successful test. The password is protected with Windows DPAPI before it is written to local state. You can open the remote workspace panel to select a saved host and its project directory.

You can also call `remote_workspace` with operation `host.test` to test the supplied connection fields, `host.add` to test and save a host, or `hosts` to list available servers. Use `directory.browse` to inspect folders, then `workspace.open` to bind a chosen remote root to this Codex conversation. Subsequent file, search, command and terminal operations use that workspace.

File saves compare the SHA-256 from the last read, preserve UTF-8 BOM and newline style, then atomically replace the remote file. External edits trigger a conflict and leave the newer file intact.

## Source

This project references ZhangFengshun's DSH Remote SSH plugin and adapts selected POSIX path, shell quoting, file safety and UTF-8 BOM/newline utilities from version 2.4.57 under MIT. Attribution and license details are included in this repository. [Upstream repository](https://github.com/ZhangFengshun/dsh-remote-ssh) · [Third-party notices](./THIRD_PARTY_NOTICES.md) · [License](./LICENSE)

Codex MCP App rendering requires a current desktop session. The local MCP server and CLI packaging can be checked separately from the in-chat presentation, which requires a Codex reload.
