import * as readline from "readline/promises"
import { fullScreen } from "./screen"
import { padAnsi, theme, truncatePlain } from "./theme"

export interface MouseEventInfo {
    action: "down" | "drag" | "up" | "wheelup" | "wheeldown"
    col: number
    row: number
}

export interface KeyEvent {
    name: string
    ctrl: boolean
    shift: boolean
    text: string
    mouse?: MouseEventInfo
}

export function parseKeyChunk(chunk: Buffer): KeyEvent[] {
    const str = chunk.toString("utf8")
    const events: KeyEvent[] = []
    let i = 0

    while (i < str.length) {
        const ch = str[i]
        const code = str.charCodeAt(i)

        // Escape sequences
        if (ch === "\x1b") {
            const rest = str.slice(i)

            // Bracketed paste markers
            if (rest.startsWith("\x1b[200~")) {
                events.push({ name: "paste_start", ctrl: false, shift: false, text: "" })
                i += 6
                continue
            }
            if (rest.startsWith("\x1b[201~")) {
                events.push({ name: "paste_end", ctrl: false, shift: false, text: "" })
                i += 6
                continue
            }

            // SGR Mouse events: \x1b[<btn;x;yM or m
            const mouseMatch = rest.match(/^\x1b\[<(\d+);(\d+);(\d+)([Mm])/)
            if (mouseMatch) {
                const btn = Number(mouseMatch[1])
                const col = Number(mouseMatch[2])
                const row = Number(mouseMatch[3])
                const kind = mouseMatch[4]
                if (kind === "M") {
                    if (btn === 64) {
                        events.push({
                            name: "wheelup",
                            ctrl: false,
                            shift: false,
                            text: "",
                            mouse: { action: "wheelup", col, row },
                        })
                    } else if (btn === 65) {
                        events.push({
                            name: "wheeldown",
                            ctrl: false,
                            shift: false,
                            text: "",
                            mouse: { action: "wheeldown", col, row },
                        })
                    } else if (btn === 0) {
                        events.push({
                            name: "mousedown",
                            ctrl: false,
                            shift: false,
                            text: "",
                            mouse: { action: "down", col, row },
                        })
                    } else if (btn === 32) {
                        events.push({
                            name: "mousedrag",
                            ctrl: false,
                            shift: false,
                            text: "",
                            mouse: { action: "drag", col, row },
                        })
                    }
                } else if (kind === "m" && btn === 0) {
                    events.push({
                        name: "mouseup",
                        ctrl: false,
                        shift: false,
                        text: "",
                        mouse: { action: "up", col, row },
                    })
                }
                i += mouseMatch[0].length
                continue
            }

            // F2 key (\x1bOQ or \x1b[12~)
            if (rest.startsWith("\x1bOQ") || rest.startsWith("\x1b[12~")) {
                events.push({ name: "f2", ctrl: false, shift: false, text: "" })
                i += rest.startsWith("\x1bOQ") ? 3 : 5
                continue
            }

            // Shift+Enter / Alt+Enter for multi-line input
            if (rest.startsWith("\x1b[13;2u") || rest.startsWith("\x1b[27;2;13~")) {
                events.push({ name: "newline", ctrl: false, shift: true, text: "\n" })
                i += rest.startsWith("\x1b[13;2u") ? 7 : 10
                continue
            }
            if (rest.startsWith("\x1b\r") || rest.startsWith("\x1b\n")) {
                events.push({ name: "newline", ctrl: false, shift: false, text: "\n" })
                i += 2
                continue
            }

            // Modified cursor/navigation keys: \x1b[1;<mod><A|B|C|D|H|F>
            // xterm modifier bits: bit0=Shift (2), bit1=Alt (3), bit2=Ctrl (5), Ctrl+Shift (6)
            const modNavMatch = rest.match(/^\x1b\[1;(\d+)([ABCDHF])/)
            if (modNavMatch) {
                const modBits = Number(modNavMatch[1]) - 1
                const shift = (modBits & 1) !== 0
                const ctrl = (modBits & 4) !== 0
                const dirMap: Record<string, string> = {
                    A: "up",
                    B: "down",
                    C: "right",
                    D: "left",
                    H: "home",
                    F: "end",
                }
                events.push({ name: dirMap[modNavMatch[2]], ctrl, shift, text: "" })
                i += modNavMatch[0].length
                continue
            }

            // rxvt/Windows Shift+Home / Shift+End variants (\x1b[1;2~, \x1b[4;2~)
            const modTildeMatch = rest.match(/^\x1b\[([14]);(\d+)~/)
            if (modTildeMatch) {
                const modBits = Number(modTildeMatch[2]) - 1
                const shift = (modBits & 1) !== 0
                const ctrl = (modBits & 4) !== 0
                events.push({
                    name: modTildeMatch[1] === "1" ? "home" : "end",
                    ctrl,
                    shift,
                    text: "",
                })
                i += modTildeMatch[0].length
                continue
            }

            if (rest.startsWith("\x1b[A") || rest.startsWith("\x1bOA")) {
                events.push({ name: "up", ctrl: false, shift: false, text: "" })
                i += 3
                continue
            }
            if (rest.startsWith("\x1b[B") || rest.startsWith("\x1bOB")) {
                events.push({ name: "down", ctrl: false, shift: false, text: "" })
                i += 3
                continue
            }
            if (rest.startsWith("\x1b[C") || rest.startsWith("\x1bOC")) {
                events.push({ name: "right", ctrl: false, shift: false, text: "" })
                i += 3
                continue
            }
            if (rest.startsWith("\x1b[D") || rest.startsWith("\x1bOD")) {
                events.push({ name: "left", ctrl: false, shift: false, text: "" })
                i += 3
                continue
            }
            if (rest.startsWith("\x1b[Z")) {
                events.push({ name: "tab", ctrl: false, shift: true, text: "" })
                i += 3
                continue
            }
            if (rest.startsWith("\x1b[3~")) {
                events.push({ name: "delete", ctrl: false, shift: false, text: "" })
                i += 4
                continue
            }
            if (rest.startsWith("\x1b[5~")) {
                events.push({ name: "pageup", ctrl: false, shift: false, text: "" })
                i += 4
                continue
            }
            if (rest.startsWith("\x1b[6~")) {
                events.push({ name: "pagedown", ctrl: false, shift: false, text: "" })
                i += 4
                continue
            }
            if (rest.startsWith("\x1b[H") || rest.startsWith("\x1b[1~")) {
                events.push({ name: "home", ctrl: false, shift: false, text: "" })
                i += rest.startsWith("\x1b[1~") ? 4 : 3
                continue
            }
            if (rest.startsWith("\x1b[F") || rest.startsWith("\x1b[4~")) {
                events.push({ name: "end", ctrl: false, shift: false, text: "" })
                i += rest.startsWith("\x1b[4~") ? 4 : 3
                continue
            }
            // Skip unknown CSI sequence so it doesn't pollute text
            const csiMatch = rest.match(/^\x1b\[[0-9;?]*[ -/]*[@-~]/)
            if (csiMatch) {
                i += csiMatch[0].length
                continue
            }
            events.push({ name: "escape", ctrl: false, shift: false, text: "" })
            i += 1
            continue
        }

        if (code === 13) {
            if (str.charCodeAt(i + 1) === 10) i++
            events.push({ name: "enter", ctrl: false, shift: false, text: "" })
            i++
            continue
        }
        if (code === 10) {
            // Ctrl+J / LF
            events.push({ name: "j", ctrl: true, shift: false, text: "\n" })
            i++
            continue
        }
        if (code === 9) {
            events.push({ name: "tab", ctrl: false, shift: false, text: "" })
            i++
            continue
        }
        if (code === 127 || code === 8) {
            events.push({ name: "backspace", ctrl: false, shift: false, text: "" })
            i++
            continue
        }
        // Ctrl+A .. Ctrl+Z (1..26)
        if (code >= 1 && code <= 26) {
            const letter = String.fromCharCode(code + 96)
            events.push({ name: letter, ctrl: true, shift: false, text: "" })
            i++
            continue
        }

        if (code >= 32) {
            events.push({ name: "char", ctrl: false, shift: false, text: ch })
        }
        i++
    }

    return events
}

export function findPrevWordBoundary(text: string, pos: number): number {
    let i = Math.max(0, Math.min(pos, text.length))
    while (i > 0 && /\s/.test(text[i - 1])) i--
    if (i > 0 && /\w/.test(text[i - 1])) {
        while (i > 0 && /\w/.test(text[i - 1])) i--
    } else if (i > 0) {
        while (i > 0 && !/\s/.test(text[i - 1]) && !/\w/.test(text[i - 1])) i--
    }
    return i
}

export function findNextWordBoundary(text: string, pos: number): number {
    let i = Math.max(0, Math.min(pos, text.length))
    if (i < text.length && /\w/.test(text[i])) {
        while (i < text.length && /\w/.test(text[i])) i++
    } else if (i < text.length && !/\s/.test(text[i])) {
        while (i < text.length && !/\s/.test(text[i]) && !/\w/.test(text[i])) i++
    }
    while (i < text.length && /\s/.test(text[i])) i++
    return i
}

export function isInteractiveTty(): boolean {
    return Boolean(process.stdin.isTTY && process.stdout.isTTY && typeof process.stdin.setRawMode === "function")
}

export function buildCenteredDialogFrame(
    title: string,
    bodyLines: string[],
    footerHint: string,
    maxWidth = 88,
): { lines: string[]; boxTop: number; boxLeft: number; innerWidth: number } {
    const { columns, rows } = fullScreen.getSize()
    const boxWidth = Math.min(Math.max(44, columns - 6), maxWidth)
    const innerWidth = boxWidth - 4
    const boxHeight = bodyLines.length + 5
    const topPad = Math.max(1, Math.floor((rows - boxHeight) / 2))
    const leftPad = Math.max(0, Math.floor((columns - boxWidth) / 2))
    const padStr = " ".repeat(leftPad)

    const lines: string[] = []

    // Top bar
    lines.push(theme.headerBar(padAnsi(`  Pixie  │  ${title}`, columns)))
    for (let r = 1; r < topPad; r++) lines.push("")

    lines.push(`${padStr}${theme.accent(`┌${"─".repeat(boxWidth - 2)}┐`)}`)
    lines.push(
        `${padStr}${theme.accent("│")} ${theme.brand(padAnsi(truncatePlain(title, innerWidth), innerWidth))} ${theme.accent("│")}`,
    )
    lines.push(`${padStr}${theme.accent(`├${"─".repeat(boxWidth - 2)}┤`)}`)

    for (const body of bodyLines) {
        lines.push(`${padStr}${theme.accent("│")} ${padAnsi(body, innerWidth)} ${theme.accent("│")}`)
    }

    lines.push(`${padStr}${theme.accent(`├${"─".repeat(boxWidth - 2)}┤`)}`)
    lines.push(
        `${padStr}${theme.accent("│")} ${theme.muted(padAnsi(truncatePlain(footerHint, innerWidth), innerWidth))} ${theme.accent("│")}`,
    )
    lines.push(`${padStr}${theme.accent(`└${"─".repeat(boxWidth - 2)}┘`)}`)

    while (lines.length < rows) lines.push("")
    return { lines, boxTop: topPad, boxLeft: leftPad, innerWidth }
}

export interface PromptTextOptions {
    defaultValue?: string
    mask?: boolean
    hint?: string
    allowEmpty?: boolean
    subtitle?: string
}

export async function promptText(
    label: string,
    options: PromptTextOptions = {},
): Promise<string | null> {
    if (!isInteractiveTty()) {
        const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
        try {
            const suffix = options.defaultValue && !options.mask ? ` [${options.defaultValue}]` : ""
            const ans = await rl.question(`${label}${suffix}: `)
            const trimmed = ans.trim()
            return trimmed || options.defaultValue || ""
        } finally {
            rl.close()
        }
    }

    const stdin = process.stdin
    const stdout = process.stdout
    let value = options.mask ? "" : (options.defaultValue ?? "")
    let cursorPos = value.length
    let selectionAnchor: number | null = null
    const hintText = options.hint ? ` (${options.hint})` : ""

    const getSelection = (): [number, number] | null => {
        if (selectionAnchor === null || selectionAnchor === cursorPos) return null
        return selectionAnchor < cursorPos
            ? [selectionAnchor, cursorPos]
            : [cursorPos, selectionAnchor]
    }

    const replaceSelection = (insert: string): void => {
        const sel = getSelection()
        if (sel) {
            value = value.slice(0, sel[0]) + insert + value.slice(sel[1])
            cursorPos = sel[0] + insert.length
            selectionAnchor = null
        } else {
            value = value.slice(0, cursorPos) + insert + value.slice(cursorPos)
            cursorPos += insert.length
        }
    }

    const moveCursor = (nextPos: number, extendSelection: boolean): void => {
        const clamped = Math.max(0, Math.min(value.length, nextPos))
        if (extendSelection) {
            if (selectionAnchor === null) selectionAnchor = cursorPos
            cursorPos = clamped
            if (selectionAnchor === cursorPos) selectionAnchor = null
        } else {
            selectionAnchor = null
            cursorPos = clamped
        }
    }

    const formatWithSelection = (text: string, viewStart: number, viewLen: number): string => {
        const viewEnd = viewStart + viewLen
        const visible = text.slice(viewStart, viewEnd)
        const sel = getSelection()
        if (!sel) return visible
        const s0 = Math.max(0, sel[0] - viewStart)
        const s1 = Math.min(visible.length, sel[1] - viewStart)
        if (s0 >= s1) return visible
        return (
            visible.slice(0, s0) +
            theme.highlightRow(visible.slice(s0, s1)) +
            visible.slice(s1)
        )
    }

    const render = () => {
        const display = options.mask ? "*".repeat(value.length) : value

        if (fullScreen.isActive()) {
            const body: string[] = []
            if (options.subtitle) {
                body.push(theme.muted(options.subtitle))
                body.push("")
            }
            const promptLine = `${theme.bold(label)}${theme.muted(hintText)}`
            body.push(promptLine)
            body.push("")

            const { columns } = fullScreen.getSize()
            const innerWidth = Math.min(Math.max(44, columns - 6), 88) - 4
            const inputWidth = Math.max(10, innerWidth - 2)
            let viewStart = 0
            if (display.length > inputWidth) {
                viewStart = Math.max(0, cursorPos - inputWidth + 1)
            }
            const relCursor = cursorPos - viewStart
            const visibleStyled = formatWithSelection(display, viewStart, inputWidth)
            body.push(`${theme.accent("›")} ${visibleStyled}`)

            const frame = buildCenteredDialogFrame(
                label,
                body,
                "Enter Confirm · Shift+←/→ Select · Ctrl+A Select All · Esc Cancel",
            )
            const inputRow = frame.boxTop + 3 + body.length // 1-indexed
            const inputCol = frame.boxLeft + 5 + relCursor // 1-indexed
            fullScreen.renderFrame(frame.lines, { row: inputRow, col: inputCol })
            return
        }

        stdout.write(
            `\r\x1b[2K${theme.accent("?")} ${theme.bold(label)}${theme.muted(hintText)}: ${formatWithSelection(display, 0, display.length)}`,
        )
    }

    return new Promise<string | null>((resolve) => {
        const wasRaw = stdin.isRaw
        const unsubResize = fullScreen.isActive() ? fullScreen.onResize(render) : () => {}

        const cleanup = () => {
            unsubResize()
            stdin.off("data", onData)
            try {
                stdin.setRawMode(Boolean(wasRaw))
            } catch {
                // ignore
            }
            stdin.pause()
        }

        const onData = (chunk: Buffer) => {
            const keys = parseKeyChunk(chunk)
            for (const key of keys) {
                if (key.name === "escape" || (key.ctrl && key.name === "c")) {
                    cleanup()
                    if (!fullScreen.isActive()) stdout.write("\n")
                    resolve(null)
                    return
                }
                if (key.name === "enter") {
                    if (!value.trim() && !options.allowEmpty && !options.defaultValue) {
                        continue
                    }
                    cleanup()
                    if (!fullScreen.isActive()) stdout.write("\n")
                    resolve(value)
                    return
                }
                if (key.ctrl && key.name === "a") {
                    if (value.length > 0) {
                        selectionAnchor = 0
                        cursorPos = value.length
                        render()
                    }
                    continue
                }
                if (key.name === "left") {
                    const sel = getSelection()
                    if (!key.shift && !key.ctrl && sel) {
                        moveCursor(sel[0], false)
                    } else {
                        const target = key.ctrl
                            ? findPrevWordBoundary(value, cursorPos)
                            : cursorPos - 1
                        moveCursor(target, key.shift)
                    }
                    render()
                    continue
                }
                if (key.name === "right") {
                    const sel = getSelection()
                    if (!key.shift && !key.ctrl && sel) {
                        moveCursor(sel[1], false)
                    } else {
                        const target = key.ctrl
                            ? findNextWordBoundary(value, cursorPos)
                            : cursorPos + 1
                        moveCursor(target, key.shift)
                    }
                    render()
                    continue
                }
                if (key.name === "home") {
                    moveCursor(0, key.shift)
                    render()
                    continue
                }
                if (key.name === "end" || (key.ctrl && key.name === "e")) {
                    moveCursor(value.length, key.shift)
                    render()
                    continue
                }
                if (key.name === "backspace") {
                    if (getSelection()) {
                        replaceSelection("")
                        render()
                    } else if (cursorPos > 0) {
                        value = value.slice(0, cursorPos - 1) + value.slice(cursorPos)
                        cursorPos--
                        render()
                    }
                    continue
                }
                if (key.name === "delete") {
                    if (getSelection()) {
                        replaceSelection("")
                        render()
                    } else if (cursorPos < value.length) {
                        value = value.slice(0, cursorPos) + value.slice(cursorPos + 1)
                        render()
                    }
                    continue
                }
                if (key.ctrl && key.name === "u") {
                    value = ""
                    cursorPos = 0
                    selectionAnchor = null
                    render()
                    continue
                }
                if (key.name === "char") {
                    replaceSelection(key.text)
                    render()
                }
            }
        }

        stdin.setRawMode(true)
        stdin.resume()
        stdin.on("data", onData)
        render()
    })
}

export async function promptConfirm(question: string, defaultYes = false): Promise<boolean> {
    const hint = defaultYes ? "Y/n" : "y/N"
    if (!isInteractiveTty()) {
        const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
        try {
            const ans = (await rl.question(`${question} [${hint}]: `)).trim().toLowerCase()
            if (!ans) return defaultYes
            return ans === "y" || ans === "yes"
        } finally {
            rl.close()
        }
    }

    const stdin = process.stdin
    const stdout = process.stdout

    const render = () => {
        if (fullScreen.isActive()) {
            const yesBadge = defaultYes ? theme.highlightRow(" Yes (Y) ") : theme.muted(" Yes (Y) ")
            const noBadge = !defaultYes ? theme.highlightRow(" No (N) ") : theme.muted(" No (N) ")
            const frame = buildCenteredDialogFrame(
                "Confirm",
                [question, "", `  ${yesBadge}    ${noBadge}`],
                `Press Y or N · Enter defaults to ${defaultYes ? "Yes" : "No"} · Esc Cancel`,
            )
            fullScreen.renderFrame(frame.lines, null)
            return
        }
        stdout.write(`${theme.warn("?")} ${question} ${theme.muted(`[${hint}]`)} `)
    }

    return new Promise<boolean>((resolve) => {
        const wasRaw = stdin.isRaw
        const unsubResize = fullScreen.isActive() ? fullScreen.onResize(render) : () => {}

        const cleanup = () => {
            unsubResize()
            stdin.off("data", onData)
            try {
                stdin.setRawMode(Boolean(wasRaw))
            } catch {
                // ignore
            }
            stdin.pause()
        }

        const onData = (chunk: Buffer) => {
            const keys = parseKeyChunk(chunk)
            for (const key of keys) {
                if (key.name === "escape" || (key.ctrl && key.name === "c")) {
                    cleanup()
                    if (!fullScreen.isActive()) stdout.write("no\n")
                    resolve(false)
                    return
                }
                if (key.name === "enter") {
                    cleanup()
                    if (!fullScreen.isActive()) stdout.write(`${defaultYes ? "yes" : "no"}\n`)
                    resolve(defaultYes)
                    return
                }
                if (key.name === "char") {
                    const ch = key.text.toLowerCase()
                    if (ch === "y") {
                        cleanup()
                        if (!fullScreen.isActive()) stdout.write("yes\n")
                        resolve(true)
                        return
                    }
                    if (ch === "n") {
                        cleanup()
                        if (!fullScreen.isActive()) stdout.write("no\n")
                        resolve(false)
                        return
                    }
                }
            }
        }

        stdin.setRawMode(true)
        stdin.resume()
        stdin.on("data", onData)
        render()
    })
}

export async function showFullScreenMessage(
    title: string,
    bodyLines: string[],
    footerHint = "Press any key to continue",
    maxWidth = 88,
): Promise<void> {
    if (!fullScreen.isActive() || !isInteractiveTty()) {
        console.log(`\n${theme.brand(title)}`)
        for (const l of bodyLines) console.log(l)
        return
    }

    const stdin = process.stdin
    const render = () => {
        const frame = buildCenteredDialogFrame(title, bodyLines, footerHint, maxWidth)
        fullScreen.renderFrame(frame.lines, null)
    }

    return new Promise<void>((resolve) => {
        const wasRaw = stdin.isRaw
        const unsubResize = fullScreen.onResize(render)
        const cleanup = () => {
            unsubResize()
            stdin.off("data", onData)
            try {
                stdin.setRawMode(Boolean(wasRaw))
            } catch {
                // ignore
            }
            stdin.pause()
        }
        const onData = (chunk: Buffer) => {
            const keys = parseKeyChunk(chunk)
            if (keys.some((k) => k.name !== "wheelup" && k.name !== "wheeldown")) {
                cleanup()
                resolve()
            }
        }
        stdin.setRawMode(true)
        stdin.resume()
        stdin.on("data", onData)
        render()
    })
}

export function watchCancelKey(onCancel: () => void): () => void {
    if (!isInteractiveTty()) {
        const handler = () => onCancel()
        process.once("SIGINT", handler)
        return () => process.off("SIGINT", handler)
    }

    const stdin = process.stdin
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
