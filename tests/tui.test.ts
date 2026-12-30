import { describe, expect, test } from "bun:test"
import pc from "picocolors"
import { renderMarkdown } from "../src/ui/markdown"
import { parseKeyChunk } from "../src/ui/terminal"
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
        const colored = pc.cyan("Hello world from PixAI full-screen TUI")
        const wrapped = wrapAnsiLine(colored, 14)

        expect(wrapped.length).toBeGreaterThan(1)
        for (const line of wrapped) {
            expect(visibleLength(line)).toBeLessThanOrEqual(14)
        }
        expect(wrapped.map(stripAnsi).join("")).toBe("Hello world from PixAI full-screen TUI")
    })

    test("wrapAnsiText preserves explicit newlines and expands tabs", () => {
        const lines = wrapAnsiText("a\tb\nsecond line", 20)
        expect(lines).toEqual(["a    b", "second line"])
    })

    test("parseKeyChunk handles SGR mouse wheel, bracketed paste, Shift+Enter, and hotkeys", () => {
        const wheel = parseKeyChunk(Buffer.from("\x1b[<64;10;5M\x1b[<65;10;5M\x1b[<0;10;5M"))
        expect(wheel.map((k) => k.name)).toEqual(["wheelup", "wheeldown"])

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
                theme.brand("PixAI"),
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
})
