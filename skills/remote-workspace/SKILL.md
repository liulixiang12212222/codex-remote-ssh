---
name: remote-workspace
description: Open the Remote SSH panel, add and test SSH servers, and work with remote project files and commands from a Codex conversation.
---

Use the remote_workspace MCP tool for project files and commands.

When the user asks to open the remote workspace, find its panel, or add a remote server, call remote_workspace with operation panel.open. Open the returned URL in the current Codex conversation with open_in_codex, using target.type browser, target.url set to that URL, and placement right.

When the user asks for plugin connection settings or to edit the default SSH connection, use **Settings → Plugins → codex-remote-ssh** when available. Select **Open SSH connection manager** for password authentication, adding, editing or importing a host because the native Settings schema has no password input type. The manager has the masked password field and performs test and save with the values currently in the form. Use connections.open to open it.

The native settings form exposes non-secret default connection fields. Use the full connection manager to enter a password, rename or edit imported SSH config hosts, add more manual connections, test credentials and remove saved hosts.

In the full panel, select **打开目录** in the upper-right corner, then expand **添加远程服务器**. Enter the server fields and select **测试连接**. After a successful test, select **测试成功后添加**.

1. Start with state to find the workspace bound to this conversation. If it is empty and there is no suitable host, guide the user to select **添加远程服务器** in the panel, enter the host fields, and select **测试连接**. A successful connection test is required before saving. If the user supplies the connection fields in chat and wants you to configure it, call host.test and, when it succeeds, host.add with the same alias, host name, user, port and optional identityFile. Never ask for a password or private key contents. Then list hosts, browse remote folders with directory.browse, and call workspace.open with the chosen host and directory.
2. Use directory.list, file.read, file.write, search and exec for all project work. Paths are relative to the bound remote root.
3. Read a file before writing it. Pass its returned sha256 as expectedSha256. Pass null only when creating a file. If write returns CONFLICT, read and review the new version before saving again.
4. Commands execute on the server with their working directory inside the selected root. Verify the returned cwd before a consequential command.
5. Open an interactive SSH terminal with terminal.open and use its terminal ID for subsequent input, output and resize requests.

Codex handles model requests on this computer. The MCP server sends remote file and command operations over SSH.
