import { describe, expect, test } from "bun:test"
import { parseSseDataLine, runChatCompletion } from "../src/openrouter/client"

function makeSseResponse(chunks: string[]): Response {
    const encoder = new TextEncoder()
    const stream = new ReadableStream<Uint8Array>({
        start(controller) {
            for (const c of chunks) {
                controller.enqueue(encoder.encode(c))
            }
            controller.close()
        },
    })
    return new Response(stream, {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
    })
}

describe("OpenRouter streaming client", () => {
    test("parses SSE lines including keep-alive comments, reasoning, tokens, usage, and DONE", () => {
        expect(parseSseDataLine(": OPENROUTER PROCESSING")).toBeNull()
        expect(parseSseDataLine("data: [DONE]")).toEqual({ done: true })

        const reasoningEvt = parseSseDataLine(
            `data: ${JSON.stringify({ choices: [{ delta: { reasoning: "Let me think..." } }] })}`,
        )
        expect(reasoningEvt?.reasoningDelta).toBe("Let me think...")

        const usageEvt = parseSseDataLine(
            `data: ${JSON.stringify({
                model: "google/gemini-2.5-flash",
                usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150, cost: 0.00012 },
            })}`,
        )
        expect(usageEvt?.usage?.costUsd).toBe(0.00012)
        expect(usageEvt?.usage?.promptTokens).toBe(100)
    })

    test("streams fragmented SSE chunks, collects reasoning + content + exact cost", async () => {
        const sseChunks = [
            ": OPENROUTER PROCESSING\n\n",
            'data: {"model":"deepseek/deepseek-r1","choices":[{"delta":{"reasoning":"Step 1"}}]}\n\n',
            'data: {"choices":[{"delta":{"content":"Hel',
            'lo "}}]}\n\ndata: {"choices":[{"delta":{"content":"world!"}}]}\n\n',
            'data: {"usage":{"prompt_tokens":42,"completion_tokens":18,"total_tokens":60,"cost":0.00031}}\n\n',
            "data: [DONE]\n\n",
        ]

        const receivedTokens: string[] = []
        const receivedReasoning: string[] = []
        let capturedBody: Record<string, unknown> = {}

        const mockFetch = (async (_url: string, init?: RequestInit) => {
            capturedBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>
            return makeSseResponse(sseChunks)
        }) as unknown as typeof fetch

        const result = await runChatCompletion({
            apiKey: "sk-or-test",
            model: "deepseek/deepseek-r1",
            messages: [{ role: "user", content: "hi" }],
            temperature: 0.5,
            maxTokens: 512,
            topP: 1,
            reasoningEffort: "medium",
            stream: true,
            fetchImpl: mockFetch,
            onToken: (t) => receivedTokens.push(t),
            onReasoning: (r) => receivedReasoning.push(r),
        })

        expect(capturedBody.reasoning).toEqual({ effort: "medium" })
        expect(capturedBody.usage).toEqual({ include: true })
        expect(receivedReasoning.join("")).toBe("Step 1")
        expect(receivedTokens.join("")).toBe("Hello world!")
        expect(result.content).toBe("Hello world!")
        expect(result.reasoning).toBe("Step 1")
        expect(result.usage.promptTokens).toBe(42)
        expect(result.usage.completionTokens).toBe(18)
        expect(result.usage.costUsd).toBeCloseTo(0.00031, 6)
        expect(result.cancelled).toBe(false)
    })

    test("estimates cost from modelPricing when OpenRouter omits usage.cost", async () => {
        const mockFetch = (async () =>
            new Response(
                JSON.stringify({
                    model: "openai/gpt-4o-mini",
                    choices: [{ message: { content: "Pong" } }],
                    usage: { prompt_tokens: 1_000_000, completion_tokens: 500_000 },
                }),
                { status: 200, headers: { "Content-Type": "application/json" } },
            )) as unknown as typeof fetch

        const res = await runChatCompletion({
            apiKey: "sk-or-test",
            model: "openai/gpt-4o-mini",
            messages: [{ role: "user", content: "ping" }],
            temperature: 0.7,
            maxTokens: 256,
            topP: 1,
            stream: false,
            modelPricing: { promptPricePerMillion: 0.15, completionPricePerMillion: 0.6 },
            fetchImpl: mockFetch,
        })

        expect(res.content).toBe("Pong")
        expect(res.usage.costEstimated).toBe(true)
        expect(res.usage.costUsd).toBeCloseTo(0.45, 5)
    })

    test("returns cancelled=true cleanly when aborted mid-stream", async () => {
        const ac = new AbortController()
        const encoder = new TextEncoder()

        const mockFetch = (async (_url: string, init?: RequestInit) => {
            const stream = new ReadableStream<Uint8Array>({
                start(controller) {
                    controller.enqueue(
                        encoder.encode('data: {"choices":[{"delta":{"content":"Partial"}}]}\n\n'),
                    )
                    init?.signal?.addEventListener("abort", () => {
                        controller.error(new DOMException("Aborted", "AbortError"))
                    })
                },
            })
            return new Response(stream, {
                status: 200,
                headers: { "Content-Type": "text/event-stream" },
            })
        }) as unknown as typeof fetch

        const res = await runChatCompletion({
            apiKey: "sk-or-test",
            model: "google/gemini-2.5-flash",
            messages: [{ role: "user", content: "write a book" }],
            temperature: 0.7,
            maxTokens: 512,
            topP: 1,
            stream: true,
            signal: ac.signal,
            fetchImpl: mockFetch,
            onToken: () => ac.abort(),
        })

        expect(res.cancelled).toBe(true)
        expect(res.content).toBe("Partial")
    })

    test("surfaces detailed OpenRouter HTTP errors", async () => {
        const mockFetch = (async () =>
            new Response(JSON.stringify({ error: { message: "Insufficient credits" } }), {
                status: 402,
                statusText: "Payment Required",
            })) as unknown as typeof fetch

        await expect(
            runChatCompletion({
                apiKey: "sk-or-test",
                model: "google/gemini-2.5-flash",
                messages: [{ role: "user", content: "hi" }],
                temperature: 0.7,
                maxTokens: 128,
                topP: 1,
                stream: true,
                fetchImpl: mockFetch,
            }),
        ).rejects.toThrow("402: Insufficient credits")
    })
})
