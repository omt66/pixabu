import { shortModelName } from "../openrouter/models"
import { PIXIE_GRIDS } from "./mascot-data"
import { isMonochrome, padAnsi, theme, truncatePlain, visibleLength } from "./theme"

export type MascotSize = "xlarge" | "large" | "full" | "compact"

type Rgb = readonly [number, number, number]

export const MASCOT_DIMENSIONS: Record<MascotSize, { width: number; rows: number }> = {
    xlarge: { width: PIXIE_GRIDS.xlarge.width, rows: PIXIE_GRIDS.xlarge.height / 2 },
    large: { width: PIXIE_GRIDS.large.width, rows: PIXIE_GRIDS.large.height / 2 },
    full: { width: PIXIE_GRIDS.full.width, rows: PIXIE_GRIDS.full.height / 2 },
    compact: { width: PIXIE_GRIDS.compact.width, rows: PIXIE_GRIDS.compact.height / 2 },
}

function parsePixel(row: string, col: number): Rgb | null {
    const offset = col * 6
    if (row.charCodeAt(offset) === 46) return null // '.'
    const r = parseInt(row.slice(offset, offset + 2), 16)
    const g = parseInt(row.slice(offset + 2, offset + 4), 16)
    const b = parseInt(row.slice(offset + 4, offset + 6), 16)
    return [r, g, b]
}

function luminance(rgb: Rgb): number {
    return 0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2]
}

function shouldUseMonochrome(explicit?: boolean): boolean {
    if (typeof explicit === "boolean") return explicit
    if (isMonochrome()) return true
    if (process.env.NO_COLOR !== undefined) return true
    return false
}

function monoCellChar(top: Rgb | null, bot: Rgb | null): string {
    const sample = (rgb: Rgb | null): number => {
        if (!rgb) return 0
        const lum = luminance(rgb)
        if (lum < 100) return 1
        if (lum < 160) return 2
        if (lum < 212) return 3
        return 4
    }

    const s1 = sample(top)
    const s2 = sample(bot)
    if (s1 === 0 && s2 === 0) return " "
    if (s1 > 0 && s2 === 0) return "▀"
    if (s1 === 0 && s2 > 0) return "▄"

    // Preserve dark eyes and nose clearly against bright golden/cream fur
    const level = Math.min(s1, s2) === 1 ? 1 : Math.round((s1 + s2) / 2)
    const ramp = [" ", "░", "▒", "▓", "█"]
    return ramp[Math.max(1, Math.min(4, level))]
}

/**
 * Renders Pixie's head portrait (clean high-resolution cutout from assets/pixie.png) as terminal art:
 * - Color mode: truecolor ANSI half-block pixels (▀ / ▄) floating cleanly on any terminal background.
 * - Monochrome mode: pure Unicode shade art (░▒▓█▀▄) with zero ANSI color codes.
 */
export function renderMascot(
    size: MascotSize = "full",
    opts: { monochrome?: boolean } = {},
): string[] {
    const grid = PIXIE_GRIDS[size]
    const mono = shouldUseMonochrome(opts.monochrome)
    const lines: string[] = []

    if (mono) {
        for (let y = 0; y < grid.height; y += 2) {
            const topRow = grid.rows[y]
            const botRow = grid.rows[y + 1]
            let line = ""
            for (let x = 0; x < grid.width; x++) {
                line += monoCellChar(parsePixel(topRow, x), parsePixel(botRow, x))
            }
            lines.push(line)
        }
        return lines
    }

    for (let y = 0; y < grid.height; y += 2) {
        const topRow = grid.rows[y]
        const botRow = grid.rows[y + 1]
        let line = ""
        let curFg = ""
        let curBg = ""

        for (let x = 0; x < grid.width; x++) {
            const top = parsePixel(topRow, x)
            const bot = parsePixel(botRow, x)

            if (!top && !bot) {
                if (curFg !== "" || curBg !== "") {
                    line += "\x1b[0m"
                    curFg = ""
                    curBg = ""
                }
                line += " "
                continue
            }

            if (top && !bot) {
                const fg = `${top[0]};${top[1]};${top[2]}`
                if (curBg !== "") {
                    line += "\x1b[49m"
                    curBg = ""
                }
                if (curFg !== fg) {
                    line += `\x1b[38;2;${fg}m`
                    curFg = fg
                }
                line += "▀"
                continue
            }

            if (!top && bot) {
                const fg = `${bot[0]};${bot[1]};${bot[2]}`
                if (curBg !== "") {
                    line += "\x1b[49m"
                    curBg = ""
                }
                if (curFg !== fg) {
                    line += `\x1b[38;2;${fg}m`
                    curFg = fg
                }
                line += "▄"
                continue
            }

            // Both top and bottom pixels are opaque: fg = top, bg = bottom with '▀'
            const fg = `${top![0]};${top![1]};${top![2]}`
            const bg = `${bot![0]};${bot![1]};${bot![2]}`
            if (curFg !== fg) {
                line += `\x1b[38;2;${fg}m`
                curFg = fg
            }
            if (curBg !== bg) {
                line += `\x1b[48;2;${bg}m`
                curBg = bg
            }
            line += "▀"
        }

        if (curFg !== "" || curBg !== "") {
            line += "\x1b[0m"
        }
        lines.push(line)
    }

    return lines
}

