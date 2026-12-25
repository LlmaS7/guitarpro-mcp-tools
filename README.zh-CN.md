# Guitar Pro MCP Tools

[English](README.md) · [简体中文](README.zh-CN.md) · [MIT](LICENSE)

> **Upstream · 上游项目**  [sgabenov/gpt-plugin-guitarpro-tab-composer](https://github.com/sgabenov/gpt-plugin-guitarpro-tab-composer) · [4eef5c0](https://github.com/sgabenov/gpt-plugin-guitarpro-tab-composer/tree/4eef5c02749fbf69f5fe35e15015e79c7acf1f84)
>
> **GPT-6.3 Astra** carried out this rewrite in full, including implementation, testing and documentation. Designed for GPT-6.3 Astra and other models that can analyze audio through their host application.
>
> 本项目的重构、实现、测试与文档全部由 **GPT-6.3 Astra** 完成。针对 GPT-6.3 Astra 及其他能通过宿主应用分析音频的模型设计。

> [!IMPORTANT]
> **Music generation · 音乐生成限制 | 2026-12-15 18:23 (UTC+8)**
>
> In our tests, GPT-6.3 Astra declined to compose original music but could arrange public-domain scores. We could not confirm whether this restriction applies at the model level across all clients.
>
> 在本项目的测试中，GPT-6.3 Astra 拒绝创作原创音乐，但可以改编公版乐谱。尚无法确认这是否是模型层面的统一限制，或是否适用于所有客户端。

这是一个在本机运行的 MCP 服务。你可以把现有记谱或带时间戳的音符交给它，导出 Guitar Pro 乐谱，再按小节检查和修订。每次保存都会生成新的版本 ID 和文件。

**音频由谁来听？** 宿主应用把录音交给模型，模型判断音高和起止时间。MCP 负责分配弦品、衡量节拍偏差、导出和回读。可选的 WAV 分析工具能找出能量突增的位置，帮助核对起音，但无法从波形中识别音高。纯文本 MCP 客户端也可以使用记谱工具。

## 快速开始

请安装 Node.js 22+ 和 Python 3.11+，并确保命令行能找到它们。Python 只用标准库。读写谱面无需安装 Guitar Pro。直接打开桌面程序需要 Windows 和本机安装的 Guitar Pro 8。

```sh
git clone https://github.com/LlmaS7/guitarpro-mcp-tools.git
cd guitarpro-mcp-tools
npm ci
npm run doctor
```

自检会启动一个本地 stdio 客户端，列出 15 个工具，并在内存中导出、回读一个全休止小节。无需 HTTP 端口、API 密钥或在线模型。

**接入客户端。** 在仓库目录运行下列命令之一，将打印出的条目合并到客户端配置中。已有 `guitarpro` 条目时请替换旧条目，避免重复注册。重启客户端后，调用 `gp_status` 查看输入和输出目录。

| 客户端配置格式 | 命令 |
| --- | --- |
| 含 `mcpServers` 的 JSON | `npm run --silent config` |
| 含 `mcp_servers` 的 TOML | `npm run --silent config -- --toml` |

两个命令只打印配置，不改动你的文件。配置使用绝对路径，移动仓库后请重新生成。可以在生成前设置以下环境变量，脚本会将它们写入打印出的条目。

| 环境变量 | 用途 |
| --- | --- |
| `GP8_HOME` | 数据目录的绝对路径，包含 `inbox/` 和 `output/`。默认使用仓库根目录。 |
| `GP8_EXE` | GuitarPro.exe 完整路径。未设置时检查 Program Files 和 Windows 文件关联。 |
| `GP8_PYTHON` | Python 可执行文件。Windows 默认用 `python`，其他平台用 `python3`。 |
| `GP8_PWSH` | 可选的 PowerShell 完整路径。先查找已安装的 PowerShell 7 和 PATH 中的 `pwsh.exe`，最后尝试 Windows PowerShell。 |
| `GP8_CACHE_EPOCH` | 更改这个值可让 GP8 的历史缓存失效。例如在更换音色库后设置新值并重连。 |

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
| `gp_status` | 检查目录、Python 和桌面程序。 |
| `gp_inspect` | 读取谱面概览或最多 16 小节的节拍与音符细节，可附毫秒时间。 |
| `gp_render` | 整曲 WAV，默认复用经校验的结果。支持离线预览和 GP8 桌面导出。 |
| `gp_listen` | 从已有 WAV 按毫秒取一段 PCM16 音频。 |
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
- 给 `gp_inspect` 传入 `{"ref":"take.gp","start":2,"count":1,"timing":true}` 可核对小节和每拍起止时间。与录音比较时加上 `originMs`。时间按 `gp_audition` 的线性播放规则计算，不含效果器尾音。`gp_compare` 也会检查扫弦方向、时长和摇把曲线的变化。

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

升级后重连 MCP 并确认 `gp_status` 返回 1.4.0。已保存版本可用 UUID，输入目录中的谱子用文件名。下面的参数传给 `gp_audition`。

```json
{"refs":["a.gp","b.gp"],"startBar":11,"count":2,"mode":"gp8"}
```

- 改音符和检查节奏时用默认的 `preview`。核对原生音色时用 `gp8`。可加 `"track":1` 独奏第一轨。客户端按输入顺序收到 1–4 段音频，每段最长 10 秒。`audio:false` 只返回数据。结果里 `cacheHits` 是命中的版本数，`nativeExports` 是本次实际导出次数。
- 先查整曲和能覆盖所选小节的片段，再查带上下文的临时谱。只改别处的小节时也能复用相同片段。未命中的版本在临时谱中使用独立轨道，中间隔两秒。每段默认前置一小节并尽量多带后一小节，只返回选中部分。`preRollBars` 可设 0–4。上下文过短会影响延音和效果器尾音。
- 适用范围为线性 .gp、单谱表轨道、小节线处的四分音符速度变化、最多 16 轨且合并后最多 24 轨，多个版本的总线效果需相同。带反复、复杂速度曲线、外部音频或不同总线效果的版本，分别调用 `gp_render` 导出整曲，再用 `gp_listen` 按时间切片。定稿也建议按此流程核对。GP8 按谱面播放设置导出，`nativeRse:null` 表示没有独立确认每轨使用的引擎。
- `gp_render` 和 `gp_audition` 默认 `cache:"reuse"`。可用 `cache:"only"` 禁止重新渲染，或用 `cache:"refresh"` 强制重做本次请求。缓存指向 `output/` 中的 WAV，命中前核对 SHA-256。更换音源或全局设置后可更新 `GP8_CACHE_EPOCH`。缓存不会自动删除历史 WAV。预检 `dryRun:true` 不启动 GP8，也不落盘音频。
- 只有实际需要原生导出时才需先保存并关闭 GP8。服务在本机用临时副本操作 GP8 导出窗口，遇到已有实例时停止，不会关闭已有窗口。不录制系统声音。离线预览和命中缓存时可保持 GP8 打开。
- 桌面导出会等键鼠空闲 1.2 秒，持续有输入约 5 秒则取消。GP8 启动时可能取得焦点，请在导出期间暂停打字。工具会核对谱窗、对话框和临时谱，发现异常就中止。如有窗口保留，请先检查再重试。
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

工具会保留谱子、版本记录、输入录音、其他版本仍引用的片段和失去索引的 WAV。内容完全相同的谱子需要一起指定才能清理其共享缓存。切换渲染环境或更改缓存版本后，原有的缓存可能无法匹配。遇到索引损坏或文件被改动时可能中止清理。清理功能只在本机命令行提供。

## 鼓轨与试听

1. 在 `gp_build` 的单小节示例中加入鼓轨 `{"type":"percussion","name":"Kit","bars":[":4 (36 38 42) r r r"]}`，第一拍同时敲响底鼓、军鼓和闭镲。使用 alphaTab 鼓件编号，省略调弦、变调夹和音色编号。用 `gp_inspect` 核对 `midi` 和 `articulation`，用 `gp_revise` 修改小节。
2. 给 `gp_mix` 传入 `{"ref":"band.gp"}`，可读取音源名称、路径、自动化引用、音量、声像和 `sounds[].effects`。加上 `"edits":[{"track":1,"volume":11.75,"pan":6.5}]` 即可另存副本。含 16 个参数的 E56 通道条支持 0–16 的小数值，声像 8 居中。离线预览可能会将小数取整，也听不到 RSE。
3. 给 `gp_render` 传入 `{"ref":"band.gp","mode":"preview"}`，试听修改后的版本时将 ref 换成新 ID。可选的 `track` 从 1 开始，指定后单独试听该轨，忽略原有静音和独奏标记。结果包含文件路径、时长、线性峰值、削波样本数、静音标记和 SHA-256。两个工具均可用 `dryRun:true` 验证而不写文件。

试听使用 alphaTab 和随包提供的 Sonivox SF2，输出 44.1 kHz 双声道 PCM16，缓存未命中时在 `output/` 下生成独立的 WAV。最长 600 秒，仍受工作进程超时限制。试听不包含 GP8 RSE 效果和伴奏音频，如需核对原生音色，可使用桌面导出。

要调整已有的 RSE 参数，请先读取效果链。假设第一轨第一种音色的第一个效果器是 `E37_WahBaby`，且只有一个归一化参数，可用 `{"ref":"band.gp","edits":[{"track":1,"effects":[{"sound":1,"effect":1,"id":"E37_WahBaby","parameters":[0.5]}]}],"dryRun":true}` 预检。轨道、音色和效果器均从 1 开始编号。ID 和参数个数须与原效果器匹配，传入完整参数数组，原值与新值均须在 0–1 之间。保留效果链顺序和自动化。纯 MIDI 音色没有可调的 RSE 效果链。

## 试听 GP8 原生导出

1. 在 Windows 上将可信乐谱放入 `inbox/band.gp`。首次导出前请保存工作并关闭 GP8，推荐使用 PowerShell 7。
2. 调用 `gp_render`，传入 `{"ref":"band.gp","mode":"gp8"}`。缓存未命中时，工具会用 GP8 打开临时副本并操作导出窗口。请保持桌面解锁，避免遮挡窗口。建议将客户端超时设为 120 秒。`gp_render` 的桌面模式只支持整首 .gp 乐谱。`dryRun:true` 仅检查乐谱和 GP8 程序，不打开窗口。
3. 从返回路径中取出文件名，调用 `gp_listen`，例如 `{"file":"<uuid>.gp8.wav","startMs":2000,"durationMs":4000}`。也可传入离线试听的文件名，或用 `{"folder":"inbox","file":"take.wav"}` 读取自己的录音。

选中的音频会以 PCM16 连同测量结果发送给宿主，请使用支持音频的客户端。默认截取 4 秒，每次可取 50–10000 毫秒，PCM 数据上限为 2,205,000 字节。高采样率录音请缩短片段。输入 WAV 最大为 128 MiB。

桌面导出为实验功能，已在简体中文版 GP8 实测，也支持识别英文菜单。界面变化或焦点切换可能导致导出中断。重试前请关闭选区导出、分轨导出、倒计时和节拍器。实际音色取决于乐谱的 RSE 或 MIDI 设置。`nativeRse: null` 表示工具没有独立确认音源。导出失败会直接报错，不会切换到 SF2。

## 音频转写与使用边界

1. 通过支持音频的客户端把录音交给模型。需要用波形复核时间时，再将 WAV 放入 `inbox/`。服务本身没有内置模型或音频上传接口。
2. 调用 `gp_transcribe`，在 `input` 内传入 `title`、`bpm` 和 `tracks`。每轨包含 `name` 和按时间排序的 `events`。每个事件使用绝对毫秒数 `startMs`、`endMs`、实际发声的 MIDI 音高数组 `pitches` 和可选置信度 `confidence`（0–1）。同起止的音合并为和弦，其他重叠声部拆轨。没有事件的空档按休止处理。
3. 用 `originMs` 指定首小节第一拍，`grid` 选 8、16 或 32。先设 `dryRun: true`，检查 `qa.review`、`reviewCount` 和 `maxErrorMs`。列表最多显示前 40 个待复核事件。保存前请对照录音确认不确定的音高。

- 制谱和转写最多支持 8 轨、512 小节，每轨单声部，全曲固定拍号，可在小节线处变速。转写每轨最多 4096 个事件。指法算法只搜索有限候选，实际可演奏性仍需乐手判断。
- 调弦从一弦开始。转写使用夹变调夹前的空弦 MIDI 值，制谱使用音名数组，纯五线谱可填 `[]`。小节开头显式写时值，弦品用 `品号.弦号`，延音重复同一品弦并加 `{t}`。轨号和小节号从 1 开始，每四分音符 960 ticks。
- 可读取 16 MiB 以内的 GP、GP3–5、GPX、未压缩 MusicXML 和 alphaTex。已有 GP 文件可检查、修改元数据和调整兼容的混音参数。逐小节修订仅支持本服务制谱、转写及其可编辑的后续版本。复杂效果可能无法完整解析。
- WAV 支持 PCM 16/24/32 位和 float32，最大 128 MiB。默认分析 30 秒，单次最多 120 秒，分辨率 10 ms。噪声和打击乐也可能造成能量突增。
- 保存时产生 GP 和 JSON，编译的乐谱另有 alphaTex 文件。JSON 可能含原始时间戳，请妥善保管。服务会校验已保存 GP 的哈希值，手工编辑时请换名另存到输入目录。
- 适合在本地处理可信文件。客户端可能将工具结果交给模型提供商。常规请求限时 30 秒，GP8 模式限时 115 秒。桌面状态 `sent_unconfirmed` 表示已发出请求，但未确认对应文件窗口。

## 开发与署名

运行 `npm test` 执行单元和 stdio 集成测试。Windows 下运行 `npm run doctor -- --launch` 可保存并打开一份静音谱。实际回放和模型听辨准确率需要另外评估。

项目保留上游 MIT 许可与版权声明，SVG 渲染部分改编自 [score-artifacts.ts](https://github.com/sgabenov/gpt-plugin-guitarpro-tab-composer/blob/4eef5c02749fbf69f5fe35e15015e79c7acf1f84/src/score-artifacts.ts)。使用 [alphaTab](https://github.com/CoderLine/alphaTab)、[MCP TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk) 和 [Zod](https://github.com/colinhacks/zod)，各依赖沿用各自许可证。本项目独立维护，与 Arobas Music 和 OpenAI 无官方关联。
