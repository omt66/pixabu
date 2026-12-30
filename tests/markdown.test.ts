import { describe, expect, test } from "bun:test"
import { renderMarkdown, StreamingMarkdownRenderer } from "../src/ui/markdown"
import { stripAnsi } from "../src/ui/theme"

describe("StreamingMarkdownRenderer", () => {
    test("renders headings, lists, inline formatting, and code fences cleanly across fragmented chunks", () => {
        const input = [
            "# Title",
            "",
            "- Item **bold** and `code`",
            "> A quote",
            "```ts",
            'const msg = "hello"',
            "```",
        ].join("\n")

        let streamed = ""
        const renderer = new StreamingMarkdownRenderer((chunk) => {
            streamed += chunk
        }, true)

        // Feed 3 characters at a time to simulate SSE token streaming
        for (let i = 0; i < input.length; i += 3) {
            renderer.push(input.slice(i, i + 3))
        }
        renderer.finish()

        const plain = stripAnsi(streamed)
        expect(plain).toContain("Title")
        expect(plain).toContain("• Item bold and code")
        expect(plain).toContain("▎ A quote")
        expect(plain).toContain("┌─ ts")
        expect(plain).toContain('│ const msg = "hello"')
        expect(plain).toContain("└────")

        // Streaming and batch render should match identically
        expect(streamed).toBe(renderMarkdown(input, true))
    })

    test("passes through untouched when markdown rendering is disabled", () => {
        const raw = "# Heading **bold** `code`"
        expect(renderMarkdown(raw, false)).toBe(raw)
    })
})
