import pkg from "../../package.json"
import { shortModelName } from "../openrouter/models"
import type { AttachmentMeta, ChatSession, StoredMessage } from "../storage/sessions"
import { renderMarkdown } from "./markdown"
import { fullScreen, type CursorPosition } from "./screen"
import { parseKeyChunk, type KeyEvent } from "./terminal"
import {
    formatDuration,
    formatUsd,
    getTerminalSize,
    padAnsi,
    theme,
    truncatePlain,
    wrapAnsiText,
} from "./theme"

export type TranscriptEntry =
    | {
          kind: "user"
          text: string
          attachments?: AttachmentMeta[]
          shortcutHint?: string
      }
    | {
          kind: "assistant"
          model: string
          reasoning: string
          content: string
          meta?: string
          streaming?: boolean
          cancelled?: boolean
      }
    | {
          kind: "system"
          tone: "info" | "success" | "warn" | "error"
          text: string
      }

export type ComposerEvent =
    | { type: "submit"; text: string }
    | { type: "hotkey"; action: "model" | "settings" | "chats" | "new" | "exit" }

export interface ChatTuiState {
    model: string
    session: ChatSession
    renderMarkdown: boolean
    showReasoning: boolean
    apiKeyMissing: boolean
    completions: string[]
    inputHistory: string[]
}

const SPINNER_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"]

export class ChatTui {
    private entries: TranscriptEntry[] = []
    private scrollFromBottom = 0
    private totalWrappedLines = 0
    private lastViewportHeight = 10

    // Composer state
    private input = ""
    private cursorPos = 0
    private historyIdx = -1
    private historyDraft = ""
    private inBracketedPaste = false

    // Live status / streaming spinner
    private statusMessage = ""
    private statusTone: "info" | "warn" | "error" | "success" = "info"
    private streamingActive = false
    private streamStartedAt = 0
    private spinnerIdx = 0
    private spinnerTimer: ReturnType<typeof setInterval> | null = null
    private renderThrottleTimer: ReturnType<typeof setTimeout> | null = null

    private state: ChatTuiState
    private unsubResize: (() => void) | null = null

    constructor(initialState: ChatTuiState) {
        this.state = initialState
    }

    enter(): void {
        fullScreen.enter()
        this.unsubResize = fullScreen.onResize(() => this.render())
        this.render()
    }

    leave(): void {
        this.stopStreamingUi()
        if (this.renderThrottleTimer) {
            clearTimeout(this.renderThrottleTimer)
            this.renderThrottleTimer = null
        }
        if (this.unsubResize) {
            this.unsubResize()
            this.unsubResize = null
        }
        fullScreen.leave()
    }

    updateState(patch: Partial<ChatTuiState>): void {
        this.state = { ...this.state, ...patch }
    }

    setStatus(message: string, tone: "info" | "warn" | "error" | "success" = "info"): void {
        this.statusMessage = message
        this.statusTone = tone
        this.render()
    }

    loadMessages(messages: StoredMessage[]): void {
        this.entries = []
        for (const msg of messages) {
            if (msg.role === "user") {
                this.entries.push({
                    kind: "user",
                    text: msg.displayContent || msg.content,
                    attachments: msg.attachments,
                })
            } else if (msg.role === "assistant") {
                const parts: string[] = []
                if (msg.model) parts.push(shortModelName(msg.model))
                if (msg.promptTokens > 0 || msg.completionTokens > 0) {
                    parts.push(
                        `${msg.promptTokens.toLocaleString()} in / ${msg.completionTokens.toLocaleString()} out`,
                    )
                }
                if (msg.costUsd > 0) parts.push(formatUsd(msg.costUsd))
                this.entries.push({
                    kind: "assistant",
                    model: msg.model || this.state.model,
                    reasoning: msg.reasoning || "",
                    content: msg.content,
                    meta: parts.join(" · "),
                })
            }
        }
        this.scrollFromBottom = 0
        this.render()
    }

    addUserEntry(text: string, attachments?: AttachmentMeta[], shortcutHint?: string): void {
        this.entries.push({ kind: "user", text, attachments, shortcutHint })
        this.scrollFromBottom = 0
        this.render()
    }

