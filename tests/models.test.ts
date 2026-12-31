import { afterEach, describe, expect, test } from "bun:test"
import * as fs from "fs/promises"
import * as os from "os"
import * as path from "path"
import {
    formatContextLength,
    formatModelPrice,
    fuzzyScore,
    loadModelsCatalog,
    normalizeRawModel,
    searchModels,
    shortModelName,
} from "../src/openrouter/models"
import type { OpenRouterModel } from "../src/openrouter/types"

const tempDirs: string[] = []

afterEach(async () => {
    while (tempDirs.length > 0) {
        await fs.rm(tempDirs.pop()!, { recursive: true, force: true }).catch(() => {})
    }
})

const SAMPLE_MODELS: OpenRouterModel[] = [
    {
        id: "google/gemini-2.5-flash",
        name: "Google: Gemini 2.5 Flash",
        contextLength: 1_000_000,
        promptPricePerMillion: 0.15,
        completionPricePerMillion: 0.6,
        isFree: false,
        supportsReasoning: true,
    },
    {
        id: "anthropic/claude-sonnet-4",
        name: "Anthropic: Claude Sonnet 4",
        contextLength: 200_000,
        promptPricePerMillion: 3,
        completionPricePerMillion: 15,
        isFree: false,
        supportsReasoning: true,
    },
    {
        id: "deepseek/deepseek-r1:free",
        name: "DeepSeek: R1 (free)",
        contextLength: 163_840,
        promptPricePerMillion: 0,
        completionPricePerMillion: 0,
        isFree: true,
        supportsReasoning: true,
    },
    {
        id: "openai/gpt-4o-mini",
        name: "OpenAI: GPT-4o Mini",
        contextLength: 128_000,
        promptPricePerMillion: 0.15,
        completionPricePerMillion: 0.6,
        isFree: false,
        supportsReasoning: false,
    },
]

describe("OpenRouter models catalog", () => {
    test("normalizes pricing, free tier, and reasoning support", () => {
        const paid = normalizeRawModel({
            id: "openai/gpt-4o-mini",
            name: "GPT-4o Mini",
            context_length: 128000,
            pricing: { prompt: "0.00000015", completion: "0.0000006" },
            supported_parameters: ["temperature", "top_p"],
        })!
        expect(paid.promptPricePerMillion).toBeCloseTo(0.15, 5)
        expect(paid.completionPricePerMillion).toBeCloseTo(0.6, 5)
        expect(paid.isFree).toBe(false)
        expect(paid.supportsReasoning).toBe(false)

        const free = normalizeRawModel({
            id: "deepseek/deepseek-r1:free",
            pricing: { prompt: "0", completion: "0" },
            supported_parameters: ["reasoning"],
        })!
        expect(free.isFree).toBe(true)
        expect(free.supportsReasoning).toBe(true)
    })

    test("fuzzy search and tab filters rank accurately", () => {
        expect(fuzzyScore("gemini flash", "google/gemini-2.5-flash")).toBeGreaterThan(0)
        expect(fuzzyScore("clds4", "anthropic/claude-sonnet-4")).toBeGreaterThan(0)
        expect(fuzzyScore("zzzz", "openai/gpt-4o-mini")).toBe(0)

        const flashResults = searchModels(SAMPLE_MODELS, "gemini flash")
        expect(flashResults[0]?.id).toBe("google/gemini-2.5-flash")

        const freeOnly = searchModels(SAMPLE_MODELS, "", { tab: "free" })
        expect(freeOnly.map((m) => m.id)).toEqual(["deepseek/deepseek-r1:free"])

        const favsOnly = searchModels(SAMPLE_MODELS, "", {
            tab: "favorites",
            favorites: ["anthropic/claude-sonnet-4"],
        })
        expect(favsOnly.map((m) => m.id)).toEqual(["anthropic/claude-sonnet-4"])

        const recentOrder = searchModels(SAMPLE_MODELS, "", {
            tab: "recent",
            recentModels: ["openai/gpt-4o-mini", "google/gemini-2.5-flash"],
        })
        expect(recentOrder.map((m) => m.id)).toEqual([
            "openai/gpt-4o-mini",
            "google/gemini-2.5-flash",
        ])
    })

    test("caches fetched models and falls back to stale cache on network error", async () => {
        const dir = await fs.mkdtemp(path.join(os.tmpdir(), "pixie-models-"))
        tempDirs.push(dir)
        const cacheFile = path.join(dir, "models-cache.json")

        let calls = 0
        const okFetch = (async () => {
            calls++
            return new Response(
                JSON.stringify({
                    data: [
                        {
                            id: "google/gemini-2.5-flash",
                            name: "Gemini 2.5 Flash",
                            context_length: 1_000_000,
                            pricing: { prompt: "0.00000015", completion: "0.0000006" },
                        },
                    ],
                }),
                { status: 200, headers: { "Content-Type": "application/json" } },
            )
        }) as unknown as typeof fetch

        const first = await loadModelsCatalog({ cacheFile, fetchImpl: okFetch })
        expect(first.fromCache).toBe(false)
        expect(first.models).toHaveLength(1)
        expect(calls).toBe(1)

        // Second call hits cache without fetching
        const second = await loadModelsCatalog({ cacheFile, fetchImpl: okFetch })
        expect(second.fromCache).toBe(true)
        expect(calls).toBe(1)

        // Forced refresh when offline gracefully returns cached data with warning
        const failingFetch = (async () => {
            throw new Error("Network unreachable")
        }) as unknown as typeof fetch
        const fallback = await loadModelsCatalog({
            cacheFile,
            forceRefresh: true,
            fetchImpl: failingFetch,
        })
        expect(fallback.fromCache).toBe(true)
        expect(fallback.models).toHaveLength(1)
        expect(fallback.warning).toContain("Network unreachable")
    })

    test("formats context length, price, and short model name", () => {
        expect(formatContextLength(1_000_000)).toBe("1M")
        expect(formatContextLength(128_000)).toBe("128K")
        expect(formatModelPrice(SAMPLE_MODELS[2])).toBe("free")
        expect(formatModelPrice(SAMPLE_MODELS[0])).toBe("$0.15/$0.60 /1M")
        expect(shortModelName("anthropic/claude-sonnet-4")).toBe("claude-sonnet-4")
    })
})
