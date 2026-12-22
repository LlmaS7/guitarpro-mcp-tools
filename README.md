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

> [!NOTE]
> **Music generation · 音乐创作 | 2026-12-21 22:20 (UTC+8)**
>
> In our latest test, GPT-6.3 Astra successfully composed original music.
>
> 再次测试，GPT-6.3 Astra 现在已经可以创作原创音乐了。

A local MCP server for preparing, checking and revising Guitar Pro scores. Give it notation or timestamped notes, inspect the exported file, then revise just the bars that need attention. Each saved revision gets its own ID and files.

**Where audio fits.** The host supplies audio to the model. The model identifies pitches and timings. This server maps those observations to strings and frets, measures timing errors and checks the exported score. An optional WAV analyzer locates energy rises for comparison. It cannot identify pitches. You can use all notation tools with a text-only MCP client.

## Quick start

Use Node.js 22+ and Python 3.11+ on PATH. Python uses only the standard library. Guitar Pro 8 is optional for file operations. Launching the desktop app requires Windows and a local installation.

```sh
git clone https://github.com/LlmaS7/guitarpro-mcp-tools.git
cd guitarpro-mcp-tools
npm ci
npm run doctor
```

The check starts a local stdio client, lists all 13 tools and runs a silent bar through export and reimport in memory. No HTTP port, API key or live model is required.

**Connect a client.** From the repository, run one of these commands and merge the printed entry into your client's settings. Replace an existing `guitarpro` entry to avoid duplicates. Restart the client and call `gp_status` to find the input and output folders.

| Client settings | Command |
| --- | --- |
| JSON with `mcpServers` | `npm run --silent config` |
| TOML with `mcp_servers` | `npm run --silent config -- --toml` |

Both commands print absolute paths and leave your settings untouched. Regenerate after moving the checkout. Set these optional variables before printing to include them in the client entry.

| Variable | Purpose |
| --- | --- |
| `GP8_HOME` | Absolute data directory containing `inbox/` and `output/`. Defaults to the checkout. |
| `GP8_EXE` | Full path to GuitarPro.exe. Otherwise checks Program Files and the Windows file association. |
| `GP8_PYTHON` | Python executable. Defaults to `python` on Windows and `python3` elsewhere. |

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
| `gp_inspect` | Reads a score summary or up to 16 bars of beat and note data. |
| `gp_render` | Creates an offline WAV preview or exports a whole score through GP8 on Windows. |
| `gp_listen` | Returns a WAV excerpt as MCP audio with timing and level measurements. |
| `gp_mix` | Reads GP sound references and copies a score with volume or pan changes. |
| `gp_audio_cues` | Finds energy rises and near-clipping samples in a WAV window. |
| `gp_transcribe` | Converts observed MIDI pitches and timestamps to tablature with a review list. |
| `gp_build` | Compiles single-voice alphaTex bars and checks a GP round trip. |
| `gp_revise` | Replaces bars or changes title and tempo on editable versions. |
| `gp_compare` | Compares track summaries, notes, timings and selected effects by bar. |
| `gp_tags` | Copies a GP archive and edits title, artist, album or track names in GPIF. |
| `gp_history` | Lists recent versions, parent IDs and editability. |
| `gp_open` | Requests a Windows launch for a verified output ID. |

## Drum tracks and WAV previews

1. Add `{"type":"percussion","name":"Kit","bars":[":4 (36 38 42) r r r"]}` to `gp_build` alongside other one-bar tracks. This plays kick, snare and closed hi-hat together. Use numeric alphaTab articulations and omit tuning, capo and program. Check `midi` and `articulation` with `gp_inspect`, then use `gp_revise` for bar changes.
2. Call `gp_mix` with `{"ref":"band.gp"}` or a saved ID to read sound names, paths, automation references and levels. Add `"edits":[{"track":1,"volume":12,"pan":6}]` for a copy. Both values use 0–16 with center pan 8. Writing requires an E56 channel strip with 16 parameters. It leaves sound definitions, effects and automation intact. Finish bar edits before mixing because mix copies have no rebuild manifest document.
3. Call `gp_render` with `{"ref":"band.gp","mode":"preview"}`. Use the new ID as ref to hear an edited copy. Optional `track` solos one 1-based part, overriding mute and solo flags. The result reports the output path, duration, linear peak, clipped sample count, silence and SHA-256. Both tools support `dryRun:true` without writing files.

