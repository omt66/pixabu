import { describe, expect, test } from "bun:test"
import { DEFAULT_SESSION_TITLE, deriveChatTitle, SessionStore } from "../src/storage/sessions"

describe("SQLite SessionStore", () => {
    test("creates sessions, auto-titles on first user message, and tracks tokens/cost", () => {
        const store = new SessionStore(":memory:")
        try {
            const session = store.createSession({ model: "google/gemini-2.5-flash" })
            expect(session.title).toBe(DEFAULT_SESSION_TITLE)

            store.addMessage(session.id, {
                role: "user",
                content: "Explain TypeScript discriminated unions",
                displayContent: "/ts Explain TypeScript discriminated unions",
            })
            store.addMessage(session.id, {
                role: "assistant",
                content: "Discriminated unions combine union types with a shared literal tag.",
                model: "google/gemini-2.5-flash",
                promptTokens: 120,
                completionTokens: 80,
                costUsd: 0.0005,
            })

            const updated = store.getSession(session.id)!
            expect(updated.title).toBe("Explain TypeScript discriminated unions")
            expect(updated.totalPromptTokens).toBe(120)
            expect(updated.totalCompletionTokens).toBe(80)
            expect(updated.totalCostUsd).toBeCloseTo(0.0005, 6)
        } finally {
            store.close()
        }
    })

    test("supports listing, searching, pinning, renaming, undo, retry, and export", () => {
        const store = new SessionStore(":memory:")
        try {
            const s1 = store.createSession({ model: "google/gemini-2.5-flash", title: "Docker Debugging" })
            const s2 = store.createSession({ model: "anthropic/claude-sonnet-4", title: "SQL Optimization" })

            store.addMessage(s1.id, { role: "user", content: "Why is my container exiting with 137?" })
            store.addMessage(s1.id, {
                role: "assistant",
                content: "Exit code 137 indicates OOM killer.",
                reasoning: "128 + 9 (SIGKILL) = 137",
                model: "google/gemini-2.5-flash",
                promptTokens: 50,
                completionTokens: 40,
                costUsd: 0.0002,
            })

            store.addMessage(s2.id, { role: "user", content: "Index this Postgres query" })

            // Pin s1 so it sorts ahead of newer s2
            expect(store.togglePinSession(s1.id)).toBe(true)
            const list = store.listSessions()
            expect(list[0].id).toBe(s1.id)
            expect(list[0].pinned).toBe(true)
            expect(list[0].messageCount).toBe(2)

            // Search
            expect(store.listSessions("postgres").map((s) => s.id)).toEqual([s2.id])
            expect(store.listSessions("claude").map((s) => s.id)).toEqual([s2.id])

            // Rename & Markdown export
            store.renameSession(s1.id, "OOM Exit 137 Investigation")
            const md = store.exportSessionMarkdown(s1.id)
            expect(md).toContain("# OOM Exit 137 Investigation")
            expect(md).toContain("<summary>Reasoning</summary>")
            expect(md).toContain("Exit code 137 indicates OOM killer.")

            // Remove last assistant message (for /retry) recalculates totals
            const removedAssistant = store.removeLastAssistantMessage(s1.id)
            expect(removedAssistant?.role).toBe("assistant")
            expect(store.getSession(s1.id)?.totalCompletionTokens).toBe(0)
            expect(store.getSession(s1.id)?.totalCostUsd).toBe(0)

            // Undo remaining user message
            const undone = store.undoLastTurn(s1.id)
            expect(undone).toHaveLength(1)
            expect(store.getMessages(s1.id)).toHaveLength(0)

            // Delete session
            store.deleteSession(s1.id)
            expect(store.getSession(s1.id)).toBeNull()
        } finally {
            store.close()
        }
    })

    test("deriveChatTitle strips slash shortcuts and truncates cleanly", () => {
        expect(deriveChatTitle("/ts how to narrow unknown types")).toBe("how to narrow unknown types")
        expect(deriveChatTitle("a".repeat(80)).length).toBeLessThanOrEqual(56)
    })
})
