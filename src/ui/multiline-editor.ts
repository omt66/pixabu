import { readClipboard, writeClipboard } from "./clipboard"
import { fullScreen } from "./screen"
import {
    findNextWordBoundary,
    findPrevWordBoundary,
    isInteractiveTty,
    parseKeyChunk,
    promptText,
    type KeyEvent,
} from "./terminal"
import { getTerminalSize, padAnsi, theme, truncatePlain } from "./theme"

export interface MultilineVisualRow {
    text: string
    lineNum: number | null // 1-indexed on first wrapped segment of a logical line, null on continuations
    startOffset: number
    endOffset: number
}

export interface MultilineLayout {
    rows: MultilineVisualRow[]
    cursorVisualRow: number
    cursorVisualCol: number
    logicalLine: number // 1-indexed
    logicalCol: number // 1-indexed
    totalLogicalLines: number
}

/**
 * Computes wrapped visual rows and exact cursor coordinates for a multi-line text buffer.
 */
export function layoutMultilineText(
    text: string,
    cursorPos: number,
    textWidth: number,
): MultilineLayout {
    const safeWidth = Math.max(8, textWidth)
    const clampedCursor = Math.max(0, Math.min(text.length, cursorPos))
    const logicalLines = text.split("\n")
    const rows: MultilineVisualRow[] = []

    let cursorVisualRow = 0
    let cursorVisualCol = 0
    let logicalLine = 1
    let logicalCol = 1
    let charIdx = 0

    for (let li = 0; li < logicalLines.length; li++) {
        const line = logicalLines[li]
        const lineStart = charIdx
        const lineEnd = charIdx + line.length

        if (clampedCursor >= lineStart && clampedCursor <= lineEnd) {
            logicalLine = li + 1
            logicalCol = clampedCursor - lineStart + 1
        }

        if (line.length === 0) {
            if (clampedCursor === lineStart) {
                cursorVisualRow = rows.length
                cursorVisualCol = 0
            }
            rows.push({
                text: "",
                lineNum: li + 1,
                startOffset: lineStart,
                endOffset: lineStart,
            })
        } else {
            for (let offset = 0; offset < line.length; offset += safeWidth) {
                const seg = line.slice(offset, offset + safeWidth)
                const segStart = lineStart + offset
                const segEnd = segStart + seg.length
                const isLastSeg = offset + safeWidth >= line.length

                if (
                    clampedCursor >= segStart &&
                    (clampedCursor < segEnd || (isLastSeg && clampedCursor === segEnd))
                ) {
                    cursorVisualRow = rows.length
                    cursorVisualCol = clampedCursor - segStart
                }

                rows.push({
                    text: seg,
                    lineNum: offset === 0 ? li + 1 : null,
                    startOffset: segStart,
                    endOffset: segEnd,
                })
            }
        }

        charIdx = lineEnd + 1 // +1 for \n
    }

    return {
        rows,
        cursorVisualRow,
        cursorVisualCol,
        logicalLine,
        logicalCol,
        totalLogicalLines: logicalLines.length,
    }
}

export interface MultilineEditorOptions {
    defaultValue?: string
    subtitle?: string
    allowEmpty?: boolean
}

