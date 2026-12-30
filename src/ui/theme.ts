import pc from "picocolors"

let monochromeMode = false

export function setMonochrome(enabled: boolean): void {
    monochromeMode = enabled
}

export function isMonochrome(): boolean {
    return monochromeMode
}

export const theme = {
    brand: (s: string) => (monochromeMode ? pc.bold(s) : pc.bold(pc.cyan(s))),
    accent: (s: string) => (monochromeMode ? pc.bold(s) : pc.cyan(s)),
    accentBold: (s: string) => (monochromeMode ? pc.bold(s) : pc.bold(pc.cyan(s))),
    user: (s: string) => (monochromeMode ? pc.bold(s) : pc.bold(pc.yellow(s))),
    assistant: (s: string) => (monochromeMode ? pc.bold(s) : pc.bold(pc.cyan(s))),
    muted: (s: string) => (monochromeMode ? s : pc.white(s)),
    gray: (s: string) => (monochromeMode ? s : pc.white(s)),
    success: (s: string) => (monochromeMode ? pc.bold(s) : pc.green(s)),
    warn: (s: string) => (monochromeMode ? pc.bold(s) : pc.yellow(s)),
    error: (s: string) => (monochromeMode ? pc.bold(pc.underline(s)) : pc.red(s)),
    bold: (s: string) => pc.bold(s),
    italic: (s: string) => pc.italic(s),
    underline: (s: string) => pc.underline(s),
    highlightRow: (s: string) => (monochromeMode ? pc.inverse(pc.bold(s)) : pc.bgCyan(pc.black(pc.bold(s)))),
    headerBar: (s: string) => (monochromeMode ? pc.inverse(pc.bold(s)) : pc.bgBlue(pc.white(pc.bold(s)))),
    footerBar: (s: string) => (monochromeMode ? pc.inverse(s) : pc.bgBlack(pc.white(s))),
    badge: (s: string) => (monochromeMode ? pc.bold(s) : pc.bold(pc.magenta(s))),
    star: (s: string) => (monochromeMode ? pc.bold(s) : pc.yellow(s)),
    codeInline: (s: string) => (monochromeMode ? pc.bold(s) : pc.cyan(s)),
    heading: (s: string) => (monochromeMode ? pc.bold(pc.underline(s)) : pc.bold(pc.cyan(s))),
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

const SHORT_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const
const FULL_MONTHS = [
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
] as const
const SHORT_DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const
const FULL_DAYS = [
    "Sunday",
    "Monday",
    "Tuesday",
    "Wednesday",
    "Thursday",
    "Friday",
    "Saturday",
] as const

export const DATE_FORMAT_PRESETS: readonly string[] = [
    "D MMM YYYY/ddd",
    "YYYY-MM-DD (ddd)",
    "DD/MM/YYYY ddd",
    "MM/DD/YYYY",
    "ddd, MMM D, YYYY",
    "YYYY-MM-DD HH:mm",
] as const

let currentDateFormat = "D MMM YYYY/ddd"

export function setDateFormat(pattern: string): void {
    const clean = pattern.trim()
    if (clean) currentDateFormat = clean
}

export function getDateFormat(): string {
    return currentDateFormat
}

const DATE_TOKEN_REGEX = /YYYY|YY|MMMM|MMM|MM|M|dddd|ddd|DD|D|HH|H|hh|h|mm|ss|A|a/g
const HAS_TIME_TOKEN_REGEX = /HH|H|hh|h|mm/

export function formatDateWithPattern(timestampMs: number, pattern: string = currentDateFormat): string {
    const d = new Date(timestampMs)
    const year = d.getFullYear()
    const month = d.getMonth()
    const day = d.getDate()
    const dow = d.getDay()
    const hours24 = d.getHours()
    const hours12 = hours24 % 12 || 12
    const mins = d.getMinutes()
    const secs = d.getSeconds()
    const ampm = hours24 >= 12 ? "PM" : "AM"

    return pattern.replace(DATE_TOKEN_REGEX, (token) => {
        switch (token) {
            case "YYYY":
                return String(year)
            case "YY":
                return String(year).slice(-2)
            case "MMMM":
                return FULL_MONTHS[month]
            case "MMM":
                return SHORT_MONTHS[month]
            case "MM":
                return String(month + 1).padStart(2, "0")
            case "M":
                return String(month + 1)
            case "dddd":
                return FULL_DAYS[dow]
            case "ddd":
                return SHORT_DAYS[dow]
            case "DD":
                return String(day).padStart(2, "0")
            case "D":
                return String(day)
            case "HH":
                return String(hours24).padStart(2, "0")
            case "H":
                return String(hours24)
            case "hh":
                return String(hours12).padStart(2, "0")
            case "h":
                return String(hours12)
            case "mm":
                return String(mins).padStart(2, "0")
            case "ss":
                return String(secs).padStart(2, "0")
            case "A":
                return ampm
            case "a":
                return ampm.toLowerCase()
            default:
                return token
        }
    })
}

export function formatDate(timestampMs: number, pattern: string = currentDateFormat): string {
    return formatDateWithPattern(timestampMs, pattern)
}

export function formatTime(timestampMs: number): string {
    return new Date(timestampMs).toLocaleTimeString("en-US", {
        hour: "numeric",
        minute: "2-digit",
        hour12: true,
    })
}

export function formatDateTime(timestampMs: number, pattern: string = currentDateFormat): string {
    const formatted = formatDateWithPattern(timestampMs, pattern)
    if (HAS_TIME_TOKEN_REGEX.test(pattern)) {
        return formatted
    }
    return `${formatted} ${formatTime(timestampMs)}`
}

export function formatHeaderDateTime(timestampMs: number, pattern: string = currentDateFormat): string {
    return formatDateTime(timestampMs, pattern)
}

export function formatMessageTimestamp(
    timestampMs: number,
    nowMs: number = Date.now(),
    pattern: string = currentDateFormat,
): string {
    const d = new Date(timestampMs)
    const now = new Date(nowMs)
    const sameDay =
        d.getFullYear() === now.getFullYear() &&
        d.getMonth() === now.getMonth() &&
        d.getDate() === now.getDate()

    if (sameDay) {
        return formatTime(timestampMs)
    }
    return formatDateTime(timestampMs, pattern)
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
