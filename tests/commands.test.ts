import { describe, expect, test } from "bun:test"
import { DEFAULT_SHORTCUTS } from "../src/config/schema"
import {
    expandShortcut,
    extractLastCodeBlock,
    parseBuiltinCommand,
} from "../src/core/commands"
import { parseCliArgs } from "../src/index"

describe("commands, shortcuts, and CLI args", () => {
    test("parses built-in slash commands and aliases", () => {
        expect(parseBuiltinCommand("?")).toEqual({ type: "help" })
        expect(parseBuiltinCommand("/settings")).toEqual({ type: "settings" })
        expect(parseBuiltinCommand("/model claude")).toEqual({ type: "model", query: "claude" })
        expect(parseBuiltinCommand("/model --refresh")).toEqual({ type: "model", refresh: true })
        expect(parseBuiltinCommand("/new Sprint Review")).toEqual({ type: "new", title: "Sprint Review" })
        expect(parseBuiltinCommand("/chats docker")).toEqual({ type: "chats", query: "docker" })
        expect(parseBuiltinCommand("/copy code")).toEqual({ type: "copy", mode: "code" })
        expect(parseBuiltinCommand("/copy")).toEqual({ type: "copy", mode: "all" })
        expect(parseBuiltinCommand("/t hello")).toBeNull()
    })

    test("expands built-in and custom {{input}} shortcuts", () => {
        const tr = expandShortcut("/t Good morning", DEFAULT_SHORTCUTS)
        expect(tr?.expandedPrompt).toBe("Translate to Turkish: Good morning")

        const lt = expandShortcut("/lt", DEFAULT_SHORTCUTS)
        expect(lt?.expandedPrompt).toBe("Translate the last answer to Turkish")

        const custom = expandShortcut("/fix const x: number = 'a'", {
            fix: "Fix this TypeScript bug concisely:\n{{input}}",
        })
        expect(custom?.expandedPrompt).toBe("Fix this TypeScript bug concisely:\nconst x: number = 'a'")
    })

    test("extracts the last fenced code block from markdown", () => {
        const md = [
            "First:",
            "```js",
            "console.log(1)",
            "```",
            "Second:",
            "```ts",
            "const answer: number = 42",
            "```",
        ].join("\n")

        expect(extractLastCodeBlock(md)).toBe("const answer: number = 42")
        expect(extractLastCodeBlock("No code blocks here")).toBeNull()
    })

    test("parses CLI flags and positional prompts cleanly", () => {
        const parsed = parseCliArgs([
            "-m",
            "openai/gpt-4o-mini",
            "--raw",
            "--no-stream",
            "explain",
            "bun",
            "sqlite",
        ])
        expect(parsed.model).toBe("openai/gpt-4o-mini")
        expect(parsed.raw).toBe(true)
        expect(parsed.noStream).toBe(true)
        expect(parsed.promptParts).toEqual(["explain", "bun", "sqlite"])
    })
})