export async function promptMultilineText(
    title: string,
    options: MultilineEditorOptions = {},
): Promise<string | null> {
    if (!isInteractiveTty() || !fullScreen.isActive()) {
        return promptText(title, {
            defaultValue: options.defaultValue,
            allowEmpty: options.allowEmpty,
            subtitle: options.subtitle,
        })
    }

    const stdin = process.stdin
    let value = (options.defaultValue ?? "").replace(/\r\n/g, "\n")
    let cursorPos = value.length
    let selectionAnchor: number | null = null
    let scrollTop = 0
    let statusMessage = ""
    let lastViewportHeight = 10

    const getSelection = (): [number, number] | null => {
        if (selectionAnchor === null || selectionAnchor === cursorPos) return null
        return selectionAnchor < cursorPos
            ? [selectionAnchor, cursorPos]
            : [cursorPos, selectionAnchor]
    }

    const moveCursor = (nextPos: number, extend: boolean): void => {
        const clamped = Math.max(0, Math.min(value.length, nextPos))
        if (extend) {
            if (selectionAnchor === null) selectionAnchor = cursorPos
            cursorPos = clamped
            if (selectionAnchor === cursorPos) selectionAnchor = null
        } else {
            selectionAnchor = null
            cursorPos = clamped
        }
        statusMessage = ""
    }

    const replaceSelection = (insert: string): void => {
        const normalized = insert.replace(/\r\n/g, "\n")
        const sel = getSelection()
        if (sel) {
            value = value.slice(0, sel[0]) + normalized + value.slice(sel[1])
            cursorPos = sel[0] + normalized.length
            selectionAnchor = null
        } else {
            value = value.slice(0, cursorPos) + normalized + value.slice(cursorPos)
            cursorPos += normalized.length
        }
        statusMessage = ""
    }

    const moveVertical = (deltaLines: number, extend: boolean): void => {
        const lines = value.split("\n")
        let offset = 0
        let curLineIdx = 0
        let curCol = 0

        for (let i = 0; i < lines.length; i++) {
            const len = lines[i].length
            if (cursorPos >= offset && cursorPos <= offset + len) {
                curLineIdx = i
                curCol = cursorPos - offset
                break
            }
            offset += len + 1
        }

        const targetLineIdx = Math.max(0, Math.min(lines.length - 1, curLineIdx + deltaLines))
        let targetOffset = 0
        for (let i = 0; i < targetLineIdx; i++) {
            targetOffset += lines[i].length + 1
        }
        const targetCol = Math.min(curCol, lines[targetLineIdx].length)
        moveCursor(targetOffset + targetCol, extend)
    }

    const render = () => {
        const { columns, rows } = getTerminalSize()
        const gutterWidth = 6 // " 12 │ "
        const textWidth = Math.max(16, columns - gutterWidth - 2)
        const layout = layoutMultilineText(value, cursorPos, textWidth)
        const sel = getSelection()

        const hasSubtitle = Boolean(options.subtitle)
        const headerRows = 1 + (hasSubtitle ? 1 : 0) + 1 // header + optional subtitle + divider
        const footerRows = 3 // divider + status + help bar
        const viewportHeight = Math.max(4, rows - headerRows - footerRows)
        lastViewportHeight = viewportHeight

        // Keep cursor visible inside viewport
        if (layout.cursorVisualRow < scrollTop) {
            scrollTop = layout.cursorVisualRow
        } else if (layout.cursorVisualRow >= scrollTop + viewportHeight) {
            scrollTop = layout.cursorVisualRow - viewportHeight + 1
        }
        const maxScroll = Math.max(0, layout.rows.length - viewportHeight)
        if (scrollTop > maxScroll) scrollTop = maxScroll

        const frame: string[] = []

        // Row 1: Header bar
        const leftHeader = `  Pixie  │  ${title}`
        const rightHeader = `Ln ${layout.logicalLine}, Col ${layout.logicalCol} · ${layout.totalLogicalLines}L · ${value.length} chars  `
        const gap = Math.max(1, columns - leftHeader.length - rightHeader.length)
        frame.push(
            theme.headerBar(
                truncatePlain(`${leftHeader}${" ".repeat(gap)}${rightHeader}`, columns),
            ),
        )

        if (options.subtitle) {
            frame.push(`  ${theme.muted(truncatePlain(options.subtitle, columns - 4))}`)
        }

        frame.push(theme.muted("─".repeat(columns)))

        // Editor viewport with line numbers + right scrollbar
        const hasScroll = layout.rows.length > viewportHeight
        const thumbSize = hasScroll
            ? Math.max(1, Math.round((viewportHeight / layout.rows.length) * viewportHeight))
            : 0
        const thumbTop = hasScroll
            ? Math.min(
                  viewportHeight - thumbSize,
                  Math.round((scrollTop / Math.max(1, maxScroll)) * (viewportHeight - thumbSize)),
              )
            : 0

        for (let r = 0; r < viewportHeight; r++) {
            const vIdx = scrollTop + r
            const vr = layout.rows[vIdx]
            const bar = hasScroll
                ? r >= thumbTop && r < thumbTop + thumbSize
                    ? theme.accent("┃")
                    : theme.muted("│")
                : " "

            if (!vr) {
                const emptyGutter = theme.muted("   ~ │")
                frame.push(`${padAnsi(emptyGutter, columns - 2)} ${bar}`)
                continue
            }

            const numLabel =
                vr.lineNum !== null ? String(vr.lineNum).padStart(3, " ") : "   "
            const gutter = theme.muted(` ${numLabel} │ `)

            let styled = vr.text
            if (sel) {
                const s0 = Math.max(0, sel[0] - vr.startOffset)
                const s1 = Math.min(vr.text.length, sel[1] - vr.startOffset)
                if (s0 < s1) {
                    styled =
                        vr.text.slice(0, s0) +
                        theme.highlightRow(vr.text.slice(s0, s1)) +
                        vr.text.slice(s1)
                }
            }

            frame.push(`${padAnsi(`${gutter}${styled}`, columns - 2)} ${bar}`)
        }

        frame.push(theme.muted("─".repeat(columns)))
        frame.push(statusMessage ? `  ${theme.warn(truncatePlain(statusMessage, columns - 4))}` : "")

        const helpText =
            "  Enter Newline  Ctrl+S / Ctrl+D Save  Shift+Arrows Select  Ctrl+A All  Ctrl+C/X/V Copy/Cut/Paste  Esc Cancel"
        frame.push(theme.footerBar(padAnsi(truncatePlain(helpText, columns), columns)))

        while (frame.length < rows) frame.push("")

        const cursorRow = headerRows + (layout.cursorVisualRow - scrollTop) + 1
        const cursorCol = gutterWidth + 1 + Math.min(textWidth, layout.cursorVisualCol)
        fullScreen.renderFrame(frame, { row: cursorRow, col: cursorCol })
    }

    return new Promise<string | null>((resolve) => {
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

        const finish = (result: string | null) => {
            cleanup()
            resolve(result)
        }

        const handleKey = (key: KeyEvent) => {
            if (key.name === "paste_start" || key.name === "paste_end") return

            // Save: Ctrl+S or Ctrl+D
            if (key.ctrl && (key.name === "s" || key.name === "d")) {
                if (!value.trim() && !options.allowEmpty) {
                    statusMessage = "Text cannot be empty."
                    render()
                    return
                }
                finish(value)
                return
            }

            // Copy selection on Ctrl+C, otherwise cancel
            if (key.ctrl && key.name === "c") {
                const sel = getSelection()
                if (sel) {
                    const selected = value.slice(sel[0], sel[1])
                    void writeClipboard(selected)
                        .then(() => {
                            statusMessage = `Copied ${selected.length} chars.`
                            render()
                        })
                        .catch(() => {})
                    return
                }
                finish(null)
                return
            }

            if (key.name === "escape") {
                if (getSelection()) {
                    selectionAnchor = null
                    render()
                    return
                }
                finish(null)
                return
            }

            if (key.ctrl && key.name === "x") {
                const sel = getSelection()
                if (sel) {
                    const selected = value.slice(sel[0], sel[1])
                    replaceSelection("")
                    render()
                    void writeClipboard(selected)
                        .then(() => {
                            statusMessage = `Cut ${selected.length} chars.`
                            render()
                        })
                        .catch(() => {})
                }
                return
            }

            if (key.ctrl && key.name === "v") {
                void readClipboard()
                    .then((clip) => {
                        if (!clip) return
                        replaceSelection(clip)
                        render()
                    })
                    .catch(() => {
                        statusMessage = "Could not read clipboard."
                        render()
                    })
                return
            }

            if (key.ctrl && key.name === "a") {
                if (value.length > 0) {
                    selectionAnchor = 0
                    cursorPos = value.length
                    render()
                }
                return
            }

            if (key.name === "enter" || key.name === "newline" || (key.ctrl && key.name === "j")) {
                replaceSelection("\n")
                render()
                return
            }

            if (key.name === "tab") {
                replaceSelection("  ")
                render()
                return
            }

            if (key.name === "backspace") {
                if (getSelection()) {
                    replaceSelection("")
                } else if (cursorPos > 0) {
                    value = value.slice(0, cursorPos - 1) + value.slice(cursorPos)
                    cursorPos--
                }
                render()
                return
            }

            if (key.name === "delete") {
                if (getSelection()) {
                    replaceSelection("")
                } else if (cursorPos < value.length) {
                    value = value.slice(0, cursorPos) + value.slice(cursorPos + 1)
                }
                render()
                return
            }

            if (key.ctrl && key.name === "u") {
                const lineStart = value.lastIndexOf("\n", cursorPos - 1) + 1
                value = value.slice(0, lineStart) + value.slice(cursorPos)
                cursorPos = lineStart
                selectionAnchor = null
                render()
                return
            }

            if (key.ctrl && key.name === "w") {
                if (getSelection()) {
                    replaceSelection("")
                } else {
                    const prev = findPrevWordBoundary(value, cursorPos)
                    value = value.slice(0, prev) + value.slice(cursorPos)
                    cursorPos = prev
                }
                render()
                return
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
                return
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
                return
            }

            if (key.name === "up") {
                moveVertical(-1, key.shift)
                render()
                return
            }

            if (key.name === "down") {
                moveVertical(1, key.shift)
                render()
                return
            }

            if (key.name === "pageup") {
                moveVertical(-Math.max(4, lastViewportHeight - 2), key.shift)
                render()
                return
            }

            if (key.name === "pagedown") {
                moveVertical(Math.max(4, lastViewportHeight - 2), key.shift)
                render()
                return
            }

            if (key.name === "home") {
                const target = key.ctrl ? 0 : value.lastIndexOf("\n", cursorPos - 1) + 1
                moveCursor(target, key.shift)
                render()
                return
            }

            if (key.name === "end" || (key.ctrl && key.name === "e")) {
                const nextNl = key.ctrl ? -1 : value.indexOf("\n", cursorPos)
                moveCursor(nextNl === -1 ? value.length : nextNl, key.shift)
                render()
                return
            }

            if (key.name === "char" && !key.ctrl) {
                replaceSelection(key.text)
                render()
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
        render()
    })
}
