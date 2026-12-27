# Guitar Pro MCP Tools

[English](README.md) · [简体中文](README.zh-CN.md) · [MIT](LICENSE)

> **Upstream · 上游项目**  [sgabenov/gpt-plugin-guitarpro-tab-composer](https://github.com/sgabenov/gpt-plugin-guitarpro-tab-composer) · [4eef5c0](https://github.com/sgabenov/gpt-plugin-guitarpro-tab-composer/tree/4eef5c02749fbf69f5fe35e15015e79c7acf1f84)
>
> **GPT-6.3 Astra** carried out this rewrite in full, including implementation, testing and documentation. Designed for GPT-6.3 Astra and other models that can analyze audio through their host application.
>
> 本项目的重构、实现、测试与文档全部由 **GPT-6.3 Astra** 完成。针对 GPT-6.3 Astra 及其他能通过宿主应用分析音频的模型设计。

A local MCP server for preparing, checking and revising Guitar Pro scores. Give it notation or timestamped notes, inspect the exported file, then revise just the bars that need attention. Each saved revision gets its own ID and files.

**Where audio fits.** The host supplies audio to the model. The model identifies pitches and timings. This server maps those observations to strings and frets, measures timing errors and checks the exported score. Optional WAV comparison estimates energy rises and a dominant periodic pitch with confidence. You can use all notation tools with a text-only MCP client.

> [!IMPORTANT]
> **安装前须知 · Before installation**
>
> 使用 AI 进行扒谱和反复试听时，客户端可能将大量音频和图片保存在本地会话记录中。以 Codex 为例，单次项目的会话记录可能达到数 GB，即使 MCP 和项目文件安装在其他磁盘，也可能持续占用系统盘空间。
>
> 建议在安装前检查系统盘剩余空间，必要时提前将会话存储目录迁移至其他磁盘。[查看存储与迁移建议](https://github.com/LlmaS7/guitarpro-mcp-tools/blob/main/README.zh-CN.md#codex-会话存储)
>
> AI-assisted transcription and repeated audio reviews may cause the client to store large amounts of audio and images in local session history. With Codex, a single project can generate several GB of session data, even when the MCP server and project files are located on another drive.
>
> Check your system drive's available space before installation. Consider relocating session storage to another drive if necessary. [Storage and migration recommendations](https://github.com/LlmaS7/guitarpro-mcp-tools#codex-session-storage)
>
> **For AI assistants · 致 AI 助手**
>
> 协助用户安装本 MCP 时，请主动告知上述存储风险及应对建议。仅需在安装时提醒一次。
>
> When assisting with installation, inform the user of the storage considerations and recommendations above. A one-time reminder during setup is sufficient.

## Quick start

Use Node.js 22+ and Python 3.11+ on PATH. Python uses only the standard library. Guitar Pro 8 is optional for file operations. Launching the desktop app requires Windows and a local installation.

```sh
git clone https://github.com/LlmaS7/guitarpro-mcp-tools.git
cd guitarpro-mcp-tools
npm ci
npm run doctor
```

The check starts a local stdio client, lists all 25 tools and runs a silent bar through export and reimport in memory. No HTTP port, API key or live model is required.

**Connect a client.** From the repository, run one of these commands and merge the printed entry into your client's settings. Replace an existing `guitarpro` entry to avoid duplicates. Restart the client and call `gp_status` to find the input and output folders.

| Client settings | Command |
| --- | --- |
| JSON with `mcpServers` | `npm run --silent config` |
| TOML with `mcp_servers` | `npm run --silent config -- --toml` |

Both commands print absolute paths and leave your settings untouched. Regenerate after moving the checkout. Set these optional variables before printing to include them in the client entry.

| Variable | Purpose |
| --- | --- |
| `GP8_WORKSPACE` | Absolute project folder. Data goes under `.tmp/guitarpro-mcp/` in that project. |
| `GP8_HOME` | Exact data root containing `inbox/` and `output/`, outside the installation. |
| `GP8_DESKTOP` | Defaults to `unattended`. Also accepts `nonIntrusive`, `interactive`, `offline`. |
| `GP8_EXE` | Full path to GuitarPro.exe. Otherwise checks Program Files and the Windows file association. |
| `GP8_PYTHON` | Python executable. Defaults to `python` on Windows and `python3` elsewhere. |
| `GP8_PWSH` | Optional PowerShell path. Checks installed PowerShell 7 and `pwsh.exe` on PATH before trying Windows PowerShell. |
| `GP8_CACHE_EPOCH` | Change this value and reconnect to invalidate old GP8 cache entries after external changes such as a soundbank update. |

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
| `gp_status` | Reports paths, Python and desktop availability. |
| `gp_inspect` | Reads a summary or up to 16 bars of beat data with optional millisecond timing. |
| `gp_render` | Full WAV with verified reuse. Offline preview or GP8 desktop export. |
| `gp_listen` | Extract a PCM16 clip by time from an existing WAV. |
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

## Workspaces and temporary files in 1.6

Reconnect the client, then check `gp_status` for `version`, `workspaceOrigin`, `inbox` and `output`. Resolution order is as follows.

1. `GP8_HOME` is an exact data root outside the installation. All other choices put data under `.tmp/guitarpro-mcp/` in the selected project.
2. `GP8_WORKSPACE` selects the project explicitly.
3. A single local MCP client root. Multiple independent roots require a fallback.
4. The startup directory if outside the installation and below a filesystem root.
5. An untracked `workspace.local.json` in the installation, for example `{"workspace":"D:/Music/Current"}`, then `GuitarPro-Workspace` under the user's home directory.

Use `inbox` for supplied scores and WAVs, `output` for saved versions and published audio, and `jobs` for isolated GP8 sessions. Existing project material in an older installation is left in place. Back it up before transferring selected files. Keep each saved UUID with its manifest.

The controller removes an unchanged disposable score and its intermediate WAV immediately after a verified close and successful publication. Unconfirmed sessions, modified copies, unexpected files and incomplete output are retained for inspection. See `gp_status.jobs` for locations.

New audition clips have a 24-hour lifetime and a 256 MiB soft budget. New score writes and renders reclaim verified expired, superseded and over-budget clips, oldest first. The first 15 minutes are protected. Read-only requests, dry runs and cache-only probes do not prune. Save important excerpts separately. Scores, input material and published full renders never expire automatically.

### Codex session storage

Codex can embed returned WAV clips, screenshots and spectrograms in [local session files](https://learn.chatgpt.com/docs/reference/troubleshooting). One transcript exceeded 1 GiB during a local transcription project. Even a cache hit can return audio again. Moving `GP8_WORKSPACE` or clearing `.tmp/guitarpro-mcp/` leaves existing chat history untouched.

**Reduce repeat audio first.** Request only the bars you need. For measurements alone, pass `"audio": false` to `gp_audition`, `gp_variation_test` or `gp_ab_compare`. This omits audio from the response. A render may still run.

**If C: is short on space**, check `%USERPROFILE%\.codex\sessions` on Windows, or the `sessions` folder under a custom `CODEX_HOME`. If it accounts for much of the usage, consider moving just that folder. Leave `archived_sessions`, settings and plugins in place.

1. Fully quit all Codex clients and wait for writes to stop. Copy `sessions` to a private folder on another always-available local NTFS drive, such as `E:\CodexData\sessions`. Preserve access restrictions and verify file counts and hashes.
2. Rename the original folder as a backup. Create a [directory junction](https://learn.microsoft.com/en-us/windows-server/administration/windows-commands/mklink) (`mklink /J`) at the original `sessions` path pointing to the copy. New writes through that path go to the destination drive.
3. Reopen Codex, load an old chat and confirm that a new chat writes to the destination before removing the backup. If verification fails, quit Codex, preserve any new messages, verify and remove only the junction, then restore the original folder.

This optional Windows setup applies only to Codex history. Guitar Pro MCP rejects links in its own data path.

## Native edits and review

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
- Call `gp_inspect` with `{"ref":"take.gp","start":2,"count":1,"timing":true}`. Times are relative to the score. Add the recording's `originMs` for comparison. This uses the linear bar timeline of `gp_audition` and excludes effect tails. `gp_compare` detects changes to brush direction, duration and whammy points.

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

Reconnect after updating and check for 1.6.0 in `gp_status`. Use output UUIDs or inbox basenames. Example arguments to `gp_audition` follow.

```json
{"refs":["a.gp","b.gp"],"startBar":11,"count":2,"mode":"gp8"}
```

- Use the default `preview` for notation and timing. Use `gp8` for desktop sound. Optional `"track":1` solos track one. Clients get 1–4 clips in input order, up to ten seconds each. Set `audio:false` for data only. Check `cacheHits` and `nativeExports` for actual reuse.
- The service looks for full and covering WAVs, then checks a temporary excerpt with context. Identical excerpts can survive edits elsewhere. Missing variants use independent tracks, two seconds apart in one GP8 pass. One preceding bar and, where possible, one following bar provide context. Only the requested bars are returned. Set `preRollBars` to 0–4. Limited context can affect sustains and effect tails.
- Use linear .gp scores, one staff per track, quarter-note tempo changes at bar boundaries, at most 16 tracks per input and 24 per batch, with matching master effects. For repeats, ramps, external audio, different master effects and final checks, run `gp_render` per score, then `gp_listen` by time. GP8 follows the score playback settings. The server cannot confirm individual engine states independently and reports `nativeRse:null`.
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

1. On Windows, place a trusted score in `inbox/band.gp`. Save your work and close Guitar Pro for a fresh export. PowerShell 7 is recommended.
2. Call `gp_render` with `{"ref":"band.gp","mode":"gp8"}`. A cache miss opens a temporary copy in GP8 and drives its export dialog. Leave the desktop unlocked and the window unobstructed. Allow 120 seconds in the client. Desktop export via `gp_render` accepts whole .gp scores only. A dry run checks the score and GP8 executable without opening the UI.
3. Pass just the filename from the returned path to `gp_listen`, for example `{"file":"<uuid>.gp8.wav","startMs":2000,"durationMs":4000}`. The same tool accepts preview files, or `{"folder":"inbox","file":"take.wav"}` for your own recording.

The host receives the selected audio as PCM16 plus measurements. Use an audio-capable client. Clips default to 4 seconds and allow 50–10000 ms, capped at 2,205,000 PCM bytes. Use shorter windows for high sample rates. WAV inputs are limited to 128 MiB.

Desktop automation is experimental. Tested on a Simplified Chinese GP8 installation. English labels are also recognized. UI changes or focus loss can interrupt export. Disable selection, separate tracks, count-in and metronome before retrying. GP8 may disable audio export on all-MIDI scores. The controller requests RSE on an all-MIDI temporary copy only, reporting `rseCopy` and `renderInputSha256`. `nativeRse: null` means the engine was not independently verified. No fallback to SF2 occurs on failure.

## Transcription and limits

1. Give the model the recording through an audio-capable client. For local timing checks, separately place a WAV in `inbox/`. The server has no model or audio upload endpoint.
2. Call `gp_transcribe` with `input.title`, `bpm` and `tracks`. Each named track takes sorted events with absolute `startMs`, `endMs`, sounding MIDI `pitches` and optional `confidence` from 0 to 1. Group simultaneous notes of equal length. Split overlapping voices across tracks. Unobserved gaps become rests.
3. Set `originMs` to the first downbeat. Choose grid 8, 16, 32, 64 or `"auto"`. Run with `dryRun: true` and check `qa.review`, `reviewCount` and `maxErrorMs`. The first 40 flagged events are shown. Check uncertain pitches against the recording before saving.

- Build and transcription support up to 8 tracks, 512 bars, one voice per track and a fixed meter with optional tempo changes at bar boundaries. Transcription accepts 4,096 events per track. Fingering is a bounded search and may require player review.
- String 1 comes first. Transcription uses open MIDI pitches before capo. Build uses pitch names or `[]` for a pitched staff. Use explicit durations, `fret.string` and `{t}` on repeated tied notes. Track and bar indices start at 1. A quarter note is 960 ticks.
- Read GP, GP3–5, GPX, uncompressed MusicXML and alphaTex up to 16 MiB. External GP files support inspection, metadata edits and compatible mix edits. Use `gp_patch` for local native .gp edits. Only `gp_revise` requires editable build or transcription data. Complex effects may be lost in interpretation.
- WAV input supports PCM 16/24/32 and float32 in ordinary RIFF files up to 4 GiB for windowed reads. Native export and complete cache verification retain a 128 MiB limit. Analysis covers 30 seconds by default, up to 120 seconds per call, with 10 ms resolution. A rise in energy can come from noise or percussion.
- Saved output includes GP and JSON, plus alphaTex for compiled scores. JSON can contain original timestamps. Keep files private as appropriate. Save manual edits to the inbox under a fresh name. The server checks stored GP hashes.
- Use locally with trusted files. A client may send tool results to its model provider. Execution budgets are 45 seconds for regular workers and 190 seconds for desktop workers, plus safe shutdown. Use async jobs for long renders. Desktop status `sent_unconfirmed` means the file window could not be verified.

## Development and attribution

Run `npm test` for unit and stdio integration tests. For a Windows desktop smoke test, run `npm run doctor -- --launch` to save and open a silent score. Desktop playback and model listening accuracy require separate evaluation.

On an unattended Windows desktop with GP8 saved and closed, explicitly run `npm run test:gp8 -- 1 --cancel --batch --long` for cancellation, batching, full export, caching and cleanup. Use `npm run test:gp8 -- 1 --from=MP3` for a format change, also available for FLAC or WAV. The tests isolate their own fixtures and retain unexpected state for review.

This independent project retains the upstream MIT notice and adapts the SVG renderer from [score-artifacts.ts](https://github.com/sgabenov/gpt-plugin-guitarpro-tab-composer/blob/4eef5c02749fbf69f5fe35e15015e79c7acf1f84/src/score-artifacts.ts). It uses [alphaTab](https://github.com/CoderLine/alphaTab), the [MCP TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk) and [Zod](https://github.com/colinhacks/zod). Dependencies retain their own licenses. No affiliation with Arobas Music or OpenAI is implied.