    addSystemEntry(text: string, tone: "info" | "success" | "warn" | "error" = "info"): void {
        this.entries.push({ kind: "system", text, tone })
        this.scrollFromBottom = 0
        this.render()
    }

    startAssistantEntry(model: string): number {
        this.entries.push({
            kind: "assistant",
            model,
            reasoning: "",
            content: "",
            streaming: true,
        })
        this.streamingActive = true
        this.streamStartedAt = Date.now()
        this.spinnerIdx = 0
        this.scrollFromBottom = 0
        if (this.spinnerTimer) clearInterval(this.spinnerTimer)
        this.spinnerTimer = setInterval(() => {
            this.spinnerIdx = (this.spinnerIdx + 1) % SPINNER_FRAMES.length
            this.render()
        }, 90)
        this.render()
        return this.entries.length - 1
    }

    appendAssistantDelta(entryIdx: number, token?: string, reasoning?: string): void {
        const entry = this.entries[entryIdx]
        if (!entry || entry.kind !== "assistant") return
        if (reasoning) entry.reasoning += reasoning
        if (token) entry.content += token
        this.scheduleRender()
    }

    finishAssistantEntry(
        entryIdx: number,
        opts: { content?: string; meta?: string; cancelled?: boolean },
    ): void {
        const entry = this.entries[entryIdx]
        if (entry && entry.kind === "assistant") {
            if (opts.content !== undefined) entry.content = opts.content
            entry.meta = opts.meta
            entry.streaming = false
            entry.cancelled = opts.cancelled
        }
        this.stopStreamingUi()
        this.render()
    }

    removeEntry(entryIdx: number): void {
        if (entryIdx >= 0 && entryIdx < this.entries.length) {
            this.entries.splice(entryIdx, 1)
            this.render()
        }
    }

    private stopStreamingUi(): void {
        this.streamingActive = false
        if (this.spinnerTimer) {
            clearInterval(this.spinnerTimer)
            this.spinnerTimer = null
        }
    }

    private scheduleRender(): void {
        if (this.renderThrottleTimer) return
        this.renderThrottleTimer = setTimeout(() => {
            this.renderThrottleTimer = null
            this.render()
        }, 32)
    }

    scrollBy(deltaLines: number): void {
        const maxScroll = Math.max(0, this.totalWrappedLines - this.lastViewportHeight)
        this.scrollFromBottom = Math.max(0, Math.min(maxScroll, this.scrollFromBottom + deltaLines))
        this.render()
    }

    /**
     * Watches keyboard + mouse wheel while OpenRouter is streaming:
     * Esc / Ctrl+C cancels generation; PgUp / PgDn / Wheel scrolls transcript live!
     */
    watchStreamingInput(onCancel: () => void): () => void {
        const stdin = process.stdin
        if (!stdin.isTTY || typeof stdin.setRawMode !== "function") {
            const handler = () => onCancel()
            process.once("SIGINT", handler)
            return () => process.off("SIGINT", handler)
        }

        const wasRaw = stdin.isRaw
        let active = true

        const onData = (chunk: Buffer) => {
            if (!active) return
            const keys = parseKeyChunk(chunk)
            for (const key of keys) {
                if (key.name === "escape" || (key.ctrl && key.name === "c")) {
                    onCancel()
                    return
                }
                if (key.name === "wheelup" || (key.ctrl && key.name === "up")) {
                    this.scrollBy(3)
                } else if (key.name === "wheeldown" || (key.ctrl && key.name === "down")) {
                    this.scrollBy(-3)
                } else if (key.name === "pageup") {
                    this.scrollBy(Math.max(4, this.lastViewportHeight - 2))
                } else if (key.name === "pagedown") {
                    this.scrollBy(-Math.max(4, this.lastViewportHeight - 2))
                } else if (key.name === "end") {
                    this.scrollFromBottom = 0
                    this.render()
                }
            }
        }

        stdin.setRawMode(true)
        stdin.resume()
        stdin.on("data", onData)

        return () => {
            if (!active) return
            active = false
            stdin.off("data", onData)
            try {
                stdin.setRawMode(Boolean(wasRaw))
            } catch {
                // ignore
            }
            stdin.pause()
        }
    }

