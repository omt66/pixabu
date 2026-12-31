import * as fs from "fs/promises"
import * as os from "os"
import * as path from "path"
import { createDefaultConfig, normalizeConfig, type PixConfig } from "./schema"

export interface PixPaths {
    dir: string
    configFile: string
    dbFile: string
    modelsCacheFile: string
    historyFile: string
}

export function getPixPaths(customDir?: string): PixPaths {
    const dir = customDir || process.env.PIXIE_CONFIG_DIR || path.join(os.homedir(), ".config", "pixie")
    return {
        dir,
        configFile: path.join(dir, "config.toml"),
        dbFile: path.join(dir, "pixie.db"),
        modelsCacheFile: path.join(dir, "models-cache.json"),
        historyFile: path.join(dir, "input-history.json"),
    }
}

function formatTomlKey(key: string): string {
    return /^[A-Za-z0-9_-]+$/.test(key) ? key : JSON.stringify(key)
}

function formatTomlStringArray(values: string[]): string {
    if (values.length === 0) return "[]"
    return `[\n${values.map((v) => `  ${JSON.stringify(v)},`).join("\n")}\n]`
}

export function serializeConfig(config: PixConfig): string {
    const shortcutLines = Object.entries(config.shortcuts)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => `${formatTomlKey(k)} = ${JSON.stringify(v)}`)

    return [
        "# Pixie configuration",
        "# Edit directly or run /settings inside Pixie.",
        "",
        "[openrouter]",
        `apiKey = ${JSON.stringify(config.openrouter.apiKey)}`,
        `model = ${JSON.stringify(config.openrouter.model)}`,
        `favorites = ${formatTomlStringArray(config.openrouter.favorites)}`,
        `recentModels = ${formatTomlStringArray(config.openrouter.recentModels)}`,
        `siteUrl = ${JSON.stringify(config.openrouter.siteUrl)}`,
        `appName = ${JSON.stringify(config.openrouter.appName)}`,
        "",
        "[generation]",
        `temperature = ${config.generation.temperature}`,
        `maxTokens = ${config.generation.maxTokens}`,
        `topP = ${config.generation.topP}`,
        `reasoningEffort = ${JSON.stringify(config.generation.reasoningEffort)}`,
        `showReasoning = ${config.generation.showReasoning}`,
        `systemPrompt = ${JSON.stringify(config.generation.systemPrompt)}`,
        "",
        "[ui]",
        `renderMarkdown = ${config.ui.renderMarkdown}`,
        `showUsage = ${config.ui.showUsage}`,
        `showDateTime = ${config.ui.showDateTime}`,
        `dateFormat = ${JSON.stringify(config.ui.dateFormat)}`,
        `stream = ${config.ui.stream}`,
        `autoTitle = ${config.ui.autoTitle}`,
        `confirmExit = ${config.ui.confirmExit}`,
        `monochrome = ${config.ui.monochrome}`,
        `mouseScroll = ${config.ui.mouseScroll}`,
        `showMascot = ${config.ui.showMascot}`,
        "",
        "[shortcuts]",
        ...shortcutLines,
        "",
    ].join("\n")
}

export async function configExists(paths: PixPaths = getPixPaths()): Promise<boolean> {
    try {
        await fs.access(paths.configFile)
        return true
    } catch {
        return false
    }
}

export async function loadConfig(paths: PixPaths = getPixPaths()): Promise<PixConfig> {
    try {
        const text = await fs.readFile(paths.configFile, "utf8")
        const parsed = Bun.TOML.parse(text)
        return normalizeConfig(parsed)
    } catch {
        return createDefaultConfig()
    }
}

export async function saveConfig(config: PixConfig, paths: PixPaths = getPixPaths()): Promise<void> {
    const normalized = normalizeConfig(config)
    await fs.mkdir(paths.dir, { recursive: true })
    await fs.writeFile(paths.configFile, serializeConfig(normalized), { mode: 0o600 })
    if (process.platform !== "win32") {
        await fs.chmod(paths.configFile, 0o600).catch(() => {})
    }
}

export function resolveEffectiveApiKey(config: PixConfig, env: NodeJS.ProcessEnv = process.env): string {
    return (env.OPENROUTER_API_KEY?.trim() || config.openrouter.apiKey || "").trim()
}

export function resolveEffectiveModel(
    config: PixConfig,
    override?: string,
    env: NodeJS.ProcessEnv = process.env,
): string {
    return (override?.trim() || env.PIXIE_MODEL?.trim() || env.OPENROUTER_MODEL?.trim() || config.openrouter.model).trim()
}

export function recordRecentModel(config: PixConfig, modelId: string): PixConfig {
    const trimmed = modelId.trim()
    if (!trimmed) return config
    const recent = [trimmed, ...config.openrouter.recentModels.filter((m) => m !== trimmed)].slice(0, 12)
    return {
        ...config,
        openrouter: {
            ...config.openrouter,
            model: trimmed,
            recentModels: recent,
        },
    }
}

export function toggleFavoriteModel(config: PixConfig, modelId: string): { config: PixConfig; isFavorite: boolean } {
    const trimmed = modelId.trim()
    const exists = config.openrouter.favorites.includes(trimmed)
    const favorites = exists
        ? config.openrouter.favorites.filter((m) => m !== trimmed)
        : [trimmed, ...config.openrouter.favorites]
    return {
        isFavorite: !exists,
        config: {
            ...config,
            openrouter: {
                ...config.openrouter,
                favorites,
            },
        },
    }
}

export interface LegacyPikaImport {
    apiKey: string
    model?: string
    sourcePath: string
}

export async function detectLegacyPikaConfig(
    legacyPath: string = path.join(os.homedir(), ".config", "pikaai", "pikaai.config"),
): Promise<LegacyPikaImport | null> {
    try {
        const text = await fs.readFile(legacyPath, "utf8")
        const parsed = Bun.TOML.parse(text) as {
            openrouter?: { apiKey?: unknown; model?: unknown }
        }
        const apiKey = typeof parsed?.openrouter?.apiKey === "string" ? parsed.openrouter.apiKey.trim() : ""
        if (!apiKey) return null
        const model =
            typeof parsed?.openrouter?.model === "string" && parsed.openrouter.model.trim()
                ? parsed.openrouter.model.trim()
                : undefined
        return { apiKey, model, sourcePath: legacyPath }
    } catch {
        return null
    }
}

export function maskApiKey(apiKey: string): string {
    const trimmed = apiKey.trim()
    if (!trimmed) return "(not set)"
    if (trimmed.length <= 10) return "*".repeat(trimmed.length)
    return `${trimmed.slice(0, 8)}...${trimmed.slice(-4)}`
}
