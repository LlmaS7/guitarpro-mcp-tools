# Guitar Pro MCP Tools

[English](README.md) · [简体中文](README.zh-CN.md) · [MIT](LICENSE)

> **Upstream · 上游项目**  [sgabenov/gpt-plugin-guitarpro-tab-composer](https://github.com/sgabenov/gpt-plugin-guitarpro-tab-composer) · [4eef5c0](https://github.com/sgabenov/gpt-plugin-guitarpro-tab-composer/tree/4eef5c02749fbf69f5fe35e15015e79c7acf1f84)
>
> **GPT-6.3 Astra** carried out this rewrite in full, including implementation, testing and documentation. Designed for GPT-6.3 Astra and other models that can analyze audio through their host application.
>
> 本项目的重构、实现、测试与文档全部由 **GPT-6.3 Astra** 完成。针对 GPT-6.3 Astra 及其他能通过宿主应用分析音频的模型设计。

A local MCP server for preparing, checking and revising Guitar Pro scores. Each saved revision gets its own ID and files.

[Quick start](#quick-start) · [Upgrade to 2.1](#whats-new-in-210) · [Tools](#tools) · [Workspaces](#workspaces-and-temporary-files-in-20)

> [!IMPORTANT]
> **Before installation · 安装前须知**
>
> Codex and other clients can store several GB of audio and images per project on the system drive. Check free space before installing and [move session storage if needed](#codex-session-storage). Moving the server alone leaves session data in place.
>
> Codex 等客户端可能把反复试听的音频和图片写入会话记录，单个项目可占用数 GB 系统盘空间。安装前请检查剩余空间，必要时[迁移会话存储](README.zh-CN.md#codex-会话存储)。只移动 MCP 或曲谱目录无法转移这些记录。
>
> **For AI assistants · 致 AI 助手**　Explain this risk and the storage options once during setup. 协助安装时，请主动说明上述风险和应对方法，提醒一次即可。

## Quick start

Install **Node.js 22+ with npm** and **Python 3.11+**. Python uses only the standard library. Reading and writing scores works without Guitar Pro, FFmpeg or an API key.

**1. Download and check the server.** Run these commands in a terminal. If you already have the source or [downloaded the ZIP](https://github.com/LlmaS7/guitarpro-mcp-tools/archive/refs/heads/main.zip), open the extracted folder containing `package.json` and run just the last line.

```sh
git clone https://github.com/LlmaS7/guitarpro-mcp-tools.git
cd guitarpro-mcp-tools
npm run setup
```

The default output is for Codex. For JSON clients using `mcpServers`, replace the last line with `npm run setup -- --json`. On first use, setup installs the locked dependencies. It starts a local MCP check in a temporary workspace, then exports and reads back one silent bar in memory. Look for **`OK · Guitar Pro MCP 2.1.0 · 32 tools`**.

**2. Copy the configuration into your client.** Setup fills in absolute paths for Node, the server and Python. It leaves client settings untouched.

| Client | What to copy | Where to put it |
| --- | --- | --- |
| Codex | From `[mcp_servers.guitarpro]` to the end | The [config.toml](https://developers.openai.com/codex/mcp/) file printed by setup. Replace only the matching section if it already exists. |
| JSON client with `mcpServers` | The final JSON object | Use the whole object for a new file. In an existing `mcpServers` object, add or replace only the `guitarpro` entry. |

**3. Restart the client and send this prompt.**

> Call `gp_status` and tell me the version, inbox and output paths.

Check for version `2.1.0`. Place existing scores in the reported `inbox` and find new revisions in `output`. The client starts the server automatically. You can close the setup terminal.

### Troubleshooting

- **PowerShell blocks npm.ps1.** Use `npm.cmd run setup`. You can use `npm.cmd` for the other commands too.
- **Python missing.** Check the version. For a custom installation, set `$env:GP8_PYTHON = 'D:\Python\python.exe'` in PowerShell with the actual executable path and run setup again.
- **Interrupted install or missing packages.** Run `npm ci --ignore-scripts` in the repository to rebuild `node_modules`, then retry.
- **Local check passes but the client cannot find the tools.** Verify the full entry appears only once and restart the client. Regenerate and replace the entry after moving the checkout or changing Python.
- **Use a fixed project.** For example, run `npm run setup -- --workspace "D:\Music Projects"`. Choose an absolute path outside the installation. If `GP8_HOME` is set, unset it first or keep that data root and omit `--workspace`.

<details>
<summary>How audio analysis works</summary>

The host supplies audio to the model. The model identifies pitches and timings. This server maps those observations to strings and frets, measures timing errors and checks the exported score. Optional WAV comparison estimates energy rises and a dominant periodic pitch with confidence. You can use all notation tools with a text-only MCP client.

</details>

<details>
<summary>Optional features, environment variables and manual setup</summary>

Opening the desktop app and exporting native audio require Windows and an installed copy of Guitar Pro 8. Pitch-preserving speed changes and resampling require FFmpeg. Channel selection and normal-speed listening at the original sample rate work without it.

For manual setup, run `npm ci --ignore-scripts` and `npm run doctor`. Then use `npm run --silent config -- --toml` for TOML or `npm run --silent config` for JSON. Use `npm run doctor -- --verbose` for full diagnostics. The standalone `config` command prints settings without probing Python.

Most users can keep the defaults. Set any optional variables below before generating the entry. Regenerate the entry and reconnect after changes.

| Variable | Purpose |
| --- | --- |
| `GP8_WORKSPACE` | Absolute project folder. Data goes under `.tmp/guitarpro-mcp/` in that project. |
| `GP8_HOME` | Exact data root containing `inbox/` and `output/`, outside the installation. |
| `GP8_DESKTOP` | Defaults to `unattended`. Also accepts `nonIntrusive`, `interactive`, `offline`. |
| `GP8_IDLE_WAIT_MS` | Wait for desktop idle for up to 0–60000 ms. Defaults to 20000. |
| `GP8_CLOSE_EXPORT_FOLDER` | Enabled by default. Set to `0` to leave temporary export folders open. |
| `GP8_EXE` | Full path to GuitarPro.exe. Otherwise checks Program Files and the Windows file association. |
| `GP8_PYTHON` | Python executable. Defaults to `python` on Windows and `python3` elsewhere. |
| `GP8_PWSH` | Optional PowerShell path. Checks installed PowerShell 7 and `pwsh.exe` on PATH before trying Windows PowerShell. |
| `GP8_FFMPEG` | Optional absolute path to FFmpeg for pitch-preserving speed changes and resampling. |
| `GP8_CACHE_EPOCH` | Change this value and reconnect to invalidate old GP8 cache entries after external changes such as a soundbank update. |

</details>

## What's new in 2.1.0

`gp_replay` brings the total to 32 tools. **The default preserves the sample rate and channels of the listening window.** `audioProfile` changes only the inline copy. Source files, local analysis, saved WAVs, caches and GP8 exports keep their existing quality.

| `audioProfile` | Response | When to use it |
|---|---|---|
| `analysis` | Measurements and `sourceEvidence` only, no audio | Locate attacks, dominant pitch and uncertain passages |
| `draft` | Mono, up to 16 kHz | Find a passage |
| `standard` | Mono, up to 24 kHz | Check basic timing or shortlist takes |
| `original` (default) | Full PCM16 window | Verify difficult notes, slides, harmonics, transients, tone, stereo and final A/B |

Use these options with `gp_listen`, `gp_reference` (listen), `gp_audition`, `gp_variation_test` and `gp_ab_compare`. Start with `{"audioProfile":"analysis"}` to locate passages for close listening. `sourceEvidence.reviewMs` is relative to the unprocessed source window. The single dominant pitch estimate cannot separate voices. For marked channel imbalance, phase cancellation, severe bandwidth loss, clipping risk, more than two channels or mismatched preview rates, the whole preview batch falls back to `original`. Check `audioDelivery.profile` and `reason`.

Within the same connection and workspace, if all PCM windows have already been sent at the same profile, the response keeps measurements and clip IDs and omits audio. A new clip triggers a full batch in order. `audioDelivery.sent:false` means no audio was attached.

- Pass `{"clipId":"<UUID>"}` to `gp_replay` using an ID from `audioDelivery.clips[0].clipId`. By default this retrieves the original PCM16 snapshot including any explicit `channel`, `speed` and `sampleRate` edits. It does not follow later file changes. Analysis alone creates no ID.
- Snapshots stay in memory, limited to 128 clips, 48 MiB and eight workspaces per server process. After expiry or reconnect, repeat the source request with `"forceAudio":true` for the current window. Legacy `"audio":true` without a profile always sends the full window. `"audio":false` always disables audio and conflicts with forced delivery.

### Highlights from 2.0.0

[See examples for editing a score and lining it up with a recording](#voices-linked-recordings-and-structure).

- Write up to four voices on a fretted staff with `gp_write_voice`. Check for overlapping notes on the same string before saving.
- Link a WAV with `gp_reference` and listen to a specific pass through a repeat. Use `gp_backing` to embed or detach the recording in a GP8 copy.
- Look up tunings with `gp_instruments`, preview bar, track and tempo changes with `gp_structure`, and inspect unused GPIF definitions with `gp_compact`.

### Upgrading from 2.0 or 1.6

In a clean checkout on `main`, run `git pull --ff-only`, `npm ci --ignore-scripts` and `npm run doctor`. Restart the MCP client and check that `gp_status` reports `2.1.0` and the expected workspace. When upgrading from 1.6, the first native export may render again because 2.0 changed the cache key for mixed MIDI/RSE scores. Existing files stay in place.

## Try a silent bar

Call `gp_build` with the following arguments. Change `dryRun` to false to save. Add `"svg": true` for a preview or `"open": true` to request a desktop launch.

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

Then try asking your client to inspect bars 1–4 of a file in your inbox, or to compare a revision ID with its parent. Use only a filename for inbox files. Saved versions use their UUID.

## Tools

| Tool | What it does |
| --- | --- |
| `gp_status` | Reports paths, Python, desktop availability, storage and audio transfer totals. |
| `gp_inspect` | Reads a summary or up to 16 bars of beat data with optional millisecond timing. |
| `gp_render` | Full WAV with verified reuse. Offline preview or GP8 desktop export. |
| `gp_listen` | Select WAV channels, change speed or save just a local clip. |
| `gp_replay` | Resend a recent PCM16 window by clip ID, optionally at another profile. |
| `gp_write_voice` | Create, append, replace or clear voices V1–V4 on fretted staves. Check drafts and final scores. |
| `gp_reference` | Link a WAV once, query score and recording positions in both directions and listen by occurrence. |
| `gp_backing` | Inspect, embed or detach native GP8 backing audio. |
| `gp_structure` | Preview bar, track and tempo edits with position mappings and loss warnings. |
| `gp_instruments` | Find stable instrument IDs, tuning, preview availability and verification status. |
| `gp_compact` | Measure GPIF reachability and optionally remove definitions orphaned by one edit. |
| `gp_audition` | Listen by bar or solo a track. Combine up to four revisions in one GP8 export. |
| `gp_ab_compare` | Compare two WAV windows and return audio, levels and energy timing differences. |
| `gp_mix` | Reads sound references and RSE chains. Copies a score with level, pan or effect parameter edits. |
| `gp_audio_cues` | Finds energy rises and near-clipping samples in a WAV window. |
| `gp_transcribe` | Converts observed MIDI pitches and timestamps to tablature with a review list. |
| `gp_build` | Compiles single-voice alphaTex bars and checks a GP round trip. |
| `gp_revise` | Replaces bars or changes title and tempo on editable versions. |
| `gp_compare` | Compares track summaries, notes, timings and selected effects by bar. |
| `gp_tags` | Reads credits and header templates. Copies a GP archive with selected field or GP8 layout changes. |
| `gp_history` | Lists recent versions, parent IDs and editability. |
| `gp_open` | Requests a Windows launch for a verified output ID. |
| `gp_patch` | Edits positions in a native score copy with a bounded diff. |
| `gp_playability`, `gp_audit` | Estimates movement or performs a combined score review. |
| `gp_audio_compare` | Compares dominant pitch, spectrum, attacks and level. |
| `gp_variation_test` | Auditions temporary in-memory variants. |
| `gp_render_start`, `gp_render_status`, `gp_render_result`, `gp_render_cancel` | Queues, monitors, retrieves and cancels long renders. |
| `gp_recover` | Inspects or recovers verified windows from the same session. |

## Workspaces and temporary files in 2.0

Reconnect the client, then check `gp_status` for `version`, `workspaceOrigin`, `inbox` and `output`. Resolution order is as follows.

1. `GP8_HOME` is an exact data root outside the installation. All other choices put data under `.tmp/guitarpro-mcp/` in the selected project.
2. `GP8_WORKSPACE` selects the project explicitly.
3. A single local MCP client root. Multiple independent roots require a fallback.
4. The startup directory if outside the installation and below a filesystem root.
5. An untracked `workspace.local.json` in the installation, for example `{"workspace":"D:/Music/Current"}`, then `GuitarPro-Workspace` under the user's home directory.

Use `inbox` for supplied scores and WAVs, `output` for saved versions and published audio, and `jobs` for isolated GP8 sessions. Existing project material in an older installation is left in place. Back it up before transferring selected files. Keep each saved UUID with its manifest.

The controller removes an unchanged disposable score and its intermediate WAV immediately after a verified close and successful publication. Unconfirmed sessions, modified copies, unexpected files and incomplete output are retained for inspection. See `gp_status.jobs` for locations.

Native exports use a private `gp-temp` under the job. A leftover `guitarpro8-XXXXXX/tmp.raw` is removed only when all floating-point samples match the verified 16-bit PCM WAV within quantization tolerance. Ambiguous directories, unsupported formats or unknown data retain the job. Cleanup never searches the system temp directory.

New audition clips have a 24-hour lifetime and a 256 MiB soft budget. New score writes and renders reclaim verified expired, superseded and over-budget clips, oldest first. The first 15 minutes are protected. Read-only requests, dry runs and cache-only probes do not prune. Save important excerpts separately. Scores, input material and published full renders never expire automatically.

### Codex session storage

Codex can embed returned WAV clips, screenshots and spectrograms in [local session files](https://learn.chatgpt.com/docs/reference/troubleshooting). One transcript exceeded 1 GiB during a local transcription project. A render cache hit alone does not prevent client storage. Moving `GP8_WORKSPACE` or clearing `.tmp/guitarpro-mcp/` leaves existing chat history untouched.

**Limit repeated audio.** Use the [listening profiles](#whats-new-in-210) and request only the bars you need. `"audio":false` omits audio but may still render. A new connection starts with empty replay history.

Check `gp_status.audioTransfer` for the Base64 audio bytes sent and saved compared with full PCM16 responses in this workspace and connection. The comparison excludes analysis-only requests, JSON, images and client-side copies. `gp_status.storage` estimates logical file sizes in `inbox`, `output` and `jobs`. Temporary clips count toward output. `partial:true` means the scan was incomplete. Neither figure measures the client's session files.

**If C: is short on space**, check `%USERPROFILE%\.codex\sessions` on Windows, or the `sessions` folder under a custom `CODEX_HOME`. If it accounts for much of the usage, consider moving just that folder. Leave `archived_sessions`, settings and plugins in place.

1. Fully quit all Codex clients and wait for writes to stop. Copy `sessions` to a private folder on another always-available local NTFS drive, such as `E:\CodexData\sessions`. Preserve access restrictions and verify file counts and hashes.
2. Rename the original folder as a backup. Create a [directory junction](https://learn.microsoft.com/en-us/windows-server/administration/windows-commands/mklink) (`mklink /J`) at the original `sessions` path pointing to the copy. New writes through that path go to the destination drive.
3. Reopen Codex, load an old chat and confirm that a new chat writes to the destination before removing the backup. If verification fails, quit Codex, preserve any new messages, verify and remove only the junction, then restore the original folder.

This optional Windows setup applies only to Codex history. Guitar Pro MCP rejects links in its own data path.

## Voices, linked recordings and structure

Get the current `sha256` from `gp_inspect` and supply it as `expectedSha256`. Use the new `id` and digest after every save. A version that only changes the linked reference may have the same score digest. To preview a second voice in an existing 4/4 bar with `gp_write_voice`, send the following arguments.

```json
{"ref":"take.gp","expectedSha256":"<sha256>","dryRun":true,"mode":"final","parts":[{"op":"create","track":1,"bar":1,"voice":2,"beats":[{"ticks":3840,"notes":[{"string":6,"fret":3}]}]}]}
```

- Use one `create`, `append`, `replace` or `clear` per 1-based track, staff, bar and voice address. In `mode:"draft"`, review used, available and missing ticks, collisions and the audit. Only `fillRests:true` pads a voice. The default final mode checks the whole score for underfilled bars, unfinished tuplets and unresolved high-severity issues. Pickups, free time, nested tuplets and unsafe linked edits are refused.
- `gp_patch` accepts named `setTechnique` fields such as `slideIn:"fromBelow"`, `slideOut:"legato"`, `accent:"heavy"`, `staccato:true` and `bend:{"mid":2,"midPercent":33,"holdPercent":66,"to":0}`. Heights are semitones in steps of 0.5. Percent positions round to the nearest 1/60, ties up. Omit fields to keep their values, pass `null` to clear one, and avoid mixing a named field and its bitmask. Old numeric controls and `setBend.points:[]` remain available. Inspect `marks` and `slideFlags`. Transcription accepts `tuningOrder:"lowToHigh"` with explicit tuning. Inspect `tuningLowToHigh` on fretted staves. String 1 is always the top TAB line.
- Put one WAV in `inbox`. Add `{"action":"bind","file":"take.wav","offsetMs":250}` to `ref` and the digest in `gp_reference` for a score-tempo projection. For manual alignment replace the offset with `points:[{"bar":1,"occurrence":1,"timeMs":250},{"bar":1,"occurrence":2,"timeMs":4450}]`. Version manifests store the mapping and digest. Missing or replaced audio disables the link while notation remains editable. Query by `timeMs`, `scoreMs` or bar position. Use `shift`, `rebuild` or `detach` to change the link. For comparable, aligned windows try `gp_variation_test` with `rankReference:true`.
- Use `gp_reference` with `action:"listen"` for the linked track, or `gp_listen` for an existing WAV. Both accept `{"channel":"left","speed":0.5,"sampleRate":16000,"audio":false,"saveClip":true}`. Channel choices are original, left, right and mix. FFmpeg is optional unless changing speed (0.5–1.5) or sample rate (8–48 kHz). The source window spans 50–10000 ms. Check `outputMs` separately. Saved clips use the temporary cache policy. Use `cache:"only"` to require a verified saved clip. Inline audio needs host support.
- `gp_backing` inspects by default. Use `embed` with a verified linked WAV anchored at score start or `detach` to remove the native track. Shared assets remain intact. Keep larger audio external because native scores are limited to 16 MiB. Original paths in GPIF are never opened.
- `gp_structure` interprets positions after each step. Try `operations:[{"op":"insertBars","bar":2},{"op":"addTrack","instrument":"bass"},{"op":"setTempo","bar":2,"bpm":90}]`. Look up 128 GM programs and percussion with `gp_instruments`. The GP8 flag indicates a non-silent probe only. Review `mapping`, `losses` and `referenceImpact`. Deleting content requires `allowContentLoss:true`. When playback order changes, choose an allowed `referencePolicy` or detach first. Nonlinear structure, unknown automation and track changes with complex part layouts are refused.
- `gp_structure`, `gp_backing` and `gp_compact` default to a dry run. Set `dryRun:false` and supply the digest to publish. Use `gp_compact` for statistics, pass `edits` to preview a patch, or set `compact:true` on `gp_patch`. Only definitions newly orphaned by the current or most recent verified patch are eligible on scores generated by the pinned compiler. Shared definitions, old orphans and historical versions stay intact. Native assets, unknown extensions and unverified sources disable pruning. Leave compaction off for normal patches.

## Native edits and review

The decoder pads missing trailing voice slots per staff in memory. Sparse V1–V4 numbering survives imports. The original bytes remain the source for hashes, edits and native rendering. Patches still require an existing voice.

`gp_patch.stringCollisions` reports overlapping uses of a string in edited bars and linked ties in adjacent bars. Each of `introduced`, `existing` and `resolved` lists up to 32 findings with both positions, frets and bar-relative tick intervals. See `counts` for totals. These warnings leave fingerings and save behavior unchanged.

In `gp_history.recent[]`, `editable` keeps its original meaning. Use `canRevise` for recompilation and `canPatch` for native edits. The verified `sha256` can be passed as `expectedSha256`. Digest checks read at most 32 MiB of scores per page. Unverified capabilities return `null` with a `capabilityReason`.

Use `gp_inspect` with `start`, `count`, `track` and `timing:true`. Beat details include brush timing and strings, fretted and theoretical harmonic pitches, bend points, legato links and fingerings. For `gp_patch`, pass the returned `sha256` as `expectedSha256` to reject stale input. This example assumes the first attack is on string 1.

```json
{"ref":"take.gp","dryRun":true,"edits":[{"op":"setHarmonic","track":1,"bar":1,"voice":1,"offsetTicks":0,"string":1,"type":"Pinch","harmonicFret":4}]}
```

Edits are ordered and use the current positions after preceding edits. Track, bar, staff, voice, beat and high-to-low string are 1-based. Select a beat by `beat` including rests, or by `offsetTicks` within the bar at 960 per quarter. Use a beat number for ambiguous grace groups. Changes use private copies of shared objects. Review `changedBars` and `changes` before writing a new version with `dryRun:false`.

| Action | Fields |
| --- | --- |
| `replaceNote` | Select by `string`, set `fret`, `newString` or fretted `midi` |
| `replaceBeat`, `replaceRange` | Supply `notes` for a beat or `count` and new `beats` with durations. Empty note arrays denote rests |
| `setDuration` | Use `ticks` or `duration`, `dots`, `tuplet:[3,2]`. The final voice length must stay unchanged |
| `setHarmonic`, `setBend` | Set `type`, `harmonicFret` or `points:[[0,0],[30,4],[60,0]]`. Positions span 0–60, values are quarter tones. Up to four points with a level middle pair |
| `setTechnique`, `setFingering` | Use `vibrato`, GPIF `slide` flags, `palmMute`, `hammer`, `tap`, `tremolo`, `wah` or `left` and `right` fingers P/I/M/A/C |
| `setDynamic`, `setText`, `setBrush` | `dynamic`, `text` or a stroke such as `type:"BrushDown"` with `ticks` |
| `setAutomation` | Fractional `position` within the bar. Global `Tempo` in integer BPM, normalized `Volume` or `Pan`, or an existing track `Sound` |

Pitch and string edits require explicit fretted tuning. Partial capos, nested tuplets and replacements requiring a new tie chain have restrictions. Check native playback and layout in GP8 for private techniques the reader may not interpret.

For `gp_transcribe`, choose `grid:"auto"` for mixed straight, triplet, quintuplet, sextuplet and septuplet groups per quarter. Use meters containing whole quarters. A track may supply `subdivisions:[{"bar":1,"beat":2,"division":5}]` and each event can lock `strings` in pitch order. Global `preference` accepts `performanceFaithful`, `balanced` (default) or `easyToPlay`. A negative `originMs` puts the downbeat before the recording, filling pickup space with rests.

`gp_playability` estimates shifts from intervals, rests, scale length and fret positions. Alternatives are suggestions. `gp_audio_compare` accepts `left` and `right` like the A/B tool, with 100–30000 ms windows. Pass `ref` and `startBar` or `scoreStartMs` to map differences to bars. Curves use relative ms, estimated Hz and confidence. Polyphony, overtones or silence may defeat the estimate. The tool never edits notes.

`gp_audit` takes `track`, `startBar`, `endBar`, `compareTo`, `renderFile` and `evidence`. A comparison score checks layout, credits, track changes and sound settings. A published full WAV basename enables audio and score hash checks. Supply aligned WAV windows in `evidence` to compare the two recordings. Missing evidence appears under `unchecked`.

## Multiple windows and long jobs

External and embedded recordings support score-tempo excerpts. For ordinary repeats choose `startBar` and `occurrence` or a 1-based `playbackBar`. Both `gp_audition` and `gp_variation_test` use `timeBasis:"score"`. Clip metadata includes the score start, duration and recording window. Positions between anchors are interpolated by beat and uncovered times remain unknown. The excerpt excludes the backing track. Nested repeats, alternate endings, jumps, tempo ramps and free time may prevent reliable timing and return a diagnostic.

Scores with recordings skip the full WAV cache, use a separate excerpt cache and recompute reference times on every request. Ranking requires equal candidate durations and a manually aligned WAV. Removing backing tracks applies only to excerpts.

`gp_audition` accepts `ranges:[{"startBar":1,"count":1},{"startBar":5,"count":2}]` instead of a top-level range. At most eight ranges, four scores and 16 pairs. Output is in range then variant order, with independent comparisons against the first variant of each range. Each clip may last up to 10 seconds, with 40 seconds of embedded audio in total. GP8 batches including context and gaps are limited to 180 seconds and 24 tracks.

Use `gp_variation_test` to audition named in-memory patch or mixer changes. Omit edits for a control. Supply one aligned WAV offset per range in `references` to rank median absolute pitch error in cents. Candidates with insufficient voiced evidence remain unranked. This dry run publishes no score versions.

```json
{"ref":"take.gp","variants":[{"name":"Control"},{"name":"Quiet","edits":[{"op":"setDynamic","track":1,"bar":1,"beat":1,"dynamic":"MP"}]}],"startBar":1,"count":1,"dryRun":true}
```

Submit full render arguments to `gp_render_start`. Use its `jobId` with `gp_render_status`, `gp_render_result` or `gp_render_cancel`. Cancellation can take time for GP8 to finish safely. Window operations share a desktop mutex. The default assumes an unattended desktop. Select `nonIntrusive`, `interactive` or `offline` via `desktopMode` or `GP8_DESKTOP`. Offline allows cache reads and disables fresh desktop exports.

Check `code`, `stage`, `actualFormat`, `attempts` and `retained` after an error. Use `gp_recover` with `inspect` or `collect_diagnostics` first. The same server session may attempt `resume`, `retry_format`, `cancel_export` or `close_clean_copy` after verifying the process, unmodified copy and supported window. Interrupted batches require cancellation and a new request. Recovery authority expires on reconnect. Unverified windows are left for manual review.

## Timing a live performance

Use `gp_transcribe` with a measured tempo map. This test chord begins 250 ms before bar 2 and lasts one more quarter at the new tempo. The tied continuation has no second strum.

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

- `bpm` sets the first bar. Each `tempoMap` entry sets quarter-note BPM (20–300, whole numbers) from that bar onward. Use strictly increasing bar numbers starting at 2 or later. Specify `bars` for trailing silence. The grid follows each change without rounding bar boundaries. `qa.stepMs` refers to the initial grid.
- `gp_build` takes the same map inside `score`. On `gp_revise`, omit the map to retain it, send a new array to replace it or `[]` to clear it. Keep tempo directives out of the bars when using a map.
- Use `brush.direction` of `down` or `up` for a chord. The spread must be shorter than the first notated segment, in ticks at 960 per quarter. The fingering search favors adjacent strings and flags gaps. In alphaTex use `{bd 60}` or `{bu 60}` on a chord.
- Call `gp_inspect` with `{"ref":"take.gp","start":2,"count":1,"timing":true}`. Times are relative to the score. Add the recording's `originMs` for comparison. This linear timeline excludes effect tails. Use `gp_reference` for repeat visits. `gp_compare` detects changes to brush direction, duration and whammy points.

## Credits and GP8 page headers

Call `gp_tags` with just `ref` to inspect `fields`, explicit `header` entries and warnings. Use an existing .gp file for this dry run.

```json
{
  "ref": "take.gp",
  "fields": {"title": "Soundcheck", "music": "A", "artist": "B", "tabber": "C"},
  "header": {
    "artist": {"text": "Arrangement · %ARTIST%", "align": "center", "visible": true},
    "music": {"text": "Music · %MUSIC%", "align": "left"},
    "tabber": {"text": "Transcription · %TABBER%", "align": "right"}
  },
  "dryRun": true
}
```

Fields also include `subtitle`, `album`, `words`, `wordsAndMusic`, `copyright`, `instructions`, `notices` and `track1`, `track2`, etc. Header rows accept text, alignment and visibility independently for title, subtitle, artist, album, music, words, wordsAndMusic and tabber. Template edits require a supported GP8 BinaryStylesheet. Other entries are preserved. Verify final placement in GP8. Finish bar edits before `gp_tags` or `gp_mix` because these copies cannot be rebuilt with `gp_revise`.

## Audition and A/B review

Reconnect after updating and check for 2.1.0 in `gp_status`. Use output UUIDs or inbox basenames. Example arguments to `gp_audition` follow.

```json
{"refs":["a.gp","b.gp"],"startBar":11,"count":2,"mode":"gp8"}
```

- Use the default `preview` for notation and timing. Use `gp8` for desktop sound. Optional `"track":1` solos track one. Clients get 1–4 clips in input order, up to ten seconds each. Set `audio:false` for data only. Check `cacheHits` and `nativeExports` for actual reuse.
- The service looks for full and covering WAVs, then checks a temporary excerpt with context. Identical excerpts can survive edits elsewhere. Missing variants use independent tracks, two seconds apart in one GP8 pass. One preceding bar and, where possible, one following bar provide context. Only the requested bars are returned. Set `preRollBars` to 0–4. Limited context can affect sustains and effect tails.
- Use linear .gp scores or simple repeats, one staff per track, quarter-note tempo changes at bar boundaries, at most 16 tracks per input and 24 per batch, with matching master effects. For complex repeats, ramps, different master effects and final checks, run `gp_render` per score, then `gp_listen` by time. GP8 follows the score playback settings. The server cannot confirm individual engine states independently and reports `nativeRse:null`.
- Both render tools default to `cache:"reuse"`. Use `cache:"only"` to prevent a render or `cache:"refresh"` to redo this request. Pointers reference SHA-256 verified WAVs in `output/`. Change `GP8_CACHE_EPOCH` for external changes. Historical WAVs are retained. With `dryRun:true`, no desktop launch or audio writes occur.
- Save and close GP8 for fresh desktop exports. Cache hits and offline previews work with GP8 open. The service checks for existing sessions and works on a temporary copy. It does not record system audio.
- The default assumes an unattended desktop. It does not wait for input inactivity or lock input devices. GP8 may take focus. Window, dialog, score and WAV format verification remain active. Opt into `nonIntrusive` for idle checks with an optional `GP8_IDLE_WAIT_MS` limit.
- On a fresh GP8 export preflight, `wouldLaunch:true` means the request needs the desktop. Check `desktop.installed` and `desktop.running` before proceeding. A `null` running state means unknown. Cache hits and cache-only requests skip this process check.

Example arguments to `gp_ab_compare` follow. Replace the output filename with an actual render basename. Reuse `clips[].file` and `startMs` from `gp_audition` to locate a clip. The original score offset is `scoreStartMs`.

```json
{"left":{"folder":"inbox","file":"reference.wav","startMs":23912},"right":{"file":"00000000-0000-4000-8000-000000000000.gp8.wav","startMs":0},"durationMs":4000}
```

Levels are preserved without automatic alignment or stretching. Differences are B minus A. Energy rises are matched within 80 ms at 10 ms resolution. Verify timing by ear as noise and transients can also cause energy rises.

## Local cache maintenance

Pause renders and use the same `GP8_HOME` and backend settings as the server. Review the first command's file list and byte count. The second command checks again and deletes verified cache entries for the named score. Multiple inbox .gp names and output UUIDs can be supplied together.

```sh
npm run cache -- take.gp
npm run cache -- --apply take.gp
```

The CLI preserves scores, manifests, input audio, shared excerpts and unindexed WAVs. Include all byte-identical score copies to clear their shared cache. A changed backend or epoch can leave old entries out of scope. Invalid metadata or changed files can stop cleanup. MCP clients have no delete tool.

## Drum tracks and WAV previews

1. Add `{"type":"percussion","name":"Kit","bars":[":4 (36 38 42) r r r"]}` to `gp_build` alongside other one-bar tracks. This plays kick, snare and closed hi-hat together. Use numeric alphaTab articulations and omit tuning, capo and program. Check `midi` and `articulation` with `gp_inspect`, then use `gp_revise` for bar changes.
2. Call `gp_mix` with `{"ref":"band.gp"}` to read sound names, paths, automation references, levels and `sounds[].effects`. For a copy, add `"edits":[{"track":1,"volume":11.75,"pan":6.5}]`. E56 strips with 16 parameters support fractional values from 0 to 16. Pan 8 is centered. The offline synthesizer may round these values and ignores RSE.
3. Call `gp_render` with `{"ref":"band.gp","mode":"preview"}`. Use the new ID as ref to hear an edited copy. Optional `track` solos one 1-based part, overriding mute and solo flags. The result reports the output path, duration, linear peak, clipped sample count, silence and SHA-256. Both tools support `dryRun:true` without writing files.

Previews use alphaTab and bundled Sonivox SF2 at 44.1 kHz, stereo PCM16, up to 600 seconds within the worker timeout. New renders get unique names in `output/`. GP8 RSE effects and backing audio are excluded. Use desktop export to check the score’s own sound settings.

To adjust an existing RSE effect, first read the chain. If the first sound’s first effect has ID `E37_WahBaby` with one normalized parameter, try `{"ref":"band.gp","edits":[{"track":1,"effects":[{"sound":1,"effect":1,"id":"E37_WahBaby","parameters":[0.5]}]}],"dryRun":true}`. Track, sound and effect positions start at 1. Match the ID and supply the entire vector with the same length and values in 0–1. The chain order and automation stay intact. Use a GP with an existing RSE chain. A MIDI-only sound has no such parameters.

## Listen to a GP8 export

Explorer may briefly appear when GP8 saves a temporary WAV. The controller only attempts to close a new standalone, single-tab window at the exact job path. It skips pre-existing frames, ambiguous matches, timeouts and multiple tabs. In `nonIntrusive` and `interactive` modes it also skips closure on user input. This runs inside the export controller and leaves GP8 preferences alone. See `gp_status.desktop.closeExportFolder` for the setting and `controller.exportFolder` for the live export result. Only `closed` confirms closure. A skipped close leaves WAV validation and delivery intact.

1. On Windows, place a trusted score in `inbox/band.gp`. Save your work and close Guitar Pro for a fresh export. PowerShell 7 is recommended.
2. Call `gp_render` with `{"ref":"band.gp","mode":"gp8"}`. A cache miss opens a temporary copy in GP8 and drives its export dialog. Leave the desktop unlocked and the window unobstructed. Allow 120 seconds in the client. Desktop export via `gp_render` accepts whole .gp scores only. A dry run checks the score and GP8 executable without opening the UI.
3. Pass just the filename from the returned path to `gp_listen`, for example `{"file":"<uuid>.gp8.wav","startMs":2000,"durationMs":4000}`. The same tool accepts preview files, or `{"folder":"inbox","file":"take.wav"}` for your own recording.

By default, `gp_listen` sends PCM16 audio on first delivery and measurements on every call. It reads windows of 50–10,000 ms (default 4 seconds) from ordinary RIFF WAV files up to 4 GiB. Inline audio is limited to 2,205,000 PCM bytes. For larger clips, shorten the window or set `"audio": false` and `"saveClip": true` to save locally. Native exports and full cache verification have a separate 128 MiB limit.

Desktop automation is experimental. Tested on a Simplified Chinese GP8 installation. English labels are also recognized. UI changes or focus loss can interrupt export. Disable selection, separate tracks, count-in and metronome before retrying.

GP8 may disable export on all-MIDI scores or omit MIDI tracks from mixed MIDI/RSE exports. When every track has one explicit MIDI or RSE engine, the disposable copy requests RSE for MIDI tracks and preserves existing RSE tracks, mute and solo settings. See `rseCopy` and `renderInputSha256`. Native cache keys changed to avoid reusing incomplete mixes. Old files remain on disk and the first request may need a fresh render. `nativeRse: null` means the engine was not independently verified. No fallback to SF2 occurs on failure.

## Transcription and limits

1. Give the model the recording through an audio-capable client. For local timing checks, separately place a WAV in `inbox/`. The server has no model or audio upload endpoint.
2. Call `gp_transcribe` with `input.title`, `bpm` and `tracks`. Each named track takes sorted events with absolute `startMs`, `endMs`, sounding MIDI `pitches` and optional `confidence` from 0 to 1. Group simultaneous notes of equal length. Split overlapping voices across tracks. Unobserved gaps become rests.
3. Set `originMs` to the first downbeat. Choose grid 8, 16, 32, 64 or `"auto"`. Run with `dryRun: true` and check `qa.review`, `reviewCount` and `maxErrorMs`. The first 40 flagged events are shown. Check uncertain pitches against the recording before saving.

- `gp_build` and `gp_transcribe` support up to 8 tracks, 512 bars, one voice per track and a fixed meter with optional tempo changes at bar boundaries. Use `gp_write_voice` to add voices to a saved score. Transcription accepts 4,096 events per track. Fingering is a bounded search and may require player review.
- String 1 comes first. Transcription uses open MIDI pitches before capo. Build uses pitch names or `[]` for a pitched staff. Use explicit durations, `fret.string` and `{t}` on repeated tied notes. Track and bar indices start at 1. A quarter note is 960 ticks.
- Read GP, GP3–5, GPX, uncompressed MusicXML and alphaTex up to 16 MiB. External GP files support inspection, metadata edits and compatible mix edits. Use `gp_patch` for local native .gp edits. Only `gp_revise` requires editable build or transcription data. Complex effects may be lost in interpretation.
- WAV input supports PCM 16/24/32 and float32 in ordinary RIFF files up to 4 GiB for windowed reads. Native export and complete cache verification retain a 128 MiB limit. Analysis covers 30 seconds by default, up to 120 seconds per call, with 10 ms resolution. A rise in energy can come from noise or percussion.
- Saved output includes GP and JSON, plus alphaTex for compiled scores. JSON can contain original timestamps. Keep files private as appropriate. Save manual edits to the inbox under a fresh name. The server checks stored GP hashes.
- Use locally with trusted files. A client may send tool results to its model provider. Execution budgets are 45 seconds for regular workers and 190 seconds for desktop workers, plus safe shutdown. Use async jobs for long renders. Desktop status `sent_unconfirmed` means the file window could not be verified.

## Development and attribution

With GP8 configured to open the export folder, run `npm run test:gp8 -- --rse --sync --batch --four --check-folder 1` on an idle Windows desktop to check pulse isolation, batching and window closure. Omit `--check-folder` when Explorer does not open a standalone window.

Run `npm run bench:audio` for a six-call calibration test comparing repeated full delivery, default deduplication and profiled delivery. To use a separate installed 2.0 checkout as the baseline, run `npm run bench:audio -- --baseline ../path-to-2.0`. This test checks pitch, onset, saved PCM and the actual Base64 attachment sizes.

Run `npm test` for unit and stdio integration tests. For a Windows desktop smoke test, run `npm run doctor -- --launch` to save and open a silent score. Desktop playback and model listening accuracy require separate evaluation.

On an unattended Windows desktop with GP8 saved and closed, explicitly run `npm run test:gp8 -- 1 --cancel --batch --long` for cancellation, batching, full export, caching and cleanup. Use `npm run test:gp8 -- 1 --from=MP3` for a format change, also available for FLAC or WAV. The tests isolate their own fixtures and retain unexpected state for review.

This independent project retains the upstream MIT notice and adapts the SVG renderer from [score-artifacts.ts](https://github.com/sgabenov/gpt-plugin-guitarpro-tab-composer/blob/4eef5c02749fbf69f5fe35e15015e79c7acf1f84/src/score-artifacts.ts). It uses [alphaTab](https://github.com/CoderLine/alphaTab), the [MCP TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk) and [Zod](https://github.com/colinhacks/zod). Dependencies retain their own licenses. No affiliation with Arobas Music or OpenAI is implied.
