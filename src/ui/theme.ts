import pc from "picocolors"

export const theme = {
    brand: (s: string) => pc.bold(pc.cyan(s)),
    accent: (s: string) => pc.cyan(s),
    accentBold: (s: string) => pc.bold(pc.cyan(s)),
    user: (s: string) => pc.bold(pc.yellow(s)),
    assistant: (s: string) => pc.bold(pc.cyan(s)),
    muted: (s: string) => pc.dim(s),
    gray: (s: string) => pc.gray(s),
    success: (s: string) => pc.green(s),
    warn: (s: string) => pc.yellow(s),
    error: (s: string) => pc.red(s),
    bold: (s: string) => pc.bold(s),
    italic: (s: string) => pc.italic(s),
    underline: (s: string) => pc.underline(s),
    highlightRow: (s: string) => pc.bgCyan(pc.black(s)),
    headerBar: (s: string) => pc.bgBlue(pc.white(pc.bold(s))),
    footerBar: (s: string) => pc.bgBlack(pc.gray(s)),
    badge: (s: string) => pc.bold(pc.magenta(s)),
    star: (s: string) => pc.yellow(s),
    codeInline: (s: string) => pc.cyan(s),
    heading: (s: string) => pc.bold(pc.cyan(s)),
}

const ANSI_REGEX = /\x1b\[[0-9;]*[a-zA-Z]/g

export function stripAnsi(input: string): string {
    return input.replace(ANSI_REGEX, "")
}

export function visibleLength(input: string): number {
    return stripAnsi(input).length
}

export function truncatePlain(input: string, maxLen: number): string {
    if (maxLen <= 0) return ""
    if (input.length <= maxLen) return input
    if (maxLen <= 1) return input.slice(0, maxLen)
    return `${input.slice(0, maxLen - 1)}…`
}

export function padPlain(input: string, width: number): string {
    if (input.length >= width) return truncatePlain(input, width)
    return input + " ".repeat(width - input.length)
}

export function padAnsi(input: string, width: number): string {
    const len = visibleLength(input)
    if (len > width) return truncatePlain(stripAnsi(input), width)
    if (len === width) return input
    return input + " ".repeat(width - len)
}

/**
 * Wraps a string containing ANSI SGR color sequences to a fixed terminal column width,
 * preserving active ANSI styles across wrapped lines and never exceeding `width`.
 */
export function wrapAnsiLine(line: string, width: number): string[] {
    const maxWidth = Math.max(8, width)
    if (line.length === 0) return [""]

    const out: string[] = []
    let current = ""
    let currentLen = 0
    let activeSgr = ""
    let i = 0

    while (i < line.length) {
        if (line[i] === "\x1b" && line[i + 1] === "[") {
            const match = line.slice(i).match(/^\x1b\[[0-9;]*m/)
            if (match) {
                const seq = match[0]
                current += seq
                activeSgr = seq === "\x1b[0m" || seq === "\x1b[m" ? "" : activeSgr + seq
                i += seq.length
                continue
            }
        }

        // Expand tabs to 4 spaces so column math stays exact
        const ch = line[i] === "\t" ? "    " : line[i]
        const step = ch.length

        if (currentLen + step > maxWidth) {
            out.push(current + (activeSgr ? "\x1b[0m" : ""))
            current = activeSgr + ch
            currentLen = step
        } else {
            current += ch
            currentLen += step
        }
        i++
    }

    out.push(current + (activeSgr ? "\x1b[0m" : ""))
    return out
}

export function wrapAnsiText(text: string, width: number): string[] {
    const rawLines = text.replace(/\r\n/g, "\n").split("\n")
    const result: string[] = []
    for (const raw of rawLines) {
        const wrapped = wrapAnsiLine(raw, width)
        for (const w of wrapped) result.push(w)
    }
    return result
}

export function formatUsd(costUsd?: number): string {
    if (costUsd === undefined || !Number.isFinite(costUsd)) return ""
    if (costUsd === 0) return "$0.00"
    if (costUsd < 0.0001) return `$${costUsd.toFixed(6)}`
    if (costUsd < 0.01) return `$${costUsd.toFixed(4)}`
    if (costUsd < 1) return `$${costUsd.toFixed(3)}`
    return `$${costUsd.toFixed(2)}`
}

export function formatDuration(ms: number): string {
    if (ms < 1000) return `${ms}ms`
    return `${(ms / 1000).toFixed(1)}s`
}

export function formatRelativeTime(timestampMs: number, now: number = Date.now()): string {
    const diffSec = Math.max(0, Math.floor((now - timestampMs) / 1000))
    if (diffSec < 45) return "just now"
    const diffMin = Math.floor(diffSec / 60)
    if (diffMin < 60) return `${diffMin}m ago`
    const diffHr = Math.floor(diffMin / 60)
    if (diffHr < 24) return `${diffHr}h ago`
    const diffDay = Math.floor(diffHr / 24)
    if (diffDay < 30) return `${diffDay}d ago`
    const diffMo = Math.floor(diffDay / 30)
    if (diffMo < 12) return `${diffMo}mo ago`
    return `${Math.floor(diffMo / 12)}y ago`
}

export function getTerminalSize(): { columns: number; rows: number } {
    return {
        columns: process.stdout.columns || 100,
        rows: process.stdout.rows || 30,
    }
}