    private findCompletionSuffix(): string {
        if (!this.input.startsWith("/") || this.input.includes(" ") || this.input.includes("\n")) {
            return ""
        }
        const lower = this.input.toLowerCase()
        const match = this.state.completions.find(
            (c) => c.toLowerCase().startsWith(lower) && c.length > this.input.length,
        )
        return match ? match.slice(this.input.length) : ""
    }

    /**
     * Waits for the user to compose & submit a message or trigger a hotkey.
     */
    waitForInput(): Promise<ComposerEvent> {
        const stdin = process.stdin
        this.render()

        return new Promise<ComposerEvent>((resolve) => {
            const wasRaw = stdin.isRaw
            const cleanup = () => {
                stdin.off("data", onData)
                try {
                    stdin.setRawMode(Boolean(wasRaw))
                } catch {
                    // ignore
                }
                stdin.pause()
            }

            const finish = (evt: ComposerEvent) => {
                cleanup()
                resolve(evt)
            }

            const handleKey = (key: KeyEvent) => {
                if (key.name === "paste_start") {
                    this.inBracketedPaste = true
                    return
                }
                if (key.name === "paste_end") {
                    this.inBracketedPaste = false
                    this.render()
                    return
                }

                // Scrolling inside chat viewport
                if (key.name === "wheelup" || (key.ctrl && key.name === "up")) {
                    this.scrollBy(3)
                    return
                }
                if (key.name === "wheeldown" || (key.ctrl && key.name === "down")) {
                    this.scrollBy(-3)
                    return
                }
                if (key.name === "pageup") {
                    this.scrollBy(Math.max(4, this.lastViewportHeight - 2))
                    return
                }
                if (key.name === "pagedown") {
                    this.scrollBy(-Math.max(4, this.lastViewportHeight - 2))
                    return
                }

                // Global hotkeys
                if (key.ctrl && key.name === "c") {
                    finish({ type: "hotkey", action: "exit" })
                    return
                }
                if (key.ctrl && key.name === "k") {
                    finish({ type: "hotkey", action: "model" })
                    return
                }
                if (key.ctrl && key.name === "g") {
                    finish({ type: "hotkey", action: "settings" })
                    return
                }
                if (key.ctrl && key.name === "o") {
                    finish({ type: "hotkey", action: "chats" })
                    return
                }
                if (key.ctrl && key.name === "n") {
                    finish({ type: "hotkey", action: "new" })
                    return
                }
                if (key.ctrl && key.name === "l") {
                    this.scrollFromBottom = 0
                    this.statusMessage = ""
                    this.render()
                    return
                }

                if (key.name === "escape") {
                    if (this.input.length > 0) {
                        this.input = ""
                        this.cursorPos = 0
                        this.historyIdx = -1
                        this.render()
                    } else if (this.scrollFromBottom > 0) {
                        this.scrollFromBottom = 0
                        this.render()
                    }
                    return
                }

                // Tab completion for slash commands & shortcuts
                if (key.name === "tab") {
                    const suffix = this.findCompletionSuffix()
                    if (suffix) {
                        this.input += suffix
                        this.cursorPos = this.input.length
                        this.render()
                    }
                    return
                }

                // Explicit newline: Shift+Enter, Alt+Enter, Ctrl+J, or newline during paste
                if (
                    key.name === "newline" ||
                    (key.ctrl && key.name === "j") ||
                    (this.inBracketedPaste && key.name === "enter")
                ) {
                    this.insertText("\n")
                    this.render()
                    return
                }

                // Enter submits (unless trailing backslash for continuation)
                if (key.name === "enter") {
                    if (this.input.endsWith("\\") && this.cursorPos === this.input.length) {
                        this.input = this.input.slice(0, -1) + "\n"
                        this.cursorPos = this.input.length
                        this.render()
                        return
                    }
                    const text = this.input
                    this.input = ""
                    this.cursorPos = 0
                    this.historyIdx = -1
                    this.historyDraft = ""
                    this.statusMessage = ""
                    this.scrollFromBottom = 0
                    this.render()
                    finish({ type: "submit", text })
                    return
                }

                // Editing keys
                if (key.name === "backspace") {
                    if (this.cursorPos > 0) {
                        this.input =
                            this.input.slice(0, this.cursorPos - 1) +
                            this.input.slice(this.cursorPos)
                        this.cursorPos--
                        this.render()
                    }
                    return
                }
                if (key.name === "delete") {
                    if (this.cursorPos < this.input.length) {
                        this.input =
                            this.input.slice(0, this.cursorPos) +
                            this.input.slice(this.cursorPos + 1)
                        this.render()
                    }
                    return
                }
                if (key.ctrl && key.name === "u") {
                    this.input = ""
                    this.cursorPos = 0
                    this.render()
                    return
                }
                if (key.ctrl && key.name === "w") {
                    const before = this.input.slice(0, this.cursorPos)
                    const trimmed = before.replace(/\S+\s*$/, "")
                    this.input = trimmed + this.input.slice(this.cursorPos)
                    this.cursorPos = trimmed.length
                    this.render()
                    return
                }
                if (key.name === "left") {
                    if (this.cursorPos > 0) {
                        this.cursorPos--
                        this.render()
                    }
                    return
                }
                if (key.name === "right") {
                    if (this.cursorPos < this.input.length) {
                        this.cursorPos++
                        this.render()
                    }
                    return
                }
                if (key.name === "home" || (key.ctrl && key.name === "a")) {
                    const lineStart = this.input.lastIndexOf("\n", this.cursorPos - 1) + 1
                    this.cursorPos = lineStart
                    this.render()
                    return
                }
                if (key.name === "end" || (key.ctrl && key.name === "e")) {
                    if (this.input.length === 0 && this.scrollFromBottom > 0) {
                        this.scrollFromBottom = 0
                        this.render()
                        return
                    }
                    const nextNl = this.input.indexOf("\n", this.cursorPos)
                    this.cursorPos = nextNl === -1 ? this.input.length : nextNl
                    this.render()
                    return
                }

                // Input history on Up / Down
                if (key.name === "up") {
                    const hist = this.state.inputHistory
                    if (hist.length === 0) return
                    if (this.historyIdx === -1) {
                        this.historyDraft = this.input
                        this.historyIdx = hist.length - 1
                    } else if (this.historyIdx > 0) {
                        this.historyIdx--
                    }
                    this.input = hist[this.historyIdx] ?? ""
                    this.cursorPos = this.input.length
                    this.render()
                    return
                }
                if (key.name === "down") {
                    const hist = this.state.inputHistory
                    if (this.historyIdx === -1) return
                    if (this.historyIdx < hist.length - 1) {
                        this.historyIdx++
                        this.input = hist[this.historyIdx] ?? ""
                    } else {
                        this.historyIdx = -1
                        this.input = this.historyDraft
                    }
                    this.cursorPos = this.input.length
                    this.render()
                    return
                }

                if (key.name === "char" && !key.ctrl) {
                    this.insertText(key.text)
                    this.render()
                }
            }

            const onData = (chunk: Buffer) => {
                const keys = parseKeyChunk(chunk)
                for (const key of keys) {
                    handleKey(key)
                }
            }

            stdin.setRawMode(true)
            stdin.resume()
            stdin.on("data", onData)
        })
    }

