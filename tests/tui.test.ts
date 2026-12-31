import { describe, expect, test } from "bun:test"
import pc from "picocolors"
import { renderMarkdown } from "../src/ui/markdown"
import {
    buildCliHelpBanner,
    buildFirstRunWelcomeBody,
    buildWelcomeScreen,
    detectMascotColorMode,
    MASCOT_DIMENSIONS,
    renderMascot,
    rgbToAnsi256,
} from "../src/ui/mascot"
import { layoutMultilineText } from "../src/ui/multiline-editor"
import {
    findNextWordBoundary,
    findPrevWordBoundary,
    parseKeyChunk,
} from "../src/ui/terminal"
import {
    formatDate,
    formatDateTime,
    formatDateWithPattern,
    formatHeaderDateTime,
    formatMessageTimestamp,
    setDateFormat,
    setMonochrome,
    stripAnsi,
    theme,
    visibleLength,
    wrapAnsiLine,
    wrapAnsiText,
} from "../src/ui/theme"

describe("full-screen TUI utilities", () => {
    test("wraps ANSI-colored lines cleanly to column width without breaking escape codes", () => {
        const colored = pc.cyan("Hello world from Pixie full-screen TUI")
        const wrapped = wrapAnsiLine(colored, 14)

        expect(wrapped.length).toBeGreaterThan(1)
        for (const line of wrapped) {
            expect(visibleLength(line)).toBeLessThanOrEqual(14)
        }
        expect(wrapped.map(stripAnsi).join("")).toBe("Hello world from Pixie full-screen TUI")
    })

    test("wrapAnsiText preserves explicit newlines and expands tabs", () => {
        const lines = wrapAnsiText("a\tb\nsecond line", 20)
        expect(lines).toEqual(["a    b", "second line"])
    })

    test("parseKeyChunk handles SGR mouse wheel, scrollbar click/drag, F2, bracketed paste, Shift+Enter, and hotkeys", () => {
        const mouseEvts = parseKeyChunk(
            Buffer.from("\x1b[<64;10;5M\x1b[<65;10;5M\x1b[<0;80;4M\x1b[<32;80;10M\x1b[<0;80;10m\x1bOQ"),
        )
        expect(mouseEvts.map((k) => k.name)).toEqual([
            "wheelup",
            "wheeldown",
            "mousedown",
            "mousedrag",
            "mouseup",
            "f2",
        ])
        expect(mouseEvts[2].mouse).toEqual({ action: "down", col: 80, row: 4 })
        expect(mouseEvts[3].mouse).toEqual({ action: "drag", col: 80, row: 10 })
        expect(mouseEvts[4].mouse).toEqual({ action: "up", col: 80, row: 10 })

        const paste = parseKeyChunk(Buffer.from("\x1b[200~hi\r\x1b[201~"))
        expect(paste.map((k) => k.name)).toEqual(["paste_start", "char", "char", "enter", "paste_end"])

        const newlines = parseKeyChunk(Buffer.from("\x1b[13;2u\x1b\r"))
        expect(newlines.map((k) => k.name)).toEqual(["newline", "newline"])

        // Ctrl+K (11), Ctrl+G (7), Ctrl+O (15), Ctrl+N (14)
        const hotkeys = parseKeyChunk(Buffer.from([11, 7, 15, 14]))
        expect(hotkeys.map((k) => `${k.ctrl ? "ctrl+" : ""}${k.name}`)).toEqual([
            "ctrl+k",
            "ctrl+g",
            "ctrl+o",
            "ctrl+n",
        ])
    })

    test("monochrome mode emits zero ANSI color codes across theme and Markdown", () => {
        // Matches ANSI foreground/background color SGR codes (30-37, 40-47, 90-97, 100-107)
        const colorCodeRegex = /\x1b\[(?:3[0-7]|4[0-7]|9[0-7]|10[0-7])m/

        setMonochrome(true)
        try {
            const samples = [
                theme.brand("Pixie"),
                theme.accent("accent"),
                theme.user("You"),
                theme.assistant("AI"),
                theme.success("ok"),
                theme.warn("warn"),
                theme.error("err"),
                theme.headerBar("header"),
                theme.highlightRow("selected"),
                theme.footerBar("footer"),
                theme.badge("[R]"),
                theme.star("★"),
                renderMarkdown(
                    '# Heading\n- **bold** `code` [link](https://example.com)\n```ts\nconst x = "hi" // comment\n```',
                    true,
                ),
            ]
            for (const sample of samples) {
                expect(colorCodeRegex.test(sample)).toBe(false)
                expect(sample).not.toContain("\x1b[2m")
            }
        } finally {
            setMonochrome(false)
        }

        // Also ensure normal mode avoids faint dim (\x1b[2m) and dark gray (\x1b[90m)
        const normalSamples = [
            theme.muted("secondary"),
            theme.gray("hint"),
            theme.footerBar("footer"),
            renderMarkdown('# Title\n```ts\n// comment\nconst a = 1\n```', true),
        ]
        for (const sample of normalSamples) {
            expect(sample).not.toContain("\x1b[2m")
            expect(sample).not.toContain("\x1b[90m")
        }
    })

    test("formats chat and message date/time as '30 Dec 2026/Wed' with AM/PM", () => {
        const now = new Date(2026, 11, 30, 15, 42).getTime()
        const sameDay = new Date(2026, 11, 30, 9, 5).getTime()
        const earlierDay = new Date(2026, 11, 28, 14, 15).getTime()
        const earlierYear = new Date(2025, 5, 10, 8, 30).getTime()

        expect(formatDate(now)).toBe("30 Dec 2026/Wed")
        expect(formatDateTime(now)).toMatch(/^30 Dec 2026\/Wed 3:42\s*PM$/)
        expect(formatHeaderDateTime(now)).toMatch(/^30 Dec 2026\/Wed 3:42\s*PM$/)
        expect(formatMessageTimestamp(sameDay, now)).toMatch(/^9:05\s*AM$/)
        expect(formatMessageTimestamp(earlierDay, now)).toMatch(/^28 Dec 2026\/Mon 2:15\s*PM$/)
        expect(formatMessageTimestamp(earlierYear, now)).toMatch(/^10 Jun 2025\/Tue 8:30\s*AM$/)

        // Custom patterns (including embedded 24h time without duplicating AM/PM)
        expect(formatDateWithPattern(now, "YYYY-MM-DD (ddd)")).toBe("2026-12-30 (Wed)")
        expect(formatDateTime(now, "YYYY-MM-DD HH:mm")).toBe("2026-12-30 15:42")

        setDateFormat("DD/MM/YYYY ddd")
        try {
            expect(formatDate(now)).toBe("30/12/2026 Wed")
        } finally {
            setDateFormat("D MMM YYYY/ddd")
        }
    })

    test("parses Shift/Ctrl selection keys and word boundaries cleanly", () => {
        const keys = parseKeyChunk(
            Buffer.from("\x1b[1;2D\x1b[1;2C\x1b[1;5D\x1b[1;6C\x1b[1;2H\x1b[1;2F"),
        )
        expect(keys).toEqual([
            { name: "left", ctrl: false, shift: true, text: "" },
            { name: "right", ctrl: false, shift: true, text: "" },
            { name: "left", ctrl: true, shift: false, text: "" },
            { name: "right", ctrl: true, shift: true, text: "" },
            { name: "home", ctrl: false, shift: true, text: "" },
            { name: "end", ctrl: false, shift: true, text: "" },
        ])

        const sample = "hello world  foo-bar"
        expect(findPrevWordBoundary(sample, sample.length)).toBe(17) // start of "bar"
        expect(findPrevWordBoundary(sample, 12)).toBe(6) // start of "world"
        expect(findNextWordBoundary(sample, 0)).toBe(6) // start of "world"
        expect(findNextWordBoundary(sample, 6)).toBe(13) // start of "foo"
    })

    test("layoutMultilineText wraps lines and computes exact cursor coordinates", () => {
        const text = "Line one\nA slightly longer second line\nThird"
        const layout = layoutMultilineText(text, text.indexOf("second"), 12)

        expect(layout.totalLogicalLines).toBe(3)
        expect(layout.logicalLine).toBe(2)
        expect(layout.logicalCol).toBe(19)
        // Line 1 = 1 row, Line 2 ("A slightly longer second line", 29 chars at width 12) = 3 rows, Line 3 = 1 row
        expect(layout.rows).toHaveLength(5)
        expect(layout.rows[0].lineNum).toBe(1)
        expect(layout.rows[1].lineNum).toBe(2)
        expect(layout.rows[2].lineNum).toBeNull()
        expect(layout.rows[4].lineNum).toBe(3)
        expect(layout.cursorVisualRow).toBe(2)
        expect(layout.cursorVisualCol).toBe(6)
    })

    test("renders Pixie mascot with exact dimensions, truecolor/256-color fallback, responsive welcome layouts, and clean monochrome fallback", () => {
        for (const size of ["xlarge", "large", "full", "compact"] as const) {
            const truecolorLines = renderMascot(size, { colorMode: "truecolor" })
            expect(truecolorLines).toHaveLength(MASCOT_DIMENSIONS[size].rows)
            for (const line of truecolorLines) {
                expect(visibleLength(line)).toBe(MASCOT_DIMENSIONS[size].width)
                expect(line).toContain("\x1b[38;2;")
            }

            const ansi256Lines = renderMascot(size, { colorMode: "ansi256" })
            expect(ansi256Lines).toHaveLength(MASCOT_DIMENSIONS[size].rows)
            for (const line of ansi256Lines) {
                expect(visibleLength(line)).toBe(MASCOT_DIMENSIONS[size].width)
                expect(line).toContain("\x1b[38;5;")
                expect(line).not.toContain("\x1b[38;2;")
                expect(line).not.toContain("\x1b[48;2;")
            }
        }

        // Terminal color capability detection
        expect(
            detectMascotColorMode({ TERM_PROGRAM: "Apple_Terminal", TERM: "xterm-256color" }),
        ).toBe("ansi256")
        expect(detectMascotColorMode({ TERM: "xterm-256color" })).toBe("ansi256")
        expect(
            detectMascotColorMode({ COLORTERM: "truecolor", TERM: "xterm-256color" }),
        ).toBe("truecolor")
        expect(detectMascotColorMode({ TERM_PROGRAM: "iTerm.app", TERM: "xterm-256color" })).toBe(
            "truecolor",
        )
        expect(detectMascotColorMode({ WT_SESSION: "1" })).toBe("truecolor")
        expect(detectMascotColorMode({ NO_COLOR: "1", COLORTERM: "truecolor" })).toBe("mono")
        expect(detectMascotColorMode({ TERM: "dumb" })).toBe("mono")

        // RGB to xterm-256 mapping (cube & grayscale)
        expect(rgbToAnsi256([0, 0, 0])).toBe(16)
        expect(rgbToAnsi256([255, 255, 255])).toBe(231)
        expect(rgbToAnsi256([255, 0, 0])).toBe(196)
        expect(rgbToAnsi256([128, 128, 128])).toBe(244)

        // Monochrome mode emits zero ANSI escape sequences
        const ansiRegex = /\x1b\[[0-9;]*[a-zA-Z]/
        setMonochrome(true)
        try {
            for (const size of ["xlarge", "large", "full", "compact"] as const) {
                const monoLines = renderMascot(size)
                expect(monoLines).toHaveLength(MASCOT_DIMENSIONS[size].rows)
                for (const line of monoLines) {
                    expect(visibleLength(line)).toBe(MASCOT_DIMENSIONS[size].width)
                    expect(ansiRegex.test(line)).toBe(false)
                }
            }

            const helpMono = buildCliHelpBanner("1.0.0", { columns: 90 })
            expect(helpMono.length).toBe(MASCOT_DIMENSIONS.compact.rows)
            expect(helpMono.map(stripAnsi).join("\n")).toContain("Pixie v1.0.0")
        } finally {
            setMonochrome(false)
        }

        // Responsive welcome screens fit within viewport width & height across all tiers
        for (const [w, h] of [
            [130, 34],
            [106, 26],
            [90, 22],
            [74, 18],
            [50, 28],
            [40, 22],
            [32, 8],
        ]) {
            const lines = buildWelcomeScreen({
                version: "1.0.0",
                model: "google/gemini-2.5-flash",
                apiKeyMissing: false,
                contentWidth: w,
                viewportHeight: h,
                monochrome: false,
            })
            expect(lines.length).toBeGreaterThan(0)
            expect(lines.length).toBeLessThanOrEqual(h)
            for (const line of lines) {
                expect(visibleLength(line)).toBeLessThanOrEqual(w)
            }
        }

        const firstRunFull = buildFirstRunWelcomeBody(96, 28, { monochrome: false })
        expect(firstRunFull.length).toBe(MASCOT_DIMENSIONS.full.rows)
        expect(firstRunFull.map(stripAnsi).join("\n")).toContain("Meet Pixie")

        const firstRunCompact = buildFirstRunWelcomeBody(82, 24, { monochrome: false })
        expect(firstRunCompact.length).toBe(MASCOT_DIMENSIONS.compact.rows)
        expect(firstRunCompact.map(stripAnsi).join("\n")).toContain("Meet Pixie")
    })
})
