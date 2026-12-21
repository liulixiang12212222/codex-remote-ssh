# Codex Remote SSH

[English](./README.md) | 简体中文

Codex Remote SSH 通过 SSH 将 Windows 上的 Codex 连接到 Linux 服务器。你可以浏览和编辑远程文件、搜索项目文本、执行 shell 命令并使用交互式终端。每个 Codex 对话都可以绑定自己的远程项目目录。

插件提供 SSH 连接管理器、用于选择远程工作区的简版 MCP App，以及包含文件树、编辑器和终端的完整本机浏览器面板。插件运行在 Windows 电脑上，项目操作在选定的远程服务器上执行。

## 功能

| 功能 | 说明 |
| --- | --- |
| SSH 连接 | 添加、编辑、测试、保存和删除连接，导入 SSH 主机配置 |
| 身份认证 | 使用 SSH 密钥、SSH agent 或密码 |
| 远程工作区 | 将远程目录绑定到当前 Codex 对话 |
| 文件操作 | 浏览、读取、编辑、保存和搜索远程文件 |
| 远程命令 | 在选定的工作区中执行 shell 命令 |
| 交互式终端 | 在远程工作区中使用 SSH PTY；密码连接支持调整终端尺寸 |
| 浏览器面板 | 管理连接，并使用文件树、编辑器和终端 |

## 环境要求

| 位置 | 要求 |
| --- | --- |
| Windows 电脑 | Windows PowerShell、Windows OpenSSH Client、Node.js 20 或更新版本、npm 和 Codex CLI |
| Codex 桌面应用 | 支持插件设置和 MCP App 的较新版本 |
| 远程服务器 | Linux 或兼容 POSIX shell 的系统、SSH 服务、Python 3，以及交互式终端所需的 Bash |

## 安装

### 通过 GitHub 插件市场安装

本机安装 Git、Node.js 20 或更新版本、npm 和 Codex CLI 后，在 PowerShell 中运行以下命令。

```powershell
codex plugin marketplace add liulixiang12212222/codex-remote-ssh --ref main
codex plugin add codex-remote-ssh@codex-remote-ssh
```

安装后重载 Codex。首次启动时，插件会通过 npm 安装锁定版本的运行依赖。安装进度显示在 MCP server 日志中，首次启动预留时间最长为五分钟。之后启动会复用已安装的依赖。

更新插件市场快照并重新安装插件时，运行以下命令后重载 Codex。

```powershell
codex plugin marketplace upgrade codex-remote-ssh
codex plugin add codex-remote-ssh@codex-remote-ssh
```

### 从本地仓库安装

克隆仓库，进入仓库目录，然后在 PowerShell 中运行安装脚本。

```powershell
git clone https://github.com/liulixiang12212222/codex-remote-ssh.git
cd codex-remote-ssh
powershell -ExecutionPolicy Bypass -File .\scripts\install.ps1
```

也可以下载并解压仓库 ZIP，然后从仓库根目录运行安装脚本。脚本会安装 npm 依赖、添加本地插件市场，并通过 Codex CLI 安装插件。移动独立插件文件夹时，请保留隐藏的 `.agents` 和 `.codex-plugin` 目录。安装或更新后请重载 Codex。

### npm 与官方公共插件目录