    private insertText(text: string): void {
        this.input = this.input.slice(0, this.cursorPos) + text + this.input.slice(this.cursorPos)
        this.cursorPos += text.length
        this.statusMessage = ""
    }

    private buildTranscriptLines(contentWidth: number): string[] {
        if (this.entries.length === 0) {
            return this.buildEmptyStateLines(contentWidth)
        }

        const lines: string[] = []
        for (const entry of this.entries) {
            if (entry.kind === "user") {
                lines.push("")
                const attachChips =
                    entry.attachments && entry.attachments.length > 0
                        ? "  " +
                          entry.attachments
                              .map((a) => theme.accent(`[📎 ${a.label} · ${a.lines}L]`))
                              .join(" ")
                        : ""
                lines.push(`${theme.user("You")}${attachChips}`)
                if (entry.shortcutHint) {
                    lines.push(theme.muted(`  ↳ ${truncatePlain(entry.shortcutHint, contentWidth - 4)}`))
                }
                for (const wrapped of wrapAnsiText(entry.text, contentWidth - 2)) {
                    lines.push(`  ${wrapped}`)
                }
            } else if (entry.kind === "assistant") {
                lines.push("")
                const tag = entry.streaming ? theme.muted(" · streaming") : ""
                lines.push(`${theme.assistant(`AI (${shortModelName(entry.model)})`)}${tag}`)

                if (entry.reasoning && this.state.showReasoning) {
                    lines.push(theme.muted("  ── reasoning ──"))
                    for (const rLine of wrapAnsiText(entry.reasoning, contentWidth - 4)) {
                        lines.push(`  ${theme.muted(theme.italic(rLine))}`)
                    }
                    lines.push(theme.muted("  ───────────────"))
                }

                if (entry.content) {
                    const rendered = renderMarkdown(entry.content, this.state.renderMarkdown)
                    for (const aLine of wrapAnsiText(rendered, contentWidth - 2)) {
                        lines.push(`  ${aLine}`)
                    }
                } else if (entry.streaming) {
                    const sp = theme.accent(SPINNER_FRAMES[this.spinnerIdx])
                    lines.push(`  ${sp} ${theme.muted("Thinking...")}`)
                }

                if (entry.cancelled) {
                    lines.push(`  ${theme.warn("[cancelled]")}`)
                }
                if (entry.meta) {
                    lines.push(`  ${theme.muted(entry.meta)}`)
                }
            } else if (entry.kind === "system") {
                lines.push("")
                const styleFn =
                    entry.tone === "error"
                        ? theme.error
                        : entry.tone === "warn"
                          ? theme.warn
                          : entry.tone === "success"
                            ? theme.success
                            : theme.muted
                for (const sLine of wrapAnsiText(entry.text, contentWidth - 2)) {
                    lines.push(`  ${styleFn(sLine)}`)
                }
            }
        }
        lines.push("")
        return lines
    }

