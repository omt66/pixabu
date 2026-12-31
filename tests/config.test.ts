import { afterEach, describe, expect, test } from "bun:test"
import * as fs from "fs/promises"
import * as os from "os"
import * as path from "path"
import { createDefaultConfig, normalizeConfig } from "../src/config/schema"
import {
    detectLegacyPikaConfig,
    getPixPaths,
    loadConfig,
    maskApiKey,
    recordRecentModel,
    resolveEffectiveApiKey,
    resolveEffectiveModel,
    saveConfig,
    toggleFavoriteModel,
} from "../src/config/store"

const tempDirs: string[] = []

async function makeTempDir(): Promise<string> {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "pixie-cfg-"))
    tempDirs.push(dir)
    return dir
}

afterEach(async () => {
    while (tempDirs.length > 0) {
        const dir = tempDirs.pop()!
        await fs.rm(dir, { recursive: true, force: true }).catch(() => {})
    }
})

describe("config store", () => {
    test("round-trips TOML config including multiline system prompt and shortcuts", async () => {
        const dir = await makeTempDir()
        const paths = getPixPaths(dir)

        const cfg = createDefaultConfig()
        cfg.openrouter.apiKey = "sk-or-v1-test-key-123456"
        cfg.openrouter.model = "anthropic/claude-sonnet-4"
        cfg.generation.temperature = 0.35
        cfg.generation.maxTokens = 8192
        cfg.generation.reasoningEffort = "medium"
        cfg.generation.systemPrompt = "Line 1\nLine 2 with \"quotes\""
        expect(cfg.ui.showDateTime).toBe(true)
        expect(cfg.ui.dateFormat).toBe("D MMM YYYY/ddd")
        expect(cfg.ui.showMascot).toBe(true)
        cfg.ui.monochrome = true
        cfg.ui.showDateTime = false
        cfg.ui.dateFormat = "YYYY-MM-DD (ddd)"
        cfg.ui.showMascot = false
        cfg.shortcuts.sum = "Summarize cleanly: {{input}}"

        await saveConfig(cfg, paths)
        const loaded = await loadConfig(paths)

        expect(loaded.openrouter.apiKey).toBe("sk-or-v1-test-key-123456")
        expect(loaded.openrouter.model).toBe("anthropic/claude-sonnet-4")
        expect(loaded.generation.temperature).toBe(0.35)
        expect(loaded.generation.maxTokens).toBe(8192)
        expect(loaded.generation.reasoningEffort).toBe("medium")
        expect(loaded.generation.systemPrompt).toBe('Line 1\nLine 2 with "quotes"')
        expect(loaded.ui.monochrome).toBe(true)
        expect(loaded.ui.showDateTime).toBe(false)
        expect(loaded.ui.dateFormat).toBe("YYYY-MM-DD (ddd)")
        expect(loaded.ui.showMascot).toBe(false)
        expect(loaded.shortcuts.sum).toBe("Summarize cleanly: {{input}}")
    })

    test("clamps out-of-range generation settings safely", () => {
        const normalized = normalizeConfig({
            generation: {
                temperature: 99,
                maxTokens: 10,
                topP: -5,
                reasoningEffort: "ultra",
            },
        })

        expect(normalized.generation.temperature).toBe(2)
        expect(normalized.generation.maxTokens).toBe(64)
        expect(normalized.generation.topP).toBe(0.01)
        expect(normalized.generation.reasoningEffort).toBe("off")
    })

    test("records recent models and toggles favorites without duplicates", () => {
        let cfg = createDefaultConfig()
        cfg = recordRecentModel(cfg, "openai/gpt-4o-mini")
        cfg = recordRecentModel(cfg, "anthropic/claude-sonnet-4")
        cfg = recordRecentModel(cfg, "openai/gpt-4o-mini")

        expect(cfg.openrouter.model).toBe("openai/gpt-4o-mini")
        expect(cfg.openrouter.recentModels).toEqual([
            "openai/gpt-4o-mini",
            "anthropic/claude-sonnet-4",
        ])

        const added = toggleFavoriteModel(cfg, "deepseek/deepseek-r1")
        expect(added.isFavorite).toBe(true)
        expect(added.config.openrouter.favorites[0]).toBe("deepseek/deepseek-r1")

        const removed = toggleFavoriteModel(added.config, "deepseek/deepseek-r1")
        expect(removed.isFavorite).toBe(false)
        expect(removed.config.openrouter.favorites).not.toContain("deepseek/deepseek-r1")
    })

    test("resolves env overrides and masks API keys", () => {
        const cfg = createDefaultConfig()
        cfg.openrouter.apiKey = "sk-or-v1-saved-1234567890"
        cfg.openrouter.model = "google/gemini-2.5-flash"

        expect(resolveEffectiveApiKey(cfg, { OPENROUTER_API_KEY: "sk-or-v1-env" })).toBe("sk-or-v1-env")
        expect(resolveEffectiveApiKey(cfg, {})).toBe("sk-or-v1-saved-1234567890")
        expect(resolveEffectiveModel(cfg, "openai/gpt-4o", { PIXIE_MODEL: "x/y" })).toBe("openai/gpt-4o")
        expect(resolveEffectiveModel(cfg, undefined, { PIXIE_MODEL: "x/y" })).toBe("x/y")
        expect(maskApiKey("sk-or-v1-1234567890abcd")).toBe("sk-or-v1...abcd")
        expect(maskApiKey("")).toBe("(not set)")
    })

    test("detects legacy pikaai OpenRouter configuration", async () => {
        const dir = await makeTempDir()
        const legacyFile = path.join(dir, "pikaai.config")
        await fs.writeFile(
            legacyFile,
            `provider = "openrouter"\n[openrouter]\napiKey = "sk-or-legacy-key"\nmodel = "google/gemini-2.5-pro"\n`,
            "utf8",
        )

        const legacy = await detectLegacyPikaConfig(legacyFile)
        expect(legacy).not.toBeNull()
        expect(legacy?.apiKey).toBe("sk-or-legacy-key")
        expect(legacy?.model).toBe("google/gemini-2.5-pro")
    })
})