当前版本通过 GitHub 插件市场分发，名为 `codex-remote-ssh` 的 npm 包尚未发布。Codex 支持将 npm 包作为插件市场来源。要加入官方公共插件目录，需要提交申请并通过审核。[插件打包与市场文档](https://developers.openai.com/plugins/build) · [提交审核说明](https://developers.openai.com/plugins/deploy/submission)

## 使用

### 添加 SSH 连接

1. 打开 **设置 → 插件 → codex-remote-ssh**。
2. 点击 **Manage SSH connection** 打开连接管理器。
3. 点击 **添加连接**，填写别名、主机名、端口和用户名。
4. 选择密钥、SSH agent 或密码认证。使用密钥认证时，填写 Windows 电脑上的私钥路径。密码填写在 **SSH 密码** 输入框中。
5. 点击 **测试连接**并查看测试结果。
6. 测试成功后点击 **保存**。保存时会再次测试连接，然后写入连接信息。

连接管理器可以编辑或删除已保存的连接。要导入本机 SSH 配置中的主机，请在 **从 ~/.ssh/config 导入** 区域选择主机别名，再点击 **导入所选**。导入时会测试连接并保存。

### 打开远程工作区

在 Codex 对话中请求打开远程工作区面板。

```text
打开远程工作区面板
```

选择已保存的主机，浏览目录并选择项目目录。绑定后，文件、搜索、命令和终端操作都会以该目录作为工作区根目录。点击 **打开完整面板与交互终端**，即可使用完整文件树、编辑器和终端。

也可以在聊天中请求打开连接管理器。

```text
打开 SSH connection manager
```

### 在聊天中操作远程项目

绑定远程目录后，可以在对话中直接描述任务。例如：

```text
列出当前远程项目目录中的文件。
读取远程项目中的 README.md。
搜索远程项目中的 TODO。
在远程工作区中运行 git status。
```

`remote_workspace` MCP 工具支持 SSH 主机管理、目录浏览、绑定工作区、读写文件、搜索、执行命令和终端操作。

需要让 Codex 执行命令时同步显示在面板终端，先打开该工作区的 SSH 终端，然后明确要求实时显示命令输出。Codex 会使用流式命令执行并读取终端的实时输出。普通命令执行不需要额外打开终端。打开的文件每两秒检查一次远端变化，没有未保存编辑时会自动刷新，有草稿时则保留草稿并提示冲突。

流式命令默认两分钟超时，可通过 timeoutMs 设置为 1,000 至 3,600,000 毫秒。超时后会断开该终端会话，可在面板中重新打开。

## 身份认证与文件保存

密码在连接管理器的遮罩输入框中填写。对于密码连接，Windows DPAPI 会使用当前 Windows 账户保护密码，本地状态保存受保护的凭据和 SSH 主机密钥指纹。工具和设置响应会隐藏密码及私钥内容。密码连接使用 `ssh2`，不支持 `ProxyJump`。SSH 配置、密钥和 agent 连接通过 Windows OpenSSH 进行主机密钥校验。

交互式终端会在远程服务器上运行 `bash -l`。Windows OpenSSH 会在启动终端时申请 PTY 并设置终端尺寸。密码连接通过 `ssh2` 创建 PTY，并支持之后调整终端尺寸。

保存文件时，插件会比较上次读取时记录的 SHA-256，保留 UTF-8 BOM 和文件换行风格，再通过原子替换更新远程文件。如果其他进程修改了文件，保存会报告冲突并保留远程的新内容。

## 常见问题

### 在设置中找不到连接管理器

安装插件后重载 Codex，然后打开 **设置 → 插件 → codex-remote-ssh → Manage SSH connection**。也可以在对话中请求打开 SSH connection manager。

### 点击 Manage SSH connection 后界面没有打开

完全退出并重新打开 Codex，然后确认加载了当前插件版本。连接管理器通过插件设置入口启动 MCP App，因此 Codex 桌面应用需要支持该入口。

### 连接测试失败

检查主机、端口、用户名和认证方式。使用密码认证时，远程 SSH 服务必须允许密码登录。密钥或 agent 认证可以先用 Windows OpenSSH 验证连接。

### 远程文件操作失败

确认 SSH 可以连接到远程服务器，并且服务器已安装 Python 3。插件会通过 SSH 启动 Python helper 来浏览目录和读写文件。交互式终端还需要 Bash。

## 参考来源与许可证

本项目在 MIT 许可下适配了 ZhangFengshun 的 DSH Remote SSH 插件 2.4.57 版本（提交 `78b908d6ccf1fdac183fc6770458489779587411`）中的部分 POSIX 路径、shell quoting、文件安全、UTF-8 BOM 和换行处理工具。此 Codex 版本使用 MCP 工具、MCP App、插件设置入口和按对话绑定的远程目录。上游项目及其完整功能说明见原仓库。本仓库保留版权和许可证信息。[上游仓库](https://github.com/ZhangFengshun/dsh-remote-ssh) · [第三方声明](./THIRD_PARTY_NOTICES.md) · [许可证](./LICENSE)