    private buildEmptyStateLines(contentWidth: number): string[] {
        const lines: string[] = [
            "",
            `  ${theme.brand(`PixAI v${pkg.version}`)}  ${theme.muted("— Full-Screen OpenRouter Terminal Chat")}`,
            "",
            `  ${theme.muted("Active model:")}  ${theme.accent(this.state.model)}`,
            `  ${theme.muted("Current chat:")}  ${theme.bold(this.state.session.title)}`,
            "",
        ]

        if (this.state.apiKeyMissing) {
            lines.push(
                `  ${theme.warn("! No OpenRouter API key set. Press Ctrl+G (or /settings) to configure.")}`,
            )
            lines.push("")
        }

        const tips = [
            [`Ctrl+K  or  /model`, "Browse live OpenRouter models (fuzzy search, pricing, ★ favorites)"],
            [`Ctrl+G  or  /settings`, "API key, temperature, max tokens, reasoning, shortcuts, UI toggles"],
            [`Ctrl+O  or  /chats`, "Browse, search, resume, rename, pin, export, or delete saved chats"],
            [`Ctrl+N  or  /new`, "Start a brand-new chat (previous chat stays saved in SQLite)"],
            [`@file  or  @clipboard`, "Attach local files or clipboard contents inline in any prompt"],
            [`/t, /w, /ts, /lin ...`, "Use customizable prompt shortcuts (type /shortcuts or /? for all)"],
        ]

        for (const [cmd, desc] of tips) {
            const left = theme.accent(cmd.padEnd(24))
            const wrappedDesc = wrapAnsiText(desc, Math.max(20, contentWidth - 28))
            lines.push(`  ${left}${theme.muted(wrappedDesc[0] ?? "")}`)
            for (let i = 1; i < wrappedDesc.length; i++) {
                lines.push(`  ${" ".repeat(24)}${theme.muted(wrappedDesc[i])}`)
            }
        }

        lines.push("")
        return lines
    }

