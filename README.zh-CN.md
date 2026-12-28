# Guitar Pro MCP Tools

[English](README.md) · [简体中文](README.zh-CN.md) · [MIT](LICENSE)

> **Upstream · 上游项目**  [sgabenov/gpt-plugin-guitarpro-tab-composer](https://github.com/sgabenov/gpt-plugin-guitarpro-tab-composer) · [4eef5c0](https://github.com/sgabenov/gpt-plugin-guitarpro-tab-composer/tree/4eef5c02749fbf69f5fe35e15015e79c7acf1f84)
>
> **GPT-6.3 Astra** carried out this rewrite in full, including implementation, testing and documentation. Designed for GPT-6.3 Astra and other models that can analyze audio through their host application.
>
> 本项目的重构、实现、测试与文档全部由 **GPT-6.3 Astra** 完成。针对 GPT-6.3 Astra 及其他能通过宿主应用分析音频的模型设计。

这是一个在本机运行的 MCP 服务，可用来制作、检查和修订 Guitar Pro 乐谱。每次保存都会生成独立的版本 ID 和文件。

[快速开始](#快速开始) · [升级到 2.1](#210-更新) · [工具一览](#工具一览) · [工作目录和清理](#20-工作目录和清理)

> [!IMPORTANT]
> **安装前须知 · Before installation**
>
> Codex 等客户端可能把反复试听的音频和图片写入会话记录，单个项目可占用数 GB 系统盘空间。安装前请检查剩余空间，必要时[迁移会话存储](#codex-会话存储)。只移动 MCP 或曲谱目录无法转移这些记录。
>
> Codex and other clients can store several GB of audio and images per project on the system drive. Check free space before installing and [move session storage if needed](README.md#codex-session-storage). Moving the server alone leaves session data in place.
>
> **致 AI 助手 · For AI assistants**　协助安装时，请主动说明上述风险和应对方法，提醒一次即可。Explain this risk and the storage options once during setup.

## 快速开始

准备好 **Node.js 22+（含 npm）** 和 **Python 3.11+**。Python 只用标准库。读写乐谱无需 Guitar Pro、FFmpeg 或 API 密钥。

**1. 下载并自检。** 在终端依次运行以下命令。已下载源码的话，直接进入含 `package.json` 的目录，运行最后一行。没有 Git 可以[下载 ZIP](https://github.com/LlmaS7/guitarpro-mcp-tools/archive/refs/heads/main.zip) 并解压。

```sh
git clone https://github.com/LlmaS7/guitarpro-mcp-tools.git
cd guitarpro-mcp-tools
npm run setup
```

默认输出 Codex 配置。使用 `mcpServers` 的 JSON 客户端请将最后一行换成 `npm run setup -- --json`。首次运行会安装锁定版本的依赖，在临时目录启动 MCP，试写并回读一个静音小节。看到 **`OK · Guitar Pro MCP 2.1.0 · 32 tools`** 即表示本地自检通过。

**2. 复制配置到客户端。** 脚本已填好 Node、服务入口和 Python 的绝对路径，不会改写客户端设置。

| 客户端 | 复制哪一段 | 粘贴到哪里 |
| --- | --- | --- |
| Codex | 从 `[mcp_servers.guitarpro]` 到末尾 | 终端提示的 [config.toml](https://developers.openai.com/codex/mcp/) 文件。已有同名配置时只替换这一节，保留其他服务。 |
| 使用 `mcpServers` 的 JSON 客户端 | 末尾的 JSON 对象 | 新配置可以整段使用。已有 `mcpServers` 时，只合并或替换其中的 `guitarpro` 条目。 |

**3. 重启客户端，发送这句话。**

> 请调用 `gp_status`，告诉我版本号、输入目录和输出目录。

返回版本 `2.1.0` 即可开始。把已有乐谱放进返回的 `inbox`，新版本会写到 `output`。客户端会启动服务，无需另开终端运行 `npm start`。

### 常见问题

- **Windows 提示禁止运行 npm.ps1**　改用 `npm.cmd run setup`。后续命令同样可以用 `npm.cmd`。
- **找不到 Python**　先确认版本。若 Python 装在自定义位置，在 PowerShell 中运行 `$env:GP8_PYTHON = 'D:\Python\python.exe'`，替换为实际路径后重新运行安装命令。
- **依赖安装中断或缺包**　在仓库目录执行 `npm ci --ignore-scripts` 后重试。它会重建 `node_modules`。
- **自检通过但客户端找不到工具**　确认复制了完整条目、没有重复注册且已重启。移动仓库或更换 Python 后，请重新生成并替换配置。
- **想固定曲谱目录**　例如 `npm run setup -- --workspace "D:\Music Projects"`。请选择安装目录以外的绝对路径。已设置 `GP8_HOME` 时请先取消该变量，或直接使用它指定的数据目录。

<details>
<summary>音频由谁来听？</summary>

宿主应用把录音交给模型，模型判断音高和起止时间。MCP 负责分配弦品、衡量节拍偏差、导出和回读。WAV 对比工具能测量能量突增和单一主导音高，并标出低置信度片段。纯文本 MCP 客户端也可以使用记谱工具。

</details>

<details>
<summary>可选功能、环境变量和手动安装</summary>

只有在 Windows 上打开桌面程序或导出原生音色时才需要本机安装 Guitar Pro 8。保调变速和重采样需要 FFmpeg，原速、原采样率试听和选择声道无需它。

希望分步操作时，先执行 `npm ci --ignore-scripts` 和 `npm run doctor`，再用 `npm run --silent config -- --toml` 生成 TOML，或用 `npm run --silent config` 生成 JSON。`doctor` 加 `-- --verbose` 可查看完整状态。单独运行 `config` 只打印配置，不自动探测 Python。

通常可以保留默认值。下列环境变量在生成配置前设置，修改后需重新生成条目并重连客户端。

| 环境变量 | 用途 |
| --- | --- |
| `GP8_WORKSPACE` | 项目目录绝对路径，数据写入项目内的 `.tmp/guitarpro-mcp/`。 |
| `GP8_HOME` | 安装目录外的完整数据路径，直接使用其中的 `inbox/` 和 `output/`。 |
| `GP8_DESKTOP` | 默认 `unattended`，另可选 `nonIntrusive`、`interactive` 和 `offline`。 |
| `GP8_IDLE_WAIT_MS` | 等待桌面空闲的时间上限，0–60000 毫秒，默认 20000。 |
| `GP8_CLOSE_EXPORT_FOLDER` | 默认开启。设为 `0` 可保留 GP8 为临时 WAV 打开的资源管理器窗口。 |
| `GP8_EXE` | GuitarPro.exe 完整路径。未设置时检查 Program Files 和 Windows 文件关联。 |
| `GP8_PYTHON` | Python 可执行文件。Windows 默认用 `python`，其他平台用 `python3`。 |
| `GP8_PWSH` | 可选的 PowerShell 完整路径。先查找已安装的 PowerShell 7 和 PATH 中的 `pwsh.exe`，最后尝试 Windows PowerShell。 |
| `GP8_FFMPEG` | 可选的 FFmpeg 可执行文件绝对路径。保调变速和重采样时使用。 |
| `GP8_CACHE_EPOCH` | 更改这个值可让 GP8 的历史缓存失效。例如在更换音色库后设置新值并重连。 |

</details>

## 2.1.0 更新

新增 `gp_replay`，共 32 个工具。**默认保留试听窗口的采样率和声道**。`audioProfile` 只控制回传给客户端的副本，不改变源文件、本地分析、保存的 WAV、缓存或 GP8 导出。

| `audioProfile` | 回传内容 | 适用场景 |
|---|---|---|
| `analysis` | 仅测量结果和 `sourceEvidence`，无音频 | 定位起音、主音高和待复核区间 |
| `draft` | 最高 16 kHz 单声道 | 快速找段落 |
| `standard` | 最高 24 kHz 单声道 | 粗听节奏、筛选版本 |
| `original`（默认） | 完整 PCM16 窗口 | 核实疑难音、滑音、泛音、瞬态、音色、声像和最终 A/B |

`gp_listen`、`gp_reference` 的 `listen` 操作、`gp_audition`、`gp_variation_test`、`gp_ab_compare` 均支持这些选项。先用 `{"audioProfile":"analysis"}` 找出值得细听的位置。`sourceEvidence.reviewMs` 相对于未变速的源窗口起点，单主音高估计无法分离多声部。声道明显失衡、相位抵消、严重带宽损失、削波风险、超过两声道或转换后的采样率不一致时，轻量试听会整组退回 `original`。请检查 `audioDelivery.profile` 和 `reason`。

同一连接和工作区中，若整组 PCM 窗口都以同一档位发过，响应仅保留测量结果和片段 ID。若有新片段则整组按序发送。`audioDelivery.sent:false` 表示本次未附音频。

- 用 `gp_replay` 传入 `audioDelivery.clips[0].clipId` 对应的 `{"clipId":"<UUID>"}`，默认取回原质量快照。显式指定的 `channel`、`speed`、`sampleRate` 已生效。快照不跟随文件变化。仅分析时不生成 ID。
- 快照只在内存中保留，每个服务进程最多 128 段、48 MiB，最多保留 8 个工作区。重连或快照过期后，给原请求加 `"forceAudio":true` 重取当前窗口。`"audio":true` 且未指定档位时沿用旧行为，每次发送完整窗口。`"audio":false` 始终关闭音频，不能与强制发送同时使用。

### 2.0.0 功能回顾

[查看多声部编辑和录音对齐示例](#多声部参考录音与结构)。

- 用 `gp_write_voice` 在同一有弦谱表上写入最多 4 个声部，保存前检查多个声部是否同时占用同一根弦。
- 用 `gp_reference` 关联 WAV，按反复段落的演奏遍次试听。用 `gp_backing` 在 GP8 乐谱副本中嵌入或移除录音。
- 用 `gp_instruments` 查调弦，用 `gp_structure` 预览小节、音轨和速度改动，用 `gp_compact` 检查失去引用的 GPIF 定义。

### 从 2.0 或 1.6 升级

在没有本地改动的 `main` 分支依次运行 `git pull --ff-only`、`npm ci --ignore-scripts` 和 `npm run doctor`。重启 MCP 客户端后，调用 `gp_status` 确认版本为 `2.1.0`，并核对工作目录。从 1.6 升级时，因 2.0 调整过 MIDI 和 RSE 混合音轨的缓存键，首次原生导出可能需要重新渲染，原文件保留。

## 用一个静音小节试运行

调用 `gp_build` 并传入以下参数。将 `dryRun` 改成 false 即可保存。添加 `"svg": true` 可生成预览，添加 `"open": true` 可请求在 GP8 打开。

```json
{
  "score": {
    "title": "Silent check",
    "bpm": 120,
    "meter": [4, 4],
    "tracks": [{ "name": "Guitar", "bars": [":1 r"] }]
  },
  "dryRun": true
}
```

接下来，可以让客户端检查输入文件的第 1–4 小节，或比较某个版本与它的父版本。读取输入文件时只传 `inbox/` 内的文件名，读取已保存版本时使用 UUID。

## 工具一览

| 工具 | 用途 |
| --- | --- |
| `gp_status` | 检查目录、Python、桌面程序、磁盘占用和音频回传统计。 |
| `gp_inspect` | 读取谱面概览或最多 16 小节的节拍与音符细节，可附毫秒时间。 |
| `gp_render` | 整曲 WAV，默认复用经校验的结果。支持离线预览和 GP8 桌面导出。 |
| `gp_listen` | 从 WAV 取窗，选声道、按原调变速或只保存本地片段。 |
| `gp_replay` | 按片段 ID 重听最近的 PCM16 窗口，可切换试听档位。 |
| `gp_write_voice` | 在有弦谱表上创建、续写、替换和清空 V1–V4，检查草稿和完成稿。 |
| `gp_reference` | 关联外置 WAV，按谱面位置或录音时间双向查询、按遍次取窗。 |
| `gp_backing` | 检查、封装或拆除 GP8 原生录音。 |
| `gp_structure` | 预演增删小节或音轨、调整速度，显示编号映射及内容损失。 |
| `gp_instruments` | 按名称或 ID 分页查乐器、调弦、预览与实机验证状态。 |
| `gp_compact` | 统计 GPIF 引用情况，可选清除一次编辑刚失去引用的定义。 |
| `gp_audition` | 按小节试听或独奏，合并最多 4 个版本做一次 GP8 导出。 |
| `gp_ab_compare` | 对比两段 WAV，返回音频、电平和起音候选时间差。 |
| `gp_mix` | 读取音色和 RSE 效果链，调整音量、声像或已有的效果器参数并另存。 |
| `gp_audio_cues` | 在指定 WAV 时间段定位能量突增和接近削波的样本。 |
| `gp_transcribe` | 将已听辨的 MIDI 音高和时间戳转成六线谱，列出待复核事件。 |
| `gp_build` | 按轨编译单声部 alphaTex 小节，并回读导出的 GP 文件。 |
| `gp_revise` | 按轨替换连续小节，或修改可编辑版本的曲名与速度。 |
| `gp_compare` | 比较轨道概览，按小节查找音符、时值和部分演奏效果的变化。 |
| `gp_tags` | 读取署名与页眉模板，按指定字段修改元数据和 GP8 页眉并另存。 |
| `gp_history` | 查找最近版本、父版本 ID 和可编辑状态。 |
| `gp_open` | 校验输出文件后，通过 Windows 请求 GP8 打开。 |
| `gp_patch` | 按位置修改原生谱并检查差异。 |
| `gp_playability`、`gp_audit` | 检查演奏难度或综合审谱。 |
| `gp_audio_compare` | 比较主导音高、频谱、起音和电平。 |
| `gp_variation_test` | 对照内存中的多个编辑版本。 |
| `gp_render_start`、`gp_render_status`、`gp_render_result`、`gp_render_cancel` | 提交、跟踪、读取和取消渲染。 |
| `gp_recover` | 检查或安全处理当前会话保留的窗口。 |

## 2.0 工作目录和清理

重连 MCP 后，先运行 `gp_status`。检查 `version`、`workspace`、`workspaceOrigin`、`inbox` 和 `output`。服务按下面的顺序定位工作区。

1. `GP8_HOME` 直接指向现有数据目录，要求在安装目录之外。其余方式都在工作目录下使用 `.tmp/guitarpro-mcp/`。
2. `GP8_WORKSPACE` 明确指定工作目录。
3. 客户端提供的单一本地工作区。多个互不包含的根目录不自动任选一个。
4. 启动时的当前目录，安装目录和磁盘根目录除外。
5. 安装目录内未纳入版本控制的 `workspace.local.json`，例如 `{"workspace":"D:/Music/Current"}`。最后才使用用户主目录下的 `GuitarPro-Workspace`。

`inbox` 放输入谱和 WAV，`output` 放版本、完整导出和缓存，`jobs` 按任务 ID 隔离 GP8 临时谱、整段中间 WAV 和进度。旧安装目录内的输入和输出不会自动移动或删除。迁移时请先备份，按需将项目资料放在新目录，保留输出 UUID 和同名清单。

每次导出核对谱面哈希、窗口状态和 WAV，切片或发布成功、确认测试窗口已关闭后立即释放专用任务文件。遇到用户修改、进程身份不明、内容不完整、额外文件、链接或窗口未关闭，保留现场供检查。`gp_status.jobs` 可查路径。

原生导出进程使用本次任务的 `gp-temp` 目录。若 GP8 留下 `guitarpro8-XXXXXX/tmp.raw`，仅在其浮点采样与已验证的 16 位 PCM WAV 逐样本相符（允许量化误差）时回收。出现多个目录、其他格式或无法核实的内容时保留整个任务。不会扫描或清理系统临时目录。

自动回收只针对带有临时标记且校验通过的短试听缓存。运行新的制谱、修谱、转写或渲染任务时触发，默认保留 24 小时，超过 256 MiB 优先回收旧片段。刷新后被替代的缓存也会回收。最近 15 分钟内生成的片段受保护。只读、预检和仅查缓存的请求不回收。输入、谱面版本和完整导出不参与自动过期。需要永久保留的短片段请另存。

### Codex 会话存储

Codex 可能把工具返回的 WAV 片段、截图和频谱图直接存进[本地会话文件](https://learn.chatgpt.com/docs/reference/troubleshooting)。我们曾在一次本地扒谱中观察到单个会话文件超过 1 GiB。渲染缓存命中仍可能产生新的会话数据。更改 `GP8_WORKSPACE` 或清理 `.tmp/guitarpro-mcp/` 都不会缩小已有的会话记录。

**减少重复回传**　按需选择[试听档位](#210-更新)，只听要核对的小节。`"audio":false` 不附音频，仍可能执行渲染。重连后去重记录会重置。

`gp_status.audioTransfer` 统计本连接、当前工作区已发送的 Base64 音频字节，以及相比每次发送完整 PCM16 窗口节省的字节。仅分析请求、JSON、图片和客户端额外副本均不计入对照。`gp_status.storage` 估算 `inbox`、`output`、`jobs` 的逻辑文件大小，临时试听已计入 `output`。`partial:true` 表示统计不完整。两项都无法衡量客户端会话文件的实际大小。

**如果 C 盘空间紧张**，先检查 Windows 下的 `%USERPROFILE%\.codex\sessions`。如果自定义了 `CODEX_HOME`，请检查该目录下的 `sessions`。确认它占用较大后，可以只迁移这个目录，归档目录 `archived_sessions`、配置和插件保留原位。

1. 完全退出所有 Codex 客户端，等会话停止写入。把 `sessions` 复制到另一块始终可用的本地 NTFS 磁盘，例如 `E:\CodexData\sessions`。保留原有访问权限，核对文件数量和哈希。
2. 将原目录改名留作备份，在原来的 `sessions` 路径创建指向新目录的[目录联接](https://learn.microsoft.com/zh-cn/windows-server/administration/windows-commands/mklink)（`mklink /J`）。以后经该路径写入的会话会自动保存在目标盘。
3. 重启 Codex，确认旧对话能打开、新对话写入目标盘后，再清理备份。若验证失败，退出 Codex 并保留新增消息。核实联接指向后，只移除联接，再把备份目录改回原名。

目录联接只用于迁移 Codex 会话。请为 Guitar Pro MCP 选择真实目录，服务会拒绝数据路径中的目录联接和符号链接。

## 多声部、参考录音与结构

先用 `gp_inspect` 获取当前 `sha256`，并将它填入 `expectedSha256`。每次保存都返回新的 `id`，下一次操作请沿用新版 ID 和摘要。外置关联只改变清单时，乐谱的摘要可以相同。以下是给已有完整 4/4 小节增加第二声部的 `gp_write_voice` 预演。

```json
{"ref":"take.gp","expectedSha256":"<sha256>","dryRun":true,"mode":"final","parts":[{"op":"create","track":1,"bar":1,"voice":2,"beats":[{"ticks":3840,"notes":[{"string":6,"fret":3}]}]}]}
```

- 一批内同一轨、谱表、小节和声部只能出现一次。可选 `create`、`append`、`replace` 或 `clear`。草稿用 `mode:"draft"` 查看已写、容量、缺拍、同弦冲突和审查项。只有 `fillRests:true` 才补休止。默认完成稿检查全曲，欠拍、连音组不完整或高严重度问题会阻止写入。暂不处理弱起、自由拍、嵌套连音和无法安全修改的跨拍连线。
- 在 `gp_patch` 的 `setTechnique` 中可写 `slideIn:"fromBelow"`、`slideOut:"legato"`、`accent:"heavy"`、`staccato:true` 或 `bend:{"mid":2,"midPercent":33,"holdPercent":66,"to":0}`。弯音高度以半音为单位，精度 0.5，百分比位置取最近的 1/60，正中向上。省略保留原值，`null` 单独清除，不混用同组位掩码。旧数字写法及 `setBend.points:[]` 仍有效。通过 `marks` 与 `slideFlags` 核对。转写默认高到低，显式给出调弦时可用 `tuningOrder:"lowToHigh"`，回读查看 `tuningLowToHigh`。弦 1 始终是六线谱顶行。
- 将 WAV 放入 `inbox`，对 `gp_reference` 传入 `ref` 和摘要，再加 `{"action":"bind","file":"take.wav","offsetMs":250}` 按谱速推算。手工校准时用 `points:[{"bar":1,"occurrence":1,"timeMs":250},{"bar":1,"occurrence":2,"timeMs":4450}]` 替代偏移。新版清单只存摘要和映射。文件丢失或替换后仍可编辑纯谱。默认查询可传 `timeMs`、`scoreMs` 或小节位置，支持 `shift`、`rebuild` 和 `detach`。已校准且时间可比时，`gp_variation_test` 可用 `rankReference:true` 辅助排序。
- 录音取窗用 `gp_reference` 的 `action:"listen"`，已有 WAV 用 `gp_listen`。可加 `{"channel":"left","speed":0.5,"sampleRate":16000,"audio":false,"saveClip":true}`。声道可选 original、left、right、mix。0.5–1.5 倍变速及 8–48 kHz 重采样依赖 FFmpeg，普通声道读取无需它。输入窗口 50–10000 ms，分别检查源时间与 `outputMs`。本地片段受临时缓存清理规则管理，`cache:"only"` 只取已保存且摘要匹配的片段。音频返回仍需宿主支持。
- `gp_backing` 默认检查。以关联的 WAV 和首拍锚点执行 `embed`，或用 `detach` 拆除内嵌轨。保留其他位置引用的资产。原生谱上限 16 MiB，大录音保持外置。不会根据谱内原始路径访问磁盘。
- `gp_structure` 按操作后的坐标顺序执行。例如 `operations:[{"op":"insertBars","bar":2},{"op":"addTrack","instrument":"bass"},{"op":"setTempo","bar":2,"bpm":90}]`。用 `gp_instruments` 查询 128 个 GM 程序及鼓组。实机标志只证明对应测试片段有声。检查 `mapping`、`losses` 和 `referenceImpact`。删除有内容的小节或轨道必须明确 `allowContentLoss:true`。时间线改变时须选择允许的 `referencePolicy`，可按谱速重建或先解除关联。非线性结构、未知自动化和复杂分谱轨道变更会被拒绝。
- `gp_structure`、`gp_backing` 和 `gp_compact` 默认预演，保存时显式指定 `dryRun:false` 和摘要。`gp_compact` 可单独查看图统计，或带 `edits` 预演。也可用 `gp_patch` 加 `compact:true`。只对当前编译器生成、来源可验证的原生谱清除本次补丁或最近一次补丁新失去引用的定义。旧孤立节点、共享节点和历史版本均保留。原生音频、未知字段或不明来源会跳过压缩。关闭选项即可继续普通补丁。

## 原生谱局部编辑与审谱

同一谱表相邻小节的声部槽数可以不同。读取时仅在解码副本末尾补空槽，保留 V1–V4 的实际编号。原件、哈希和原生导出的乐谱不会写入这些补位。`gp_patch` 只能编辑已有的声部。

`gp_patch.stringCollisions` 对修改位置及其相邻延音做同弦重叠检查。`introduced`、`existing`、`resolved` 分别列出新增、原有和已消除的冲突，包含声部、弦品和小节内重叠的 tick 区间。每组最多列出 32 条，完整数量见 `counts`。警告不自动换弦，也不阻止另存。

`gp_history.recent[]` 的 `editable` 保持旧含义。`canRevise` 表示能否用原制谱数据重编，`canPatch` 表示可否继续局部修改。核验通过时可取 `sha256` 作为下一次的 `expectedSha256`。每页最多读取 32 MiB 谱面核对摘要，未核验的能力为 `null`，原因见 `capabilityReason`。

对 `.gp` 调用 `gp_inspect`，指定 `start`、`count`、`track` 和 `timing:true`。可核对声部、扫弦时长、泛音节点、按弦与理论发声音高、推弦控制点、击勾弦连接、左右手指法等。下例假定目标音确实位于一弦。真实操作建议带上读取结果中的 `sha256` 作为 `expectedSha256`。

```json
{"ref":"take.gp","dryRun":true,"edits":[{"op":"setHarmonic","track":1,"bar":1,"voice":1,"offsetTicks":0,"string":1,"type":"Pinch","harmonicFret":4}]}
```

`gp_patch` 按顺序执行，各编辑定位到修改后的当前状态。轨、小节、谱表、声部、拍序和弦号从 1 开始。选用 `beat` 或小节内的 `offsetTicks`，四分音符为 960 ticks。休止也占拍序，倚音位置不唯一时用拍序。写入时只复制被修改的引用路径，并回读核对其他声部。对照 `changedBars` 和 `changes` 后以 `dryRun:false` 另存。不会覆盖输入文件。

| 操作 | 主要参数 |
| --- | --- |
| `replaceNote` | 用 `string` 定位，修改 `fret`、`newString` 或按弦 `midi` |
| `replaceBeat`、`replaceRange` | 前者替换 `notes`，后者指定原 `count` 和新 `beats`，每拍附时值。空音符数组表示休止 |
| `setDuration` | `ticks`，或 `duration`、`dots`、`tuplet:[3,2]`。完成后声部总时值必须保持一致 |
| `setHarmonic`、`setBend` | `type`、`harmonicFret` 或 `points:[[0,0],[30,4],[60,0]]`，横轴 0–60，纵轴按四分之一音计。最多四点，中间两点须等高 |
| `setTechnique`、`setFingering` | `vibrato`、`slide` 位标志、`palmMute`、`hammer`、`tap`、`tremolo`、`wah` 等，左右手 `left`、`right` 可用 P/I/M/A/C |
| `setDynamic`、`setText`、`setBrush` | `dynamic`、`text` 或 `type:"BrushDown"` 和 `ticks` |
| `setAutomation` | 用 `position` 指定小节内比例，`Tempo` 为全谱整数 BPM，`Volume`、`Pan` 用 0–1，`Sound` 只能引用轨上已有音色 |

弦品编辑适用于有明确调弦的乐器。局部变调夹、嵌套连音和需重建整条延音关系的替换会受到限制。私有演奏标记可能无法被解析器识别。请用 GP8 检查排版与实际发声。

`gp_transcribe` 支持 `grid:"auto"`，对每个四分拍选择常规细分或三、五、六、七连音。每小节须包含整数个四分拍。可在单轨提供 `subdivisions:[{"bar":1,"beat":2,"division":5}]`。用事件 `strings` 按音高数组顺序锁定每个音的弦号。全局 `preference` 支持 `performanceFaithful`、默认 `balanced` 和 `easyToPlay`。负 `originMs` 可把首小节起点放在录音开始前，弱起前用休止补齐。

`gp_playability` 结合音符间隔、休止和弦长估算换把距离，同音替代仅供复核。`gp_audio_compare` 使用与 A/B 相同的 `left`、`right`，单次 100–30000 ms。可附 `ref` 与 `startBar` 或 `scoreStartMs` 映射到小节。曲线为相对毫秒、估计 Hz 和置信度。多个声源混合、泛音突出或静音时可能返回空值，不自动改音。

`gp_audit` 可带 `track`、`startBar`、`endBar`、`compareTo`、`renderFile` 和 `evidence`。两版的署名、布局、音色和其他轨道会进行比较。`renderFile` 用已发布的完整 WAV 文件名，核对音频与谱面哈希。`evidence` 接收两个 WAV 窗口，比较的是这两个窗口，需先确定时间对齐。缺少依据的项目列在 `unchecked` 中。

## 多区间试听与异步导出

带外置或内嵌录音的谱可按谱面速度试听。普通反复用 `startBar` 和 `occurrence` 指定遍次，或直接指定 `playbackBar`。位置从 1 开始。`gp_audition` 和 `gp_variation_test` 只支持 `timeBasis:"score"`。返回片段含谱面起点、时长及参考窗。锚点之间按拍长插值，范围外标为未知。试听副本不会混入或拉伸原录音。嵌套反复、不同结尾、跳转、渐速和自由拍等无法可靠展开时会返回原因。

带录音的谱使用独立的片段缓存，跳过整曲缓存，每次根据当前谱重新读取同步点。比较排名只接受等长候选和已手动对齐的参考 WAV。以上剥离录音的处理只用于片段试听。

`gp_audition` 可传 `ranges:[{"startBar":1,"count":1},{"startBar":5,"count":2}]`，优先于顶层起止参数。最多 8 段、4 个版本、16 种组合。结果先按区间再按版本排序，每段只和该段第一版比较。每段最长 10 秒，内嵌音频合计最长 40 秒。原生合并导出的上下文与间隔合计不超过 180 秒、24 轨。

`gp_variation_test` 可直接试验内存中的演奏技法或混音修改，不生成谱面版本。省略编辑的条目为原谱。可用 `references` 为每个区间指定一个对齐的 WAV 窗口，按音高绝对偏差的中位数排序。音高依据不足的版本不参与排序。示例只做预检。

```json
{"ref":"take.gp","variants":[{"name":"原版"},{"name":"较弱","edits":[{"op":"setDynamic","track":1,"bar":1,"beat":1,"dynamic":"MP"}]}],"startBar":1,"count":1,"dryRun":true}
```

长任务用 `gp_render_start` 提交 `gp_render` 的参数。用 `jobId` 调用 `gp_render_status`、`gp_render_result` 或 `gp_render_cancel`。取消可能需要等 GP8 完成安全收尾。不同请求共享桌面互斥锁。默认假设用户没有操作电脑。可以按需设置 `desktopMode` 为 `nonIntrusive`、`interactive` 或 `offline`，也可用环境变量 `GP8_DESKTOP`。离线策略禁止新启动，仍允许读缓存。

遇到错误，先看 `code`、`stage`、`actualFormat`、`attempts` 和 `retained`。用 `gp_recover` 的 `inspect` 或 `collect_diagnostics` 查看任务。只有同一个服务会话确认归属、临时谱未改、进程和受支持的对话框均匹配时，才可尝试 `resume`、`retry_format`、`cancel_export` 或 `close_clean_copy`。批量试听中断后只能安全取消再重做。重连会丢失内存中的操作权限，未知窗口留给用户处理。

## 对齐现场演奏的节奏

把测得的速度变化交给 `gp_transcribe`。示例中的测试和弦在第 2 小节前 250 毫秒扫下，变速后再延续一拍，延音处不会重复扫弦。

```json
{
  "input": {
    "title": "Timing check", "bpm": 120, "bars": 3,
    "tempoMap": [{"bar": 2, "bpm": 96}, {"bar": 3, "bpm": 108}],
    "tracks": [{"name": "Guitar", "events": [
      {"startMs": 1750, "endMs": 2625, "pitches": [64, 59],
       "brush": {"direction": "down", "ticks": 60}}
    ]}]
  },
  "dryRun": true
}
```

- `bpm` 设置首小节的速度。`tempoMap` 按小节号严格递增，最早从第 2 小节开始，速度以四分音符为单位，支持 20–300 的整数。末尾留白请指定 `bars`。转写按每段速度换算起止和误差，小节边界保留完整精度。`qa.stepMs` 表示首段网格时长。
- `gp_build` 在 `score` 内使用相同的速度表。`gp_revise` 省略速度表时会沿用原表，传入新数组会替换原表，传 `[]` 清空。使用速度表时请勿在小节里另写变速指令。
- 和弦事件可用 `brush.direction` 指定 `down` 下扫或 `up` 上扫。每四分音符 960 ticks，扫弦时长须短于首次发音所在的记谱时值。指法搜索优先考虑相邻弦，仍需跳弦时会提示复核。用 alphaTex 制谱时，在和弦后加 `{bd 60}` 或 `{bu 60}`。
- 给 `gp_inspect` 传入 `{"ref":"take.gp","start":2,"count":1,"timing":true}` 可核对小节和每拍起止时间。与录音比较时加上 `originMs`。这里按线性时间计算，不含效果器尾音。需要定位反复段落的某一遍时，请用 `gp_reference`。`gp_compare` 也会检查扫弦方向、时长和摇把曲线的变化。

## 署名与 GP8 页眉

先给 `gp_tags` 只传 `ref`，查看现有的 `fields`、已明确设置的 `header` 和警告。用已有 GP 文件预检以下排版。

```json
{
  "ref": "take.gp",
  "fields": {"title": "Soundcheck", "music": "A", "artist": "B", "tabber": "C"},
  "header": {
    "artist": {"text": "改编 · %ARTIST%", "align": "center", "visible": true},
    "music": {"text": "作曲 · %MUSIC%", "align": "left"},
    "tabber": {"text": "制谱 · %TABBER%", "align": "right"}
  },
  "dryRun": true
}
```

还可修改 `subtitle`、`album`、`words`、`wordsAndMusic`、`copyright`、`instructions`、`notices` 以及 `track1`、`track2` 等轨名。页眉支持曲名、副标题、艺术家、专辑、作曲、作词、词曲和制谱行，可分别设置文字、对齐方式和显隐。模板编辑需要可识别的 GP8 BinaryStylesheet，保留其余设置。最终显示请在 GP8 中核对。建议先改完小节再使用 `gp_tags` 或 `gp_mix`，这两类副本无法用 `gp_revise` 逐小节重建。

## 快速复听与 A/B 对比

升级后重连 MCP 并确认 `gp_status` 返回 2.1.0。已保存版本可用 UUID，输入目录中的谱子用文件名。下面的参数传给 `gp_audition`。

```json
{"refs":["a.gp","b.gp"],"startBar":11,"count":2,"mode":"gp8"}
```

- 改音符和检查节奏时用默认的 `preview`。核对原生音色时用 `gp8`。可加 `"track":1` 独奏第一轨。客户端按输入顺序收到 1–4 段音频，每段最长 10 秒。`audio:false` 只返回数据。结果里 `cacheHits` 是命中的版本数，`nativeExports` 是本次实际导出次数。
- 先查整曲和能覆盖所选小节的片段，再查带上下文的临时谱。只改别处的小节时也能复用相同片段。未命中的版本在临时谱中使用独立轨道，中间隔两秒。每段默认前置一小节并尽量多带后一小节，只返回选中部分。`preRollBars` 可设 0–4。上下文过短会影响延音和效果器尾音。
- 适用范围为线性或普通反复 .gp、单谱表轨道、小节线处的四分音符速度变化、最多 16 轨且合并后最多 24 轨，多个版本的总线效果需相同。带复杂反复、复杂速度曲线或不同总线效果的版本，分别调用 `gp_render` 导出整曲，再用 `gp_listen` 按时间切片。定稿也建议按此流程核对。GP8 按谱面播放设置导出，`nativeRse:null` 表示没有独立确认每轨使用的引擎。
- `gp_render` 和 `gp_audition` 默认 `cache:"reuse"`。可用 `cache:"only"` 禁止重新渲染，或用 `cache:"refresh"` 强制重做本次请求。缓存指向 `output/` 中的 WAV，命中前核对 SHA-256。更换音源或全局设置后可更新 `GP8_CACHE_EPOCH`。缓存不会自动删除历史 WAV。预检 `dryRun:true` 不启动 GP8，也不落盘音频。
- 只有实际需要原生导出时才需先保存并关闭 GP8。服务在本机用临时副本操作 GP8 导出窗口，遇到已有实例时停止，不会关闭已有窗口。不录制系统声音。离线预览和命中缓存时可保持 GP8 打开。
- 默认假设用户放开键鼠，不等待空闲，也不会锁住键鼠。GP8 打开时可能取得焦点。MCP 核实临时谱、进程、窗口和对话框，读取到 WAV 后才允许提交。需要等待空闲时选 `nonIntrusive`，可用 `GP8_IDLE_WAIT_MS` 限制等待时间。
- 原生预检返回 `wouldLaunch:true` 表示本次请求需要桌面导出。可通过 `desktop.installed` 和 `desktop.running` 检查安装和运行情况。运行状态为 `null` 表示无法确定。命中缓存或仅查询缓存时跳过进程检查。

用 `gp_ab_compare` 对照参考 WAV 和渲染结果。把右侧文件名替换为实际的输出文件名。用 `gp_audition` 的 `clips[].file` 和 `startMs` 可直接定位缓存片段，`scoreStartMs` 是原谱时间。

```json
{"left":{"folder":"inbox","file":"reference.wav","startMs":23912},"right":{"file":"00000000-0000-4000-8000-000000000000.gp8.wav","startMs":0},"durationMs":4000}
```

保留原始音量，不自动拉伸或对齐。电平差和时间差按后者减前者计算，能量突增候选在 80 毫秒内匹配，分辨率为 10 毫秒。请结合听感判断节奏，不能把每个候选都视为音符起点。

## 按谱清理试听缓存

先暂停渲染，确保使用与服务相同的 `GP8_HOME` 和渲染环境。第一条命令列出预计清理的文件和字节数。核对后用第二条命令重新校验并清理。可同时传入多个输入目录里的 .gp 文件名或输出 UUID。

```sh
npm run cache -- take.gp
npm run cache -- --apply take.gp
```

工具会保留谱子、版本记录、输入录音、其他版本仍引用的片段和失去索引的 WAV。内容完全相同的谱子需要一起指定才能清理其共享缓存。切换渲染环境或更改缓存版本后，原有的缓存可能无法匹配。遇到索引损坏或文件被改动时可能中止清理。指定谱面手动清理仍只在本机命令行提供。

## 鼓轨与试听

1. 在 `gp_build` 的单小节示例中加入鼓轨 `{"type":"percussion","name":"Kit","bars":[":4 (36 38 42) r r r"]}`，第一拍同时敲响底鼓、军鼓和闭镲。使用 alphaTab 鼓件编号，省略调弦、变调夹和音色编号。用 `gp_inspect` 核对 `midi` 和 `articulation`，用 `gp_revise` 修改小节。
2. 给 `gp_mix` 传入 `{"ref":"band.gp"}`，可读取音源名称、路径、自动化引用、音量、声像和 `sounds[].effects`。加上 `"edits":[{"track":1,"volume":11.75,"pan":6.5}]` 即可另存副本。含 16 个参数的 E56 通道条支持 0–16 的小数值，声像 8 居中。离线预览可能会将小数取整，也听不到 RSE。
3. 给 `gp_render` 传入 `{"ref":"band.gp","mode":"preview"}`，试听修改后的版本时将 ref 换成新 ID。可选的 `track` 从 1 开始，指定后单独试听该轨，忽略原有静音和独奏标记。结果包含文件路径、时长、线性峰值、削波样本数、静音标记和 SHA-256。两个工具均可用 `dryRun:true` 验证而不写文件。

试听使用 alphaTab 和随包提供的 Sonivox SF2，输出 44.1 kHz 双声道 PCM16，缓存未命中时在 `output/` 下生成独立的 WAV。最长 600 秒，仍受工作进程超时限制。试听不包含 GP8 RSE 效果和伴奏音频，如需核对原生音色，可使用桌面导出。

要调整已有的 RSE 参数，请先读取效果链。假设第一轨第一种音色的第一个效果器是 `E37_WahBaby`，且只有一个归一化参数，可用 `{"ref":"band.gp","edits":[{"track":1,"effects":[{"sound":1,"effect":1,"id":"E37_WahBaby","parameters":[0.5]}]}],"dryRun":true}` 预检。轨道、音色和效果器均从 1 开始编号。ID 和参数个数须与原效果器匹配，传入完整参数数组，原值与新值均须在 0–1 之间。保留效果链顺序和自动化。纯 MIDI 音色没有可调的 RSE 效果链。

## 试听 GP8 原生导出

GP8 导出到独立临时任务目录时，资源管理器可能短暂弹出。控制器只尝试关闭保存前不存在、路径完全匹配、已核实为单标签的独立窗口。已有窗口、多标签页、多个候选或识别超时均跳过。在 `nonIntrusive` 和 `interactive` 下，检测到期间有用户输入也跳过。无需常驻程序，不改变 GP8 的勾选项。可在 `gp_status.desktop.closeExportFolder` 查看开关，在本次桌面导出的 `controller.exportFolder` 查看结果。`closed` 表示已确认关闭，其他状态不保证已关窗。关窗失败不影响 WAV 校验和返回。

1. 在 Windows 上将可信乐谱放入 `inbox/band.gp`。首次导出前请保存工作并关闭 GP8，推荐使用 PowerShell 7。
2. 调用 `gp_render`，传入 `{"ref":"band.gp","mode":"gp8"}`。缓存未命中时，工具会用 GP8 打开临时副本并操作导出窗口。请保持桌面解锁，避免遮挡窗口。建议将客户端超时设为 120 秒。`gp_render` 的桌面模式只支持整首 .gp 乐谱。`dryRun:true` 仅检查乐谱和 GP8 程序，不打开窗口。
3. 从返回路径中取出文件名，调用 `gp_listen`，例如 `{"file":"<uuid>.gp8.wav","startMs":2000,"durationMs":4000}`。也可传入离线试听的文件名，或用 `{"folder":"inbox","file":"take.wav"}` 读取自己的录音。

`gp_listen` 默认首次发送 PCM16 音频，每次都返回测量结果。普通 RIFF WAV 最大支持 4 GiB，每次截取 50–10,000 毫秒，默认 4 秒。直接返回的 PCM 数据上限为 2,205,000 字节。超出时可缩短片段，或设置 `"audio": false` 和 `"saveClip": true` 将片段保存在本地。原生导出和完整缓存校验另有 128 MiB 的限制。

桌面导出为实验功能，已在简体中文版 GP8 实测，也支持识别英文菜单。界面变化或焦点切换可能导致导出中断。重试前请关闭选区导出、分轨导出、倒计时和节拍器。

GP8 可能禁用纯 MIDI 谱的音频菜单，也可能在 MIDI 和 RSE 混合导出时漏掉 MIDI 轨。当每轨的音频引擎标记都明确为 MIDI 或 RSE 时，控制器仅在临时副本中把 MIDI 轨切到 RSE，保留已有 RSE 轨、静音和独奏设置。返回 `rseCopy` 和 `renderInputSha256`，源文件保持不变。旧的 GP8 原生缓存可能缺轨，新策略使用独立缓存键。旧文件保留，首次请求可能需要重渲染。`nativeRse: null` 表示工具没有独立确认音源。导出失败会直接报错，不会切换到 SF2。

## 音频转写与使用边界

1. 通过支持音频的客户端把录音交给模型。需要用波形复核时间时，再将 WAV 放入 `inbox/`。服务本身没有内置模型或音频上传接口。
2. 调用 `gp_transcribe`，在 `input` 内传入 `title`、`bpm` 和 `tracks`。每轨包含 `name` 和按时间排序的 `events`。每个事件使用绝对毫秒数 `startMs`、`endMs`、实际发声的 MIDI 音高数组 `pitches` 和可选置信度 `confidence`（0–1）。同起止的音合并为和弦，其他重叠声部拆轨。没有事件的空档按休止处理。
3. 用 `originMs` 指定首小节第一拍，`grid` 选 8、16、32、64 或 `"auto"`。先设 `dryRun: true`，检查 `qa.review`、`reviewCount` 和 `maxErrorMs`。列表最多显示前 40 个待复核事件。保存前请对照录音确认不确定的音高。

- `gp_build` 和 `gp_transcribe` 最多支持 8 轨、512 小节，每轨单声部，全曲固定拍号，可在小节线处变速。保存后可用 `gp_write_voice` 增加声部。转写每轨最多 4096 个事件。指法算法只搜索有限候选，实际可演奏性仍需乐手判断。
- 调弦从一弦开始。转写使用夹变调夹前的空弦 MIDI 值，制谱使用音名数组，纯五线谱可填 `[]`。小节开头显式写时值，弦品用 `品号.弦号`，延音重复同一品弦并加 `{t}`。轨号和小节号从 1 开始，每四分音符 960 ticks。
- 可读取 16 MiB 以内的 GP、GP3–5、GPX、未压缩 MusicXML 和 alphaTex。已有 GP 文件可检查、修改元数据和调整兼容的混音参数。原生 .gp 可用 `gp_patch` 局部编辑。`gp_revise` 仍要求可编辑的制谱或转写版本。复杂效果可能无法完整解析。
- WAV 支持 PCM 16/24/32 位和 float32，分段读取普通 RIFF WAV 最大 4 GiB。原生导出和整份缓存验证仍受 128 MiB 限制。默认分析 30 秒，单次最多 120 秒，分辨率 10 ms。噪声和打击乐也可能造成能量突增。
- 保存时产生 GP 和 JSON，编译的乐谱另有 alphaTex 文件。JSON 可能含原始时间戳，请妥善保管。服务会校验已保存 GP 的哈希值，手工编辑时请换名另存到输入目录。
- 适合在本地处理可信文件。客户端可能将工具结果交给模型提供商。常规任务预算 45 秒，桌面任务执行预算 190 秒，另留安全收尾时间。长任务建议使用异步工具。桌面状态 `sent_unconfirmed` 表示已发出请求，但未确认对应文件窗口。

## 开发与署名

GP8 开启“导出完成后打开目录”时，可在空闲桌面运行 `npm run test:gp8 -- --rse --sync --batch --four --check-folder 1`，验证参考脉冲隔离、批量试听和关窗。若系统没有弹出独立窗口，省略 `--check-folder` 可单独验收音频。

运行 `npm run bench:audio` 做六次校准试听，对比每次全量回传、默认去重和分档回传。若另有已安装依赖的 2.0 仓库，可用 `npm run bench:audio -- --baseline ../path-to-2.0` 跨版本对照。检查项目包括音高、起音、保存的 PCM 和实际 Base64 附件大小。

运行 `npm test` 执行单元和 stdio 集成测试。Windows 下运行 `npm run doctor -- --launch` 可保存并打开一份静音谱。实际回放和模型听辨准确率需要另外评估。

主动运行 `npm run test:gp8 -- 1 --cancel --batch --long` 可在 Windows 测试临时谱、原生导出、取消、批量、缓存和关闭。用 `npm run test:gp8 -- 1 --from=MP3` 测试格式切换，也支持 FLAC 或 WAV。请先保存并关闭 GP8，预留无人操作的桌面。测试使用独立工作目录，异常时保留现场。

项目保留上游 MIT 许可与版权声明，SVG 渲染部分改编自 [score-artifacts.ts](https://github.com/sgabenov/gpt-plugin-guitarpro-tab-composer/blob/4eef5c02749fbf69f5fe35e15015e79c7acf1f84/src/score-artifacts.ts)。使用 [alphaTab](https://github.com/CoderLine/alphaTab)、[MCP TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk) 和 [Zod](https://github.com/colinhacks/zod)，各依赖沿用各自许可证。本项目独立维护，与 Arobas Music 和 OpenAI 无官方关联。