Previews use alphaTab and bundled Sonivox SF2 at 44.1 kHz, stereo PCM16, up to 600 seconds within the worker timeout. Each WAV gets a unique name in `output/`. GP8 RSE effects and backing audio are excluded. Use desktop export to check the score’s own sound settings.

## Listen to a GP8 export (1.2.0)

1. On Windows, install PowerShell 7 and put `pwsh.exe` on PATH or set `GP8_PWSH` to its absolute path. Close Guitar Pro and place a trusted score in `inbox/band.gp`.
2. Call `gp_render` with `{"ref":"band.gp","mode":"gp8"}`. This opens a temporary copy in GP8 and drives its export dialog. Leave the desktop unlocked and the window unobstructed. Allow 120 seconds in the client. Desktop mode accepts whole .gp scores only. A dry run checks the score and GP8 executable without opening the UI.
3. Pass just the filename from the returned path to `gp_listen`, for example `{"file":"<uuid>.gp8.wav","startMs":2000,"durationMs":4000}`. The same tool accepts preview files, or `{"folder":"inbox","file":"take.wav"}` for your own recording.

The host receives the selected audio as PCM16 plus measurements. Use an audio-capable client. Clips default to 4 seconds and allow 50–10000 ms, capped at 2,205,000 PCM bytes. Use shorter windows for high sample rates. WAV inputs are limited to 128 MiB.

Desktop automation is experimental. Tested on a Simplified Chinese GP8 installation. English labels are also recognized. UI changes or focus loss can interrupt export. Disable selection, separate tracks, count-in and metronome before retrying. Native export follows the score’s RSE or MIDI settings. `nativeRse: null` means the engine was not independently verified. No fallback to SF2 occurs on failure.

## Transcription and limits

1. Give the model the recording through an audio-capable client. For local timing checks, separately place a WAV in `inbox/`. The server has no model or audio upload endpoint.
2. Call `gp_transcribe` with `input.title`, `bpm` and `tracks`. Each named track takes sorted events with absolute `startMs`, `endMs`, sounding MIDI `pitches` and optional `confidence` from 0 to 1. Group simultaneous notes of equal length. Split overlapping voices across tracks. Unobserved gaps become rests.
3. Set `originMs` to the first downbeat. Choose grid 8, 16 or 32. Run with `dryRun: true` and check `qa.review`, `reviewCount` and `maxErrorMs`. The first 40 flagged events are shown. Check uncertain pitches against the recording before saving.

- Build and transcription support up to 8 tracks, 512 bars, one voice per track and a fixed meter and tempo. Transcription accepts 4,096 events per track. Fingering is a bounded search and may require player review.
- String 1 comes first. Transcription uses open MIDI pitches before capo. Build uses pitch names or `[]` for a pitched staff. Use explicit durations, `fret.string` and `{t}` on repeated tied notes. Track and bar indices start at 1. A quarter note is 960 ticks.
- Read GP, GP3–5, GPX, uncompressed MusicXML and alphaTex up to 16 MiB. External GP files support inspection, metadata edits and compatible mix edits. Bar edits require a build or transcription version or its editable descendants. Complex effects may be lost in interpretation.
- WAV input supports PCM 16/24/32 and float32 up to 128 MiB. Analysis covers 30 seconds by default, up to 120 seconds per call, with 10 ms resolution. A rise in energy can come from noise or percussion.
- Saved output includes GP and JSON, plus alphaTex for compiled scores. JSON can contain original timestamps. Keep files private as appropriate. Save manual edits to the inbox under a fresh name. The server checks stored GP hashes.
- Use locally with trusted files. A client may send tool results to its model provider. Each request has a 30-second worker timeout. Desktop status `sent_unconfirmed` means the file window could not be verified.

## Development and attribution

Run `npm test` for unit and stdio integration tests. For a Windows desktop smoke test, run `npm run doctor -- --launch` to save and open a silent score. Desktop playback and model listening accuracy require separate evaluation.

This independent project retains the upstream MIT notice and adapts the SVG renderer from [score-artifacts.ts](https://github.com/sgabenov/gpt-plugin-guitarpro-tab-composer/blob/4eef5c02749fbf69f5fe35e15015e79c7acf1f84/src/score-artifacts.ts). It uses [alphaTab](https://github.com/CoderLine/alphaTab), the [MCP TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk) and [Zod](https://github.com/colinhacks/zod). Dependencies retain their own licenses. No affiliation with Arobas Music or OpenAI is implied.