/**
 * Places a text column vertically centered to the right of the mascot art.
 */
export function composeMascotBanner(
    artLines: string[],
    infoLines: string[],
    opts: { gap?: number; indent?: number } = {},
): string[] {
    const gap = opts.gap ?? 3
    const indent = " ".repeat(opts.indent ?? 0)
    const artWidth = artLines.reduce((max, l) => Math.max(max, visibleLength(l)), 0)
    const totalRows = Math.max(artLines.length, infoLines.length)
    const artTop = Math.floor((totalRows - artLines.length) / 2)
    const infoTop = Math.floor((totalRows - infoLines.length) / 2)
    const spacer = " ".repeat(gap)
    const blankArt = " ".repeat(artWidth)

    const result: string[] = []
    for (let r = 0; r < totalRows; r++) {
        const artLine =
            r >= artTop && r < artTop + artLines.length
                ? padAnsi(artLines[r - artTop], artWidth)
                : blankArt
        const infoLine =
            r >= infoTop && r < infoTop + infoLines.length ? infoLines[r - infoTop] : ""
        result.push(infoLine ? `${indent}${artLine}${spacer}${infoLine}` : `${indent}${artLine}`)
    }
    return result
}

export interface WelcomeScreenOptions {
    version: string
    model: string
    apiKeyMissing: boolean
    contentWidth: number
    viewportHeight: number
    monochrome?: boolean
}

/**
 * Builds the centered empty-chat welcome screen featuring Pixie's portrait scaled to viewport size.
 */
export function buildWelcomeScreen(opts: WelcomeScreenOptions): string[] {
    const { version, model, apiKeyMissing, contentWidth, viewportHeight, monochrome } = opts
    const modelLabel = shortModelName(model)

    const makeInfoLines = (maxTextWidth: number): string[] => {
        const w = Math.max(16, maxTextWidth)
        const clip = (s: string) => truncatePlain(s, w)
        const lines: string[] = [
            theme.brand(clip(`Pixie v${version}`)),
            theme.muted(clip(`Model: ${modelLabel}`)),
            "",
        ]
        if (apiKeyMissing) {
            lines.push(theme.warn(clip("! No OpenRouter API key set.")))
            lines.push(theme.warn(clip("Press Ctrl+G (/settings) to connect.")))
            lines.push("")
        }
        if (w >= 38) {
            lines.push(`${theme.accent("Ctrl+K")} ${theme.muted("Switch model")}   ${theme.accent("Ctrl+G")} ${theme.muted("Settings")}`)
            lines.push(`${theme.accent("Ctrl+O")} ${theme.muted("Chat history")}   ${theme.accent("Ctrl+N")} ${theme.muted("New chat")}`)
            lines.push(`${theme.accent("/?")}     ${theme.muted("Commands & shortcuts")}`)
        } else {
            lines.push(`${theme.accent("Ctrl+K")} ${theme.muted(truncatePlain("Models", w - 7))} · ${theme.accent("Ctrl+G")} ${theme.muted("Settings")}`)
            lines.push(`${theme.accent("Ctrl+O")} ${theme.muted(truncatePlain("Chats", w - 7))}  · ${theme.accent("Ctrl+N")} ${theme.muted("New")}`)
            lines.push(`${theme.accent("/?")}     ${theme.muted(truncatePlain("Commands & shortcuts", w - 7))}`)
        }
        lines.push("")
        lines.push(theme.italic(clip("Ask anything, type / or @file...")))
        return lines
    }

    let block: string[]

    if (contentWidth >= 108 && viewportHeight >= 26) {
        // Extra-spacious terminal -> xlarge Pixie head portrait (64x26) side-by-side
        const art = renderMascot("xlarge", { monochrome })
        const gap = contentWidth >= 112 ? 4 : 3
        const infoWidth = Math.max(24, contentWidth - MASCOT_DIMENSIONS.xlarge.width - gap - 2)
        block = composeMascotBanner(art, makeInfoLines(infoWidth), { gap })
    } else if (contentWidth >= 100 && viewportHeight >= 23) {
        // Spacious terminal -> large Pixie head portrait (57x23) side-by-side
        const art = renderMascot("large", { monochrome })
        const gap = contentWidth >= 104 ? 4 : 3
        const infoWidth = Math.max(24, contentWidth - MASCOT_DIMENSIONS.large.width - gap - 2)
        block = composeMascotBanner(art, makeInfoLines(infoWidth), { gap })
    } else if (contentWidth >= 88 && viewportHeight >= 19) {
        // Standard terminal -> full high-res Pixie head portrait (47x19) side-by-side
        const art = renderMascot("full", { monochrome })
        const gap = contentWidth >= 92 ? 4 : 3
        const infoWidth = Math.max(24, contentWidth - MASCOT_DIMENSIONS.full.width - gap - 2)
        block = composeMascotBanner(art, makeInfoLines(infoWidth), { gap })
    } else if (contentWidth >= 72 && viewportHeight >= 15) {
        // Medium terminal -> compact high-res Pixie head portrait (37x15) side-by-side
        const art = renderMascot("compact", { monochrome })
        const infoWidth = Math.max(20, contentWidth - MASCOT_DIMENSIONS.compact.width - 5)
        block = composeMascotBanner(art, makeInfoLines(infoWidth), { gap: 3 })
    } else if (contentWidth >= 50 && viewportHeight >= 25) {
        // Narrow tall terminal -> full high-res Pixie stacked above compact info
        const art = renderMascot("full", { monochrome })
        const maxW = Math.max(24, contentWidth - 2)
        block = [
            ...art,
            "",
            theme.brand(truncatePlain(`Pixie v${version}`, maxW)),
            theme.muted(truncatePlain(`Model: ${modelLabel}`, maxW)),
            ...(apiKeyMissing
                ? [theme.warn(truncatePlain("! Press Ctrl+G (/settings)", maxW))]
                : [theme.muted(truncatePlain("Ctrl+K Models · Ctrl+G Settings · /? Help", maxW))]),
        ]
    } else if (contentWidth >= 40 && viewportHeight >= 20) {
        // Narrow medium-tall terminal -> compact high-res Pixie stacked above info
        const art = renderMascot("compact", { monochrome })
        const maxW = Math.max(16, contentWidth - 2)
        block = [
            ...art,
            "",
            theme.brand(truncatePlain(`Pixie v${version}`, maxW)),
            theme.muted(truncatePlain(`Model: ${modelLabel}`, maxW)),
            ...(apiKeyMissing
                ? [theme.warn(truncatePlain("! Press Ctrl+G (/settings)", maxW))]
                : [theme.muted(truncatePlain("Ctrl+K Models · /? Help", maxW))]),
        ]
    } else {
        // Small terminal fallback -> clean text only
        const maxW = Math.max(16, contentWidth - 2)
        block = apiKeyMissing
            ? [
                  theme.brand(truncatePlain(`Pixie v${version}`, maxW)),
                  theme.warn(truncatePlain("! No API key. Press Ctrl+G.", maxW)),
              ]
            : [
                  theme.brand(truncatePlain(`Pixie v${version} · ${modelLabel}`, maxW)),
                  theme.muted(truncatePlain("Ctrl+K Models · /? Help", maxW)),
              ]
    }

    const blockWidth = block.reduce((max, l) => Math.max(max, visibleLength(l)), 0)
    const leftPad = Math.max(0, Math.floor((contentWidth - blockWidth) / 2))
    const padStr = " ".repeat(leftPad)
    const topPad = Math.max(0, Math.floor((viewportHeight - block.length) / 2))

    const out: string[] = []
    for (let i = 0; i < topPad; i++) out.push("")
    for (const line of block) {
        out.push(`${padStr}${line}`)
    }
    return out
}

