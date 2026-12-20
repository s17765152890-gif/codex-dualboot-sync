<p align="center"><img alt="DualBoot Sync" src="https://raw.githubusercontent.com/s17765152890-gif/codex-dualboot-sync/main/plugins/codex-dualboot-sync/assets/logo.svg" width="90" height="90"></p>

# Codex DualBoot Sync

**在 Windows 和 macOS 上接着聊同一条 Codex 会话。** 两边各安装一次插件，共用一个本地加密目录。正常续聊只补齐后续回合，出现分歧时保留两条历史。

[GitHub](https://github.com/s17765152890-gif/codex-dualboot-sync) · [npm](https://www.npmjs.com/package/@baixiangguo/codex-dualboot-sync) · [English guide](https://github.com/s17765152890-gif/codex-dualboot-sync/blob/main/docs/EN.md) · [实现与测试](https://github.com/s17765152890-gif/codex-dualboot-sync/blob/main/docs/architecture.md)

这是社区开发的本地 Codex 插件。它包含可在对话里调用的 MCP 工具、一项工作流技能和一个命令行程序。运行时只用 Node.js 内置模块。

> **0.2.0 公开测试版**。插件使用 Codex 的实验性本地会话接口和磁盘格式。已用 Windows 版 Codex 在隔离环境中做双向读写测试。macOS 的路径转换已经测试，仍需真机验证。首次使用前建议备份两端的 Codex 数据。两端应使用相近版本。

## 准备

- 两个系统都装好 Node.js 22.16 或更新版本，建议使用 Node.js 24 或 26，并在 Codex 桌面端或 CLI 登录。需要支持 `codex plugin`、`codex app-server` 和分页历史的版本。
- 准备一个两个系统均能读写的私有共享卷。示例中的 `E:\CodexDualBootVault` 和 `/Volumes/DataE/CodexDualBootVault` 必须指向同一个目录。首次创建时选一个空目录。若 macOS 只能读取 NTFS，请先解决写入问题，或改用双方都能读写的本地卷。
- 两个系统轮流运行。避免同时挂载同一个可写目录，也不要把它放进 Git 仓库、公开网盘或自动发布目录。

## 选择模式

| 模式 | 数据范围 | 接收账号 |
| --- | --- | --- |
| 默认 | 当前账号和工作区中有明确归属的独立活动会话 | 两端须使用同一身份 |
| `--unified` | 当前系统用户的 Codex 主目录中可读的多配置历史、旧版会话和归档。适合个人使用 CC Switch 的场景 | 每一端首次配置时登录的账号。之后切换配置仍可向同一个库汇入记录 |

**统一模式只适合本人独占的两端和所有相关账号。** 它会把其他本地配置中的会话带到选定的接收账号，可能包含提示、回复、代码、内嵌图片和工具输出。混有他人或组织隔离数据时，请使用默认模式。两端的模式必须一致。插件不读取 CC Switch 的密钥库，不打包登录文件，也不会把会话上传到 GitHub 或 npm。继续发送消息时，Codex 仍会按接收端配置将上下文发给所选模型提供方。

## 最快安装

下面演示个人统一模式。只同步同一账号时，两条安装命令都去掉 `--unified`。先装任意一端即可，第二端要加 `--join`。首次执行会安装插件、配置私有目录并进行一次同步。首次配置要在 Codex 登录可识别账号和工作区的 ChatGPT 身份。统一模式下随后切到其他身份或 API 配置时可以继续汇入历史，切回配对账号后接收。

**第一端，例如 Windows PowerShell**

```powershell
npx --yes @baixiangguo/codex-dualboot-sync@0.2.0 setup --unified --shared 'E:\CodexDualBootVault'
npx --yes @baixiangguo/codex-dualboot-sync@0.2.0 pair-code
```

第二条命令只在本机交互终端显示配对码。请私下保存，切换系统后需要输入一次。配对码是长期解密密钥，不能发到聊天、工单或共享目录。

**第二端，例如 macOS 终端**

```bash
npx --yes @baixiangguo/codex-dualboot-sync@0.2.0 setup --unified --join --shared '/Volumes/DataE/CodexDualBootVault'
```

在终端提示时粘贴配对码并回车，输入不会显示。首次同步大库可能需要较长时间，等命令完成后重启 Codex。配对完成后，两端都可以发送和接收会话。

插件在 Codex 加载其 MCP 服务时检查一次，随后监听本地会话和共享索引变化。Codex 退出、服务未加载或暂停后不会在后台运行。没有系统服务或定时任务。切换系统前请等最后一轮结束，首次使用可用 `sync` 核实。共享盘中途掉线时，重新挂载后执行一次 `sync` 或重新启动 Codex。

## 在 Codex 里使用

在插件列表选择 **Codex 双系统会话同步**，可以说「查看同步状态」「找一下上次做 iOS 的会话」「预览本次变更」或「现在同步」。

| MCP 工具 | 用途 |
| --- | --- |
| `sync_status` | 上次结果、挂载状态、自动同步开关 |
| `sync_search` | 按标题、标签、路径或 ID 检索，最多返回 20 条元数据和可用的本地链接 |
| `sync_preview` | 预估导入、导出和分支数量，不传输会话 |
| `sync_now` | 执行双向同步，核验回合和消息 |

## 常用命令

也可执行 `npm install -g @baixiangguo/codex-dualboot-sync` 后直接使用下面的命令。若未全局安装，将命令开头的 `codex-dualboot-sync` 换成 `npx --yes @baixiangguo/codex-dualboot-sync@0.2.0`。

```text
codex-dualboot-sync status --brief
codex-dualboot-sync view
codex-dualboot-sync library --search "项目关键词"
codex-dualboot-sync label --id <分支ID> --label "中文别名"
codex-dualboot-sync preview
codex-dualboot-sync sync
codex-dualboot-sync audit
codex-dualboot-sync pause
codex-dualboot-sync resume
```

- `label` 给分支加一个可跨端搜索的别名，保存在加密索引中，原始标题不变。`--brief` 可省略传输报告里逐条列出的本机 ID。
- `--manual` 在首次配置时关闭自动同步。暂停会阻止下一次后台同步，已经开始的写入会完成。手动同步仍可用。
- `publish-local` 只写入本地加密库。它不发布软件或向互联网发送会话。
- `audit` 逐个解密核对会话内容和恢复记录。临时文件仅位于本机用户目录。
- `library` 用于查看本地库。带 `recovery` 的记录只供恢复，子任务不会作为独立聊天出现在侧栏。可以用 `extract --id <ID> --out <绝对文件路径>` 导出明文快照或原始压缩文件。仅写入新文件，目标目录需支持硬链接。请保护导出的文件。

## 按文件夹查看和整理会话

`view` 在本机生成 `$CODEX_HOME/dualboot-sync/library.html`。在浏览器打开命令返回的文件，可按文件夹、标题、标签或 ID 查找会话，按 `/` 进入搜索，按 Esc 清除筛选。点击标题打开本机 Codex。它是一份可重复生成的静态快照，含明文标题、路径、标签和链接，请勿外发。页面不包含聊天正文、密钥或远程脚本。

**整理功能需要在两端分别开启**。新用户可以在 `setup` 时添加 `--organize`。要先查看数量，可同时添加 `--manual`，再执行 `preview --brief`。老用户升级后可执行以下命令。

```text
codex-dualboot-sync pause
codex-dualboot-sync organize-on
codex-dualboot-sync audit --index
codex-dualboot-sync preview --brief
codex-dualboot-sync sync --brief
codex-dualboot-sync resume
```

- 先核对 `titlesUpdated`、`projectsCreated`、`projectsLinked`、`duplicateCandidates` 和 `skipped`。预览不改会话，实际归档前会逐轮回读。刚收到的新会话及其项目可能在实际接收后才纳入统计。
- 保留源端标题。已有的真实标题优先于日期占位名。两端首次提供不同原名时，优先采用 Mac 原名。配对后观察到的手动改名优先。没有原名时，插件可用文件夹名和短 ID 区分导入项。若源端从未提供过标题，无法凭空还原。
- 对导入的会话，优先匹配完整路径一致的原有项目。存在唯一的独立根项目时，优先于包含该目录的多根项目。多个项目仍有歧义时跳过。文件夹存在才可注册项目，已有关联或已观察到手动移出的会话会保留选择。不同桌面版本的侧栏可能使用独立的项目列表。若原生接口已关联而侧栏尚未显示，可先用 `view` 查找。
- 只对同目录、存在关联证据的候选项检查重复。内容、附件、工具记录及本地回读一致后才归档副本。不同历史会保留，旧版物理修订与子任务存放在恢复区。`branches` 是底层历史数，`uniqueBranches` 是会话库折叠等价副本后的数量，包含归档项。侧栏数量还取决于当前账号和客户端的筛选。
- 在本机运行 `duplicates` 查看副本 ID 和保留项。用 `restore-duplicate --id <副本线程ID>` 取消本机归档并避免再次自动归档。`organize-off` 关闭后续整理。已经完成的改名和关联会保留。
- `audit --index` 适合从旧版升级时运行一次。它解密核对所有记录，仅在完整校验成功后为旧库更新加密指纹。大库需要更多时间和临时空间。

## 会话、项目和分支

自动映射 `E:\work` 与 `/Volumes/DataE/work` 这类路径。主目录也会按平台转换。自定义映射可在两端分别执行以下命令，路径更具体的规则优先。

```text
codex-dualboot-sync map --map "D:\work=/Volumes/Shared/work"
codex-dualboot-sync map --fallback "D:\work=/Volumes/Archive/work"
codex-dualboot-sync map --exclude "X:\\"
```

支持 `/Volumes/E`、`/Volumes/DataE`、Windows 长路径前缀及分解形式的 Unicode 文件名。`--map` 使用「Windows 路径=Mac 路径」。`--fallback` 使用「源路径=本机备用路径」，主路径不存在且只有一个备用目录存在才采用。`--exclude` 从目录匹配中排除指定根路径，不会过滤本机 Codex 目录下的历史。

无法匹配时，会话先放在本机的隔离目录，结果里会标记 `unmapped`。映射更改只影响后续接收，不搬动已有项目。外部附件、源代码文件、运行中的终端和模型凭据不随会话迁移。

- 同一历史再次运行会跳过。两边历史前缀一致时，只追加缺少的已完成回合，保留本机已有内容。
- 两边在同一历史上分别续聊时保留原会话，依次产生 `(fork) 项目讨论`、`(fork2) 项目讨论`、`(fork3) 项目讨论`。序号在本机稳定，跨端关联使用独立分支 ID。同名项目不会仅凭名字合并。
- 新副本按本机目录、当前模型提供方和接收身份建立。原记录和原账号配置保留。同步历史不会执行旧命令。
- 正在写入的会话会等待后续检查。遇到本地写锁请关闭仍占用该会话的客户端，再重试。无法可靠还原的中断历史只做恢复保留。删除和归档状态变化不会作为删除指令传播。改名同步需要开启整理功能。

## 从 GitHub 安装

如果已通过上面的 npm 命令安装，跳过本节。也可以直接用 Codex 的 Git 市场功能安装。请确保桌面应用能从 PATH 找到 `node`。

```sh
codex plugin marketplace add s17765152890-gif/codex-dualboot-sync --ref v0.2.0
codex plugin add codex-dualboot-sync@dualboot-tools
```

再用上面的 `setup` 命令配对，加上 `--no-install`，随后执行 `sync`。GitHub Release 同时提供单插件 ZIP 和 npm tarball。

## 数据与卸载

本机配置、配对密钥和进度保存在 `$CODEX_HOME/dualboot-sync`，默认是用户主目录下的 `.codex/dualboot-sync`。请勿把这个目录复制到公共位置。加密库使用 AES-256-GCM，按 4 MiB 分块，已保存的块可以复用。请单独妥善备份密钥。共享目录不可用、配对码错误或数据损坏时，工具不会创建一个空库覆盖原库。

```sh
codex-dualboot-sync pause
codex plugin remove codex-dualboot-sync@dualboot-tools
codex plugin marketplace remove dualboot-tools
```

卸载会保留已经导入的会话、加密库和本机配置。确认不再需要恢复之前请保留它们。若本机找不到 Codex，可将 `CODEX_BIN` 设置为本机原生 Codex 可执行文件的绝对路径。

MIT · 社区项目，与 OpenAI 无隶属关系。
