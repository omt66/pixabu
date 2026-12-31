<p align="center">
  <img src="assets/pixie.png" alt="Pixie Mascot" width="220" />
</p>

<h1 align="center">Pixie AI</h1>

<p align="center">
  A fast, full-screen terminal AI chat app built with <strong>Bun + TypeScript</strong> — the modernized successor to <code>pikaai</code>.
</p>

## Highlights

- **Full-Screen Terminal UI & Mascot**: Covers the entire terminal viewport (alternate screen buffer, flicker-free synchronized rendering, dynamic resize, scrollable transcript with mouse wheel & `PgUp`/`PgDn`, multi-line composer with `Tab` completion, header & hotkey bars, plus Pixie truecolor/monochrome pixel art on empty chats and `--help`) and restores your terminal cleanly on exit.
- **Live OpenRouter Model Picker (`Ctrl+K` / `/model`)**: Fetches and caches OpenRouter's full `/api/v1/models` catalog with fuzzy search, pricing per 1M tokens, context lengths, reasoning badges, `Tab` filter views (`All`, `★ Favorites`, `Recent`, `Free`), and `Ctrl+F` starring.
- **Interactive Settings (`Ctrl+G` / `/settings`)**: Configure your OpenRouter API key (with live `/api/v1/key` verification and credit balance check), model, temperature, max tokens, top-p, reasoning effort, system prompt, customizable `/shortcuts`, and UI toggles. Automatically detects and offers to import legacy `~/.config/pikaai/pikaai.config` keys on first run.
- **Persistent Chat Sessions (`Ctrl+N` / `/new`, `Ctrl+O` / `/chats`)**: Backed by built-in `bun:sqlite` (`~/.config/pixie/pixie.db`). Start new chats, search & resume past chats, rename, pin, delete, undo, retry with another model, or export to Markdown.
- **Streaming Markdown & Cancel**: Streams tokens in real time with terminal Markdown & code syntax highlighting, optional reasoning display, per-turn token/cost footer, live scrolling while generating, and instant `Esc`/`Ctrl+C` cancellation.
- **Context & Piping**: Attach local files (`@src/app.ts`) or clipboard (`@clipboard`) inside any prompt, copy replies or code blocks (`/copy`, `/copy code`), and use one-shot or piped stdin mode (`cat error.log | pixieai "what failed?"`).

## Quick Start

### Install Globally (Recommended)

Requires [Bun](https://bun.sh) `>= 1.2.0`:

```bash
bun i -g pixieai
```

Then run from anywhere:

```bash
pixieai
```

Or try it without installing:

```bash
bunx pixieai
```

### Run from Source

```bash
bun install
bun start
```

### Build a Standalone Binary

```bash
bun run build
./pixieai
```

## CLI Usage

```bash
# Start full-screen interactive app (resumes latest chat)
pixieai

# Start a fresh chat or jump straight to pickers
pixieai --new
pixieai --chats
pixieai --models
pixieai --settings

# One-shot & piped mode (runs inline without full-screen mode)
pixieai "explain Bun's SQLite API"
pixieai /t "Good morning, how are you?"
pixieai -m openai/gpt-4o-mini "summarize SOLID principles"
cat error.log | pixieai "what is the root cause?"
pixieai --raw "output only a valid JSON array of 3 colors"
```

## Hotkeys & Slash Commands

| Hotkey / Command | Description |
|---|---|
| `Ctrl+K` or `/model [query]` | Open full-screen OpenRouter model picker (`--refresh` forces API refresh) |
| `Ctrl+G` or `/settings` | Open full-screen settings menu (API key, generation params, shortcuts, UI) |
| `Ctrl+N` or `/new [title]` | Start a new chat session (keeps previous chat saved) |
| `Ctrl+O` or `/chats [query]` | Open full-screen chat history picker (resume, rename, pin, export, delete) |
| `PgUp` / `PgDn` / Mouse Wheel | Scroll through conversation history (works even while streaming) |
| `Ctrl+J` / `Shift+Enter` / `\` | Insert a newline inside the multi-line composer |
| `Tab` | Autocomplete slash commands & custom `/shortcuts` |
| `/rename <title>` | Rename the current chat |
| `/export [file.md]` | Export current chat to a Markdown file |
| `/undo` / `/retry` | Remove last turn, or regenerate last answer with current model |
| `/copy [code]` | Copy last AI reply (or last fenced code block) to clipboard |
| `/usage` | Show session tokens/cost & live OpenRouter key credits |
| `/shortcuts` | List customizable prompt shortcuts (`/t`, `/w`, `/lt`, `/ts`, `/lin`, ...) |
| `/system [text]` | View, update, or `reset` the system prompt |
| `/clear` | Clear messages in the current chat |
| `/?` | Show in-app command help |
| `Esc` / `Ctrl+C` | Cancel streaming response · `Ctrl+C` at prompt (or `/exit`) to quit |

## Configuration & Data

Stored in `~/.config/pixie/` (override with `PIXIE_CONFIG_DIR`):

- `config.toml` — OpenRouter API key, active model, favorites, generation settings, UI preferences, and custom `[shortcuts]`.
- `pixie.db` — SQLite database of saved chat sessions and message history.
- `models-cache.json` — Cached OpenRouter `/api/v1/models` catalog (12h TTL).
- `input-history.json` — Saved prompt input history.

Environment overrides: `OPENROUTER_API_KEY`, `PIXIE_MODEL`.

## Development

```bash
bun test
bun run typecheck
bun run build
```
