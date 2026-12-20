# Codex Remote SSH

[English](./README.md) | 简体中文

面向 Codex 的 SSH 远程工作区插件。插件在本机运行，通过 SSH 连接 Linux 服务器或超算，在远程项目目录中浏览和编辑文件、搜索文本、执行命令，并使用交互式终端。每个 Codex 对话可以绑定自己的远程目录。

本项目参考并适配了 ZhangFengshun 的 DSH Remote SSH 插件，将相关远程文件处理能力接入 Codex MCP 和 MCP App。感谢原作者的开源工作。[原 DSH 项目](https://github.com/ZhangFengshun/dsh-remote-ssh)

## 功能

| 功能 | 说明 |
| --- | --- |
| SSH 连接管理 | 添加、编辑、测试、保存和删除连接，导入本机 SSH 配置 |
| 认证方式 | 支持密钥、SSH agent 和密码认证 |
| 远程工作区 | 选择远程目录并绑定到当前 Codex 对话 |
| 文件操作 | 浏览目录、读取文件、编辑保存、搜索文本 |
| 远程命令 | 在远程工作区中执行 shell 命令并查看输出 |
| 交互式终端 | 打开 SSH PTY 终端 |
| 可视化面板 | 通过 MCP App 使用连接管理器，并打开完整文件树、编辑器和终端面板 |

## 环境要求

| 位置 | 要求 |
| --- | --- |
| 本机 | Windows、Windows PowerShell、OpenSSH Client、Node.js 20 或更新版本、npm、Codex CLI |
| Codex 界面 | 使用支持 MCP App 和插件设置的 Codex Desktop 版本 |
| 远程主机 | Linux 或兼容 POSIX shell 的系统、SSH 服务、Python 3 |

## 安装

### 通过 GitHub 插件市场安装

本机准备好 Git、Node.js 20 或更新版本、npm 和 Codex CLI 后，在 PowerShell 中执行以下命令。

```powershell
codex plugin marketplace add liulixiang12212222/codex-remote-ssh --ref main
codex plugin add codex-remote-ssh@codex-remote-ssh-local
```

安装完成后重载 Codex。首次启动会通过 npm 安装锁定版本的运行依赖，进度显示在 MCP server 日志中，首次启动预留最多五分钟。之后启动会复用已安装的依赖。

市场名称为 `codex-remote-ssh-local`，GitHub 来源也使用此名称。更新时执行以下命令，然后重载 Codex。

```powershell
codex plugin marketplace upgrade codex-remote-ssh-local
codex plugin add codex-remote-ssh@codex-remote-ssh-local
```

### 从本地仓库安装

使用 Git 获取仓库后，进入仓库根目录，在 PowerShell 中执行以下命令。

```powershell
git clone https://github.com/liulixiang12212222/codex-remote-ssh.git
cd codex-remote-ssh
powershell -ExecutionPolicy Bypass -File .\scripts\install.ps1
```

也可以下载仓库 ZIP，解压后在仓库根目录执行安装脚本。脚本会安装 npm 依赖、注册本地插件 marketplace，并通过 Codex CLI 安装插件。安装或更新完成后，重载 Codex。

安装清单位于 `.agents/plugins/marketplace.json`，插件定义位于 `.codex-plugin/plugin.json`。移动独立插件文件夹时，请一并保留这些隐藏目录。

### npm 与官方公共插件目录

当前版本通过 GitHub 自定义插件市场分发，`codex-remote-ssh` 同名 npm 包尚待发布。Codex 支持把 npm 包作为 marketplace 的插件来源。要进入官方公共插件目录，需要提交审核，通过后可以在公共目录中发现和安装。[插件打包与市场文档](https://developers.openai.com/plugins/build) · [官方提交说明](https://developers.openai.com/plugins/deploy/submission)

## 使用

### 添加 SSH 连接

1. 打开 **设置 → 插件 → codex-remote-ssh**。
2. 点击 **Manage SSH connection**，打开连接管理器。
3. 点击 **添加连接**，填写连接别名、主机地址、端口和用户名。
4. 选择认证方式。密钥认证填写本机私钥路径，密码认证在 **SSH 密码** 输入框中填写密码。
5. 点击 **测试连接**，查看连接成功或失败的结果。
6. 测试成功后点击 **保存**。

连接管理器支持编辑、删除已保存连接。已有 SSH 配置时，可以在 **从 ~/.ssh/config 导入** 区域选择主机别名，然后点击 **导入所选**。

### 打开远程工作区

在 Codex 聊天中输入以下请求，打开远程工作区面板。

```text
打开远程工作区面板
```

选择已保存的主机，浏览并选择远程项目目录。绑定后，插件的文件、搜索、命令和终端操作会以该目录为工作区根目录。选择 **打开完整面板与交互终端**，可以使用完整文件树、编辑器和交互式终端。

也可以在聊天中请求打开连接管理器。

```text
打开 SSH connection manager
```

### 在聊天中操作远程项目

绑定远程目录后，可以直接向 Codex 描述需要执行的操作。

```text
使用远程工作区工具，列出当前项目目录里的文件
读取远程项目的 README.md
搜索远程项目中包含 TODO 的位置
在远程工作区执行 git status
```

插件的 `remote_workspace` 工具提供 `hosts`、`host.test`、`host.add`、`directory.browse`、`workspace.open`、`file.read`、`file.write`、`search`、`exec` 和 `terminal.*` 等操作。

## 认证与文件保存

密码通过连接管理器中的遮罩输入框填写，保存时使用当前 Windows 账户的 DPAPI 保护。本地状态保存受保护的凭据和 SSH 主机密钥指纹，工具和设置响应会隐藏密码及私钥内容。密码认证当前的连接实现使用 `ssh2`，跳板机连接需要采用 SSH 配置、密钥或 agent 认证。

SSH 配置、密钥和 agent 连接通过本机 OpenSSH 使用主机密钥校验。密码连接会记录并校验 SSH 主机密钥指纹。

文件保存会比较上次读取内容的 SHA-256，保留 UTF-8 BOM 和换行风格，再通过临时文件原子替换目标文件。检测到远程文件被其他进程修改时，会报告冲突并保留远端的新内容。

## 常见问题

### 设置中找不到连接管理器

安装后重载 Codex，然后进入 **设置 → 插件 → codex-remote-ssh → Manage SSH connection**。也可以在聊天中请求打开 SSH connection manager。

### 点击 Manage SSH connection 后没有出现界面

完整退出并重新打开 Codex，确认已加载当前插件版本。连接管理器通过 MCP App 展示，需要 Codex 宿主支持从插件设置 action 打开 App。

### 测试连接失败

检查主机、端口、用户名和认证方式。密码认证需要远程 SSH 服务允许密码登录。密钥和 agent 连接可以先用本机 OpenSSH 验证连接配置。

### 远程文件操作失败

确认远程主机可以通过 SSH 登录，并且安装了 Python 3。插件会通过 SSH 启动远程 Python helper，完成目录浏览和文件读写。

## 参考来源与许可

本项目参考 ZhangFengshun/dsh-remote-ssh，并基于其 MIT 许可适配了部分 POSIX 路径处理、shell quoting、文件安全以及 UTF-8 BOM 和换行处理工具。第三方声明记录的上游版本为 2.4.57，对应提交为 `78b908d6ccf1fdac183fc6770458489779587411`。[原 DSH SSH 仓库](https://github.com/ZhangFengshun/dsh-remote-ssh)

当前版本使用 Codex MCP server、MCP App、插件设置入口和按对话绑定的远程目录。上游项目的完整功能和使用方式可以查阅原仓库文档。本仓库保留了上游版权信息，并采用 MIT 许可证。[第三方声明](./THIRD_PARTY_NOTICES.md) · [许可证](./LICENSE)