/**
 * Builds the First-Run Setup dialog body featuring Pixie's head portrait scaled to dialog size.
 */
export function buildFirstRunWelcomeBody(
    innerWidth: number,
    terminalRows: number,
    opts: { monochrome?: boolean } = {},
): string[] {
    const textLines = [
        theme.brand("Meet Pixie, your terminal AI companion!"),
        "",
        "Let's connect your OpenRouter API key",
        "and choose your default model.",
        "",
        theme.muted("Get a key anytime at:"),
        theme.accent("https://openrouter.ai/keys"),
    ]

    if (innerWidth >= 90 && terminalRows >= 25) {
        const art = renderMascot("full", opts)
        return composeMascotBanner(art, textLines, { gap: 4 })
    }

    if (innerWidth >= 79 && terminalRows >= 21) {
        const art = renderMascot("compact", opts)
        return composeMascotBanner(art, textLines, { gap: 3 })
    }

    return [
        theme.brand("Meet Pixie, your terminal AI companion!"),
        "",
        "Let's connect your OpenRouter API key and choose your default model.",
        "",
        theme.muted("Get an OpenRouter key anytime at: https://openrouter.ai/keys"),
    ]
}

/**
 * Builds the CLI `--help` banner featuring high-res compact Pixie portrait alongside CLI info.
 */
export function buildCliHelpBanner(
    version: string,
    opts: { columns?: number; monochrome?: boolean } = {},
): string[] {
    const cols = opts.columns ?? process.stdout.columns ?? 80
    const mono = opts.monochrome ?? (!process.stdout.isTTY || shouldUseMonochrome())

    if (cols < 76) {
        return [`${theme.brand(`Pixie v${version}`)} — Streaming terminal AI chat CLI`]
    }

    const art = renderMascot("compact", { monochrome: mono })
    const info = [
        theme.brand(`Pixie v${version}`),
        theme.muted("Fast, full-screen terminal AI chat CLI"),
        theme.muted("Your friendly terminal AI companion"),
        "",
        `${theme.accent("Interactive:")}  pixieai`,
        `${theme.accent("One-shot:")}     pixieai "your prompt"`,
        `${theme.accent("Piped:")}        cat app.log | pixieai "explain"`,
    ]

    return composeMascotBanner(art, info, { gap: 3, indent: 1 })
}
