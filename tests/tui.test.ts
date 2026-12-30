import { describe, expect, test } from "bun:test"
import pc from "picocolors"
import { parseKeyChunk } from "../src/ui/terminal"
import { stripAnsi, visibleLength, wrapAnsiLine, wrapAnsiText } from "../src/ui/theme"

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
})
