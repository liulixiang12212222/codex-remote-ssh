---
name: remote-workspace
description: Open the Remote SSH panel, add and test SSH servers, and work with remote project files and commands from a Codex conversation.
---

Use the remote_workspace MCP tool for project files and commands.

When the user asks to open or show the Remote SSH workspace panel, call remote_workspace with operation panel.open, then open the returned URL in the current conversation with open_in_codex using target.type browser and placement right. Do not call workspace.open for a request to show the panel.

When the user asks for plugin connection settings or to edit the default SSH connection, use **Settings → Plugins → codex-remote-ssh** when available. Select **Open SSH connection manager** for password authentication, adding, editing or importing a host because the native Settings schema has no password input type. The manager has the masked password field and performs test and save with the values currently in the form. Use connections.open to open it.

The native settings form exposes non-secret default connection fields. Use the full connection manager to enter a password, rename or edit imported SSH config hosts, add more manual connections, test credentials and remove saved hosts.

In the full panel, select **打开目录** in the upper-right corner, then expand **添加远程服务器**. Enter the server fields and select **测试连接**. After a successful test, select **测试成功后添加**.

1. For a request to open/show the panel, call panel.open and then open_in_codex. For a request to open a remote directory, start with state to find the workspace bound to this conversation. If it is empty and there is no suitable host, guide the user to select **添加远程服务器** in the panel, enter the host fields, and select **测试连接**. A successful connection test is required before saving. If the user supplies the connection fields in chat and wants you to configure it, call host.test and, when it succeeds, host.add with the same alias, host name, user, port and optional identityFile. Never ask for a password or private key contents. Then list hosts, browse remote folders with directory.browse, and call workspace.open with the chosen host and directory.
2. Use directory.list, file.read, file.write, search and exec for all project work. Paths are relative to the bound remote root.
3. Read a file before writing it. Pass its returned sha256 as expectedSha256. Pass null only when creating a file. If write returns CONFLICT, read and review the new version before saving again.
4. Commands execute on the server with their working directory inside the selected root. Verify the returned cwd before a consequential command.
5. When a user wants command output to appear live in the Remote SSH terminal, first ensure terminal.open has established a terminal for the bound workspace, then call exec with stream: true. Poll terminal.command.poll until done and report the returned exit code. Use normal exec when a live terminal is not open or live display is not requested.
6. When a file is open in the Remote SSH editor, the panel checks its remote SHA-256 every two seconds. A clean editor reloads changed remote content automatically. If the user has unsaved editor changes, preserve them and show a conflict notice instead of overwriting the draft. This sync applies to files in the selected Remote SSH workspace.
7. Open an interactive SSH terminal with terminal.open and use its terminal ID for subsequent input, output and resize requests.

Codex handles model requests on this computer. The MCP server sends remote file and command operations over SSH.
