# Codex Remote SSH

English | [简体中文](./README.zh-CN.md)

Codex Remote SSH connects Codex on Windows to a Linux server over SSH. Browse and edit remote files, search project text, run shell commands, and use an interactive terminal. Each Codex conversation can bind its own remote project directory.

The plugin includes an SSH connection manager, a compact MCP App for choosing a remote workspace, and a full local browser panel with a file tree, editor, and terminal. The plugin runs on the Windows computer, while project operations run on the selected remote server.

## Features

| Feature | Description |
| --- | --- |
| SSH connections | Add, edit, test, save, remove, and import SSH hosts |
| Authentication | Use an SSH key, SSH agent, or password |
| Remote workspaces | Bind a remote directory to the current Codex conversation |
| File operations | Browse, read, edit, save, and search remote files |
| Remote commands | Run shell commands in the selected workspace |
| Interactive terminal | Use an SSH PTY in the remote workspace; password connections support resizing |
| Browser panel | Manage connections and use the file tree, editor, and terminal |

## Requirements

| Location | Requirements |
| --- | --- |
| Windows computer | Windows PowerShell, Windows OpenSSH Client, Node.js 20 or newer, npm, and Codex CLI |
| Codex desktop app | A current version with plugin settings and MCP App support |
| Remote server | Linux or a POSIX shell compatible system, an SSH server, Python 3, and Bash for the interactive terminal |

## Installation

### Install from the GitHub marketplace

With Git, Node.js 20 or newer, npm, and Codex CLI installed, run these commands in PowerShell.

```powershell
codex plugin marketplace add liulixiang12212222/codex-remote-ssh --ref main
codex plugin add codex-remote-ssh@codex-remote-ssh
```

Reload Codex after installation. On first launch, the plugin installs its locked runtime dependencies with npm. Installation progress appears in the MCP server log, and the initial startup allows up to five minutes. Later launches reuse the installed dependencies.

To refresh the marketplace snapshot and reinstall the plugin, run these commands and reload Codex.

```powershell
codex plugin marketplace upgrade codex-remote-ssh
codex plugin add codex-remote-ssh@codex-remote-ssh
```

### Install from a local checkout

Clone the repository, change to its directory, and run the installer in PowerShell.

```powershell
git clone https://github.com/liulixiang12212222/codex-remote-ssh.git
cd codex-remote-ssh
powershell -ExecutionPolicy Bypass -File .\scripts\install.ps1
```

You can also download and extract the repository ZIP, then run the installer from the repository root. The script installs npm dependencies, adds the local marketplace, and installs the plugin through Codex CLI. Keep the hidden `.agents` and `.codex-plugin` directories when moving a standalone plugin folder. Reload Codex after installation or update.

### npm and the public plugin directory

The current release is distributed through the GitHub marketplace. An npm package named `codex-remote-ssh` has not been published. Codex supports npm packages as marketplace sources. Listing in the public plugin directory requires submission and review. [Plugin packaging and marketplaces](https://developers.openai.com/plugins/build) · [Submission process](https://developers.openai.com/plugins/deploy/submission)

## Use

### Add an SSH connection

1. Open **Settings → Plugins → codex-remote-ssh**.
2. Select **Manage SSH connection** to open the connection manager.
3. The connection manager currently uses Chinese labels. Choose the control for adding a connection, then enter an alias, host name, port, and user name.
4. Choose key, SSH agent, or password authentication. For key authentication, enter the path to a private key on the Windows computer. Enter passwords in the masked password field.
5. Run a connection test and check whether it succeeds.
6. After a successful test, save the connection. Saving tests it again before storing the connection details.

The manager can edit or remove saved connections. To import a host from the local SSH configuration, choose its alias in the `~/.ssh/config` import section and use its import control. Importing tests the host and saves it.

### Open a remote workspace

In a Codex conversation, ask Codex to open the remote workspace panel.

```text
Open the remote workspace panel
```

Choose a saved host, browse its directories, and select the project directory. Once bound, file, search, command, and terminal operations use that directory as the workspace root. Use the link below the workspace picker to open the full file tree, editor, and interactive terminal.

You can also ask Codex to open the connection manager.

```text
Open the SSH connection manager
```

### Work with a remote project in chat

After binding a remote directory, describe the task in the conversation. For example:

```text
List the files in the current remote project directory.
Read the remote project's README.md.
Search the remote project for TODO.
Run git status in the remote workspace.
```

The `remote_workspace` MCP tool supports SSH host management, directory browsing, workspace binding, file reads and writes, search, command execution, and terminal operations.

Streamed commands have a two-minute timeout by default. Set timeoutMs from 1,000 to 3,600,000 milliseconds to change it. A timeout disconnects that terminal session, which you can reopen from the panel.

## Authentication and file saves

Passwords are entered in a masked connection manager field. For password connections, Windows DPAPI protects the password with the current Windows account, and local state stores the protected credential and an SSH host key fingerprint. Tool and settings responses hide passwords and private key contents. Password connections use `ssh2` and do not support `ProxyJump`. SSH config, key, and agent connections use Windows OpenSSH for host key verification.

Interactive terminals run `bash -l` on the remote server. Windows OpenSSH requests a PTY with its dimensions set when the terminal opens. Password connections create the PTY with `ssh2` and can resize it later.

File saves compare the SHA-256 hash from the last read, preserve a UTF-8 BOM and the file's newline style, then atomically replace the remote file. If another process changes the file, the save reports a conflict and leaves the newer remote content intact.

## Troubleshooting

### The connection manager does not appear in Settings

Reload Codex after installing the plugin, then open **Settings → Plugins → codex-remote-ssh → Manage SSH connection**. You can also ask Codex to open the SSH connection manager from a conversation.

### Selecting Manage SSH connection does not open the interface

Fully quit and reopen Codex, then confirm the current plugin version is loaded. The connection manager uses an MCP App launched from the plugin settings action, so the Codex desktop app must support that action.

### The connection test fails

Check the host, port, user name, and authentication method. The remote SSH server must allow password login when using password authentication. For key or agent authentication, verify that the connection works with Windows OpenSSH.

### Remote file operations fail

Check that SSH access works and Python 3 is installed on the remote server. The plugin starts a Python helper over SSH to browse directories and read or write files. The interactive terminal also requires Bash.

## Sources and license

This project adapts selected POSIX path, shell quoting, file safety, UTF-8 BOM, and newline utilities from ZhangFengshun's DSH Remote SSH plugin version 2.4.57, commit `78b908d6ccf1fdac183fc6770458489779587411`, under its MIT license. This Codex version uses MCP tools, MCP Apps, a plugin settings action, and per-conversation remote directory bindings. The upstream project and its full feature set are documented in its repository. Copyright and license details are preserved in this repository. [Upstream repository](https://github.com/ZhangFengshun/dsh-remote-ssh) · [Third-party notices](./THIRD_PARTY_NOTICES.md) · [License](./LICENSE)
