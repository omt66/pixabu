import { getTerminalSize, stripAnsi, truncatePlain } from "./theme"

const ALT_SCREEN_ON = "\x1b[?1049h"
const ALT_SCREEN_OFF = "\x1b[?1049l"
const MOUSE_SGR_ON = "\x1b[?1000h\x1b[?1002h\x1b[?1006h"
const MOUSE_SGR_OFF = "\x1b[?1006l\x1b[?1002l\x1b[?1000l"
const BRACKETED_PASTE_ON = "\x1b[?2004h"
const BRACKETED_PASTE_OFF = "\x1b[?2004l"
const CURSOR_HIDE = "\x1b[?25l"
const CURSOR_SHOW = "\x1b[?25h"
const SYNC_BEGIN = "\x1b[?2026h"
const SYNC_END = "\x1b[?2026l"

export interface CursorPosition {
    row: number // 1-indexed
    col: number // 1-indexed
}

export class FullScreen {
    private active = false
    private mouseEnabled = true
    private resizeListeners = new Set<() => void>()
    private readonly onStdoutResize = () => {
        for (const fn of this.resizeListeners) fn()
    }
    private readonly onProcessExit = () => {
        this.leave()
    }

    isActive(): boolean {
        return this.active
    }

    isMouseEnabled(): boolean {
        return this.mouseEnabled
    }

    setMouseEnabled(enabled: boolean): void {
        this.mouseEnabled = enabled
        if (this.active && process.stdout.isTTY) {
            process.stdout.write(enabled ? MOUSE_SGR_ON : MOUSE_SGR_OFF)
        }
    }

    enter(): void {
        if (this.active || !process.stdout.isTTY) return
        this.active = true
        process.stdout.write(
            ALT_SCREEN_ON +
                (this.mouseEnabled ? MOUSE_SGR_ON : "") +
                BRACKETED_PASTE_ON +
                CURSOR_HIDE +
                "\x1b[2J\x1b[H",
        )
        process.stdout.on("resize", this.onStdoutResize)
        process.on("exit", this.onProcessExit)
    }

    leave(): void {
        if (!this.active) return
        this.active = false
        process.stdout.off("resize", this.onStdoutResize)
        process.off("exit", this.onProcessExit)
        try {
            process.stdout.write(
                CURSOR_SHOW + BRACKETED_PASTE_OFF + MOUSE_SGR_OFF + ALT_SCREEN_OFF,
            )
        } catch {
            // ignore on shutdown
        }
    }

    onResize(listener: () => void): () => void {
        this.resizeListeners.add(listener)
        return () => this.resizeListeners.delete(listener)
    }

    getSize(): { columns: number; rows: number } {
        return getTerminalSize()
    }

    clear(): void {
        if (!this.active) return
        process.stdout.write("\x1b[2J\x1b[H")
    }

    /**
     * Paints an exact full-viewport frame (rows lines) using synchronized output
     * so there is zero flicker on Windows Terminal, iTerm2, Kitty, WezTerm, etc.
     */
    renderFrame(lines: string[], cursor?: CursorPosition | null): void {
        if (!this.active) return
        const { columns, rows } = this.getSize()
        const padded: string[] = []

        for (let r = 0; r < rows; r++) {
            const raw = lines[r] ?? ""
            const visLen = stripAnsi(raw).length
            let line: string
            if (visLen > columns) {
                line = truncatePlain(stripAnsi(raw), columns)
            } else if (visLen < columns) {
                line = raw + "\x1b[0m" + " ".repeat(columns - visLen)
            } else {
                line = raw + "\x1b[0m"
            }
            padded.push(`\x1b[${r + 1};1H${line}`)
        }

        let tail = CURSOR_HIDE
        if (cursor) {
            const clampedRow = Math.max(1, Math.min(rows, cursor.row))
            const clampedCol = Math.max(1, Math.min(columns, cursor.col))
            tail = `\x1b[${clampedRow};${clampedCol}H${CURSOR_SHOW}`
        }

        process.stdout.write(SYNC_BEGIN + CURSOR_HIDE + padded.join("") + tail + SYNC_END)
    }
}

export const fullScreen = new FullScreen()