    private buildComposerLines(columns: number): {
        lines: string[]
        cursorRowOffset: number
        cursorCol: number
    } {
        const prefix = " › "
        const contPrefix = "   "
        const textWidth = Math.max(16, columns - prefix.length - 1)
        const ghost = this.findCompletionSuffix()

        if (this.input.length === 0) {
            const placeholder = this.streamingActive
                ? theme.muted("Generating... press Esc or Ctrl+C to cancel (PgUp/PgDn to scroll)")
                : theme.muted("Ask anything, type / for commands, or @file to attach...")
            return {
                lines: [` ${theme.accent("›")} ${placeholder}`],
                cursorRowOffset: 0,
                cursorCol: prefix.length + 1,
            }
        }

        // Split input into visual lines while tracking exact cursor (row, col)
        const rawLines = this.input.split("\n")
        interface VisualRow {
            text: string
            isFirst: boolean
            isLast: boolean
        }
        const visualRows: VisualRow[] = []
        let cursorRow = 0
        let cursorColInText = 0
        let charIdx = 0

        for (let r = 0; r < rawLines.length; r++) {
            const raw = rawLines[r]
            const lineStart = charIdx
            const lineEnd = charIdx + raw.length

            if (raw.length === 0) {
                if (this.cursorPos === lineStart) {
                    cursorRow = visualRows.length
                    cursorColInText = 0
                }
                visualRows.push({ text: "", isFirst: r === 0, isLast: r === rawLines.length - 1 })
            } else {
                for (let offset = 0; offset < raw.length; offset += textWidth) {
                    const seg = raw.slice(offset, offset + textWidth)
                    const segStart = lineStart + offset
                    const segEnd = segStart + seg.length
                    if (
                        this.cursorPos >= segStart &&
                        (this.cursorPos < segEnd ||
                            (this.cursorPos === segEnd && segEnd === lineEnd))
                    ) {
                        cursorRow = visualRows.length
                        cursorColInText = this.cursorPos - segStart
                    }
                    visualRows.push({
                        text: seg,
                        isFirst: r === 0 && offset === 0,
                        isLast: r === rawLines.length - 1 && offset + textWidth >= raw.length,
                    })
                }
            }

            charIdx = lineEnd + 1 // +1 for \n
        }

        const maxVisibleComposerRows = 5
        let startRow = 0
        if (visualRows.length > maxVisibleComposerRows) {
            startRow = Math.max(
                0,
                Math.min(
                    visualRows.length - maxVisibleComposerRows,
                    cursorRow - maxVisibleComposerRows + 1,
                ),
            )
        }
        const visibleSlice = visualRows.slice(startRow, startRow + maxVisibleComposerRows)
        const lines = visibleSlice.map((vr, idx) => {
            const lead = vr.isFirst ? ` ${theme.accent("›")} ` : contPrefix
            const suffix =
                vr.isLast && ghost && startRow + idx === visualRows.length - 1
                    ? theme.muted(truncatePlain(ghost, Math.max(0, textWidth - vr.text.length)))
                    : ""
            return `${lead}${vr.text}${suffix}`
        })

        return {
            lines,
            cursorRowOffset: Math.max(0, cursorRow - startRow),
            cursorCol: prefix.length + 1 + Math.min(textWidth - 1, cursorColInText),
        }
    }

    render(): void {
        if (!fullScreen.isActive()) return
        const { columns, rows } = getTerminalSize()
        const contentWidth = Math.max(24, columns - 3)

        // 1. Composer rows (bottom section)
        const composer = this.buildComposerLines(columns)
        const headerRows = 1
        const dividerRows = 1
        const footerRows = 1
        const viewportHeight = Math.max(
            3,
            rows - headerRows - dividerRows - composer.lines.length - footerRows,
        )
        this.lastViewportHeight = viewportHeight

        // 2. Transcript rows + scroll clamping
        const allLines = this.buildTranscriptLines(contentWidth)
        this.totalWrappedLines = allLines.length
        const maxScroll = Math.max(0, allLines.length - viewportHeight)
        if (this.scrollFromBottom > maxScroll) this.scrollFromBottom = maxScroll

        const endIdx = allLines.length - this.scrollFromBottom
        const startIdx = Math.max(0, endIdx - viewportHeight)
        const visibleTranscript = allLines.slice(startIdx, endIdx)

        // 3. Top Header Bar (full width)
        const msgCount = this.entries.filter((e) => e.kind === "user" || e.kind === "assistant").length
        const costStr = formatUsd(this.state.session.totalCostUsd) || "$0.00"
        const rightHeader = ` ${costStr} · ${msgCount} msg${msgCount === 1 ? "" : "s"}  `
        const titleBudget = Math.max(12, columns - rightHeader.length - 36)
        const leftHeader = `  PixAI v${pkg.version}  │  ${shortModelName(this.state.model)}  │  ${truncatePlain(this.state.session.title, titleBudget)}`
        const headerGap = Math.max(1, columns - leftHeader.length - rightHeader.length)
        const headerLine = theme.headerBar(
            truncatePlain(`${leftHeader}${" ".repeat(headerGap)}${rightHeader}`, columns),
        )

        // 4. Viewport rows with right-edge scrollbar
        const hasScroll = allLines.length > viewportHeight
        const thumbSize = hasScroll
            ? Math.max(1, Math.round((viewportHeight / allLines.length) * viewportHeight))
            : 0
        const thumbTop = hasScroll
            ? Math.min(
                  viewportHeight - thumbSize,
                  Math.round((startIdx / Math.max(1, maxScroll)) * (viewportHeight - thumbSize)),
              )
            : 0

        const viewportLines: string[] = []
        for (let r = 0; r < viewportHeight; r++) {
            const line = visibleTranscript[r] ?? ""
            const padded = padAnsi(line, columns - 2)
            const bar = hasScroll
                ? r >= thumbTop && r < thumbTop + thumbSize
                    ? theme.accent("┃")
                    : theme.muted("│")
                : " "
            viewportLines.push(`${padded} ${bar}`)
        }

        // 5. Middle Status / Divider line
        let statusTag = ""
        if (this.streamingActive) {
            const sp = SPINNER_FRAMES[this.spinnerIdx]
            const elapsed = formatDuration(Date.now() - this.streamStartedAt)
            statusTag = ` ${sp} Streaming ${shortModelName(this.state.model)} (${elapsed}) · Esc/Ctrl+C to cancel `
            if (this.scrollFromBottom > 0) {
                statusTag += "· ↓ PgDn to follow "
            }
        } else if (this.statusMessage) {
            statusTag = ` ${truncatePlain(this.statusMessage, Math.max(20, columns - 12))} `
        } else if (this.scrollFromBottom > 0) {
            statusTag = ` ↑ Scrolled ${this.scrollFromBottom}L · PgDn/End to return `
        }

        let dividerLine: string
        if (statusTag) {
            const styledTag = this.streamingActive
                ? theme.accent(statusTag)
                : this.statusTone === "error"
                  ? theme.error(statusTag)
                  : this.statusTone === "warn"
                    ? theme.warn(statusTag)
                    : this.statusTone === "success"
                      ? theme.success(statusTag)
                      : theme.accent(statusTag)
            const rem = Math.max(0, columns - statusTag.length - 2)
            dividerLine = `${theme.muted("──")}${styledTag}${theme.muted("─".repeat(rem))}`
        } else {
            dividerLine = theme.muted("─".repeat(columns))
        }

        // 6. Bottom Keybinding Footer Bar (full width)
        const footerText =
            "  ^K Models  ^G Settings  ^O Chats  ^N New  Tab Complete  ^J Newline  PgUp/Dn Scroll  /? Help  ^C Quit"
        const footerLine = theme.footerBar(padAnsi(truncatePlain(footerText, columns), columns))

        // Assemble full frame
        const frame: string[] = [
            headerLine,
            ...viewportLines,
            dividerLine,
            ...composer.lines,
            footerLine,
        ]

        // Position hardware cursor in composer when waiting for user input
        const cursor: CursorPosition | null = this.streamingActive
            ? null
            : {
                  row: headerRows + viewportHeight + dividerRows + composer.cursorRowOffset + 1,
                  col: composer.cursorCol,
              }

        fullScreen.renderFrame(frame, cursor)
    }
}
