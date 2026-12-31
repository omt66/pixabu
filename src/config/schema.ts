export type ReasoningEffort = "off" | "low" | "medium" | "high"

export interface OpenRouterConfig {
    apiKey: string
    model: string
    favorites: string[]
    recentModels: string[]
    siteUrl: string
    appName: string
}

export interface GenerationConfig {
    temperature: number
    maxTokens: number
    topP: number
    reasoningEffort: ReasoningEffort
    showReasoning: boolean
    systemPrompt: string
}

export interface UiConfig {
    renderMarkdown: boolean
    showUsage: boolean
    showDateTime: boolean
    dateFormat: string
    stream: boolean
    autoTitle: boolean
    confirmExit: boolean
    monochrome: boolean
    mouseScroll: boolean
    showMascot: boolean
}

export interface PixConfig {
    openrouter: OpenRouterConfig
    generation: GenerationConfig
    ui: UiConfig
    shortcuts: Record<string, string>
}

export const DEFAULT_MODEL = "google/gemini-3.5-flash-lite"
export const DEFAULT_DATE_FORMAT = "D MMM YYYY/ddd"

export const DEFAULT_SYSTEM_PROMPT = [
    "You are Pixie, a helpful, concise, and accurate terminal assistant.",
    "Use clean Markdown formatting when helpful (fenced code blocks with language tags, concise lists).",
    "When asked about the current date or time, use the provided date and time context and include AM/PM.",
].join("\n")

export const DEFAULT_SHORTCUTS: Record<string, string> = {
    lin: "Linux",
    lins: "Create a realistic Ubuntu linux sandbox environment, respond only as terminal till the user exits",
    win: "Windows",
    mac: "macOS",
    rpi: "Raspberry Pi",
    js: "JavaScript",
    ts: "TypeScript",
    node: "Node.js",
    bun: "Bun.js",
    deno: "Deno",
    py: "Python",
    go: "Go",
    ja: "Java",
    java: "Java",
    kot: "Kotlin",
    kotlin: "Kotlin",
    eng: "Engineering",
    cs: "Computer Science",
    csharp: "C#",
    php: "PHP",
    w: "Explain the word in English, give synonyms, antonyms, and usage in a sentence",
    t: "Translate to Turkish",
    lt: "Translate the last answer to Turkish",
}

export const VALID_REASONING_EFFORTS: readonly ReasoningEffort[] = ["off", "low", "medium", "high"] as const

export function createDefaultConfig(): PixConfig {
    return {
        openrouter: {
            apiKey: "",
            model: DEFAULT_MODEL,
            favorites: [
                "google/gemini-2.5-flash",
                "anthropic/claude-sonnet-4",
                "openai/gpt-4o-mini",
            ],
            recentModels: [],
            siteUrl: "https://github.com/omt66/pixieai",
            appName: "Pixie",
        },
        generation: {
            temperature: 0.7,
            maxTokens: 4096,
            topP: 1,
            reasoningEffort: "off",
            showReasoning: true,
            systemPrompt: DEFAULT_SYSTEM_PROMPT,
        },
        ui: {
            renderMarkdown: true,
            showUsage: true,
            showDateTime: true,
            dateFormat: DEFAULT_DATE_FORMAT,
            stream: true,
            autoTitle: true,
            confirmExit: false,
            monochrome: false,
            mouseScroll: true,
            showMascot: true,
        },
        shortcuts: { ...DEFAULT_SHORTCUTS },
    }
}

function clampNumber(value: unknown, fallback: number, min: number, max: number): number {
    if (typeof value !== "number" || !Number.isFinite(value)) return fallback
    return Math.min(max, Math.max(min, value))
}

function normalizeStringArray(value: unknown, fallback: string[]): string[] {
    if (!Array.isArray(value)) return [...fallback]
    const seen = new Set<string>()
    const result: string[] = []
    for (const item of value) {
        if (typeof item === "string") {
            const trimmed = item.trim()
            if (trimmed && !seen.has(trimmed)) {
                seen.add(trimmed)
                result.push(trimmed)
            }
        }
    }
    return result
}

function normalizeShortcuts(value: unknown, fallback: Record<string, string>): Record<string, string> {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
        return { ...fallback }
    }
    const result: Record<string, string> = {}
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
        const cleanKey = key.trim().toLowerCase()
        if (cleanKey && typeof val === "string" && val.trim()) {
            result[cleanKey] = val.trim()
        }
    }
    return Object.keys(result).length > 0 ? result : { ...fallback }
}

export function normalizeConfig(raw: unknown): PixConfig {
    const defaults = createDefaultConfig()
    if (!raw || typeof raw !== "object") return defaults

    const obj = raw as Record<string, unknown>
    const or = (obj.openrouter && typeof obj.openrouter === "object"
        ? obj.openrouter
        : {}) as Record<string, unknown>
    const gen = (obj.generation && typeof obj.generation === "object"
        ? obj.generation
        : {}) as Record<string, unknown>
    const ui = (obj.ui && typeof obj.ui === "object"
        ? obj.ui
        : {}) as Record<string, unknown>

    const reasoningRaw = gen.reasoningEffort
    const reasoningEffort: ReasoningEffort =
        typeof reasoningRaw === "string" &&
            (VALID_REASONING_EFFORTS as readonly string[]).includes(reasoningRaw)
            ? (reasoningRaw as ReasoningEffort)
            : defaults.generation.reasoningEffort

    return {
        openrouter: {
            apiKey: typeof or.apiKey === "string" ? or.apiKey.trim() : defaults.openrouter.apiKey,
            model:
                typeof or.model === "string" && or.model.trim()
                    ? or.model.trim()
                    : defaults.openrouter.model,
            favorites: normalizeStringArray(or.favorites, defaults.openrouter.favorites),
            recentModels: normalizeStringArray(or.recentModels, defaults.openrouter.recentModels).slice(0, 12),
            siteUrl:
                typeof or.siteUrl === "string" && or.siteUrl.trim()
                    ? or.siteUrl.trim()
                    : defaults.openrouter.siteUrl,
            appName:
                typeof or.appName === "string" && or.appName.trim()
                    ? or.appName.trim()
                    : defaults.openrouter.appName,
        },
        generation: {
            temperature: clampNumber(gen.temperature, defaults.generation.temperature, 0, 2),
            maxTokens: Math.round(clampNumber(gen.maxTokens, defaults.generation.maxTokens, 64, 131072)),
            topP: clampNumber(gen.topP, defaults.generation.topP, 0.01, 1),
            reasoningEffort,
            showReasoning:
                typeof gen.showReasoning === "boolean"
                    ? gen.showReasoning
                    : defaults.generation.showReasoning,
            systemPrompt:
                typeof gen.systemPrompt === "string" && gen.systemPrompt.trim()
                    ? gen.systemPrompt
                    : defaults.generation.systemPrompt,
        },
        ui: {
            renderMarkdown:
                typeof ui.renderMarkdown === "boolean" ? ui.renderMarkdown : defaults.ui.renderMarkdown,
            showUsage: typeof ui.showUsage === "boolean" ? ui.showUsage : defaults.ui.showUsage,
            showDateTime:
                typeof ui.showDateTime === "boolean" ? ui.showDateTime : defaults.ui.showDateTime,
            dateFormat:
                typeof ui.dateFormat === "string" && ui.dateFormat.trim()
                    ? ui.dateFormat.trim()
                    : defaults.ui.dateFormat,
            stream: typeof ui.stream === "boolean" ? ui.stream : defaults.ui.stream,
            autoTitle: typeof ui.autoTitle === "boolean" ? ui.autoTitle : defaults.ui.autoTitle,
            confirmExit: typeof ui.confirmExit === "boolean" ? ui.confirmExit : defaults.ui.confirmExit,
            monochrome: typeof ui.monochrome === "boolean" ? ui.monochrome : defaults.ui.monochrome,
            mouseScroll:
                typeof ui.mouseScroll === "boolean" ? ui.mouseScroll : defaults.ui.mouseScroll,
            showMascot:
                typeof ui.showMascot === "boolean" ? ui.showMascot : defaults.ui.showMascot,
        },
        shortcuts: normalizeShortcuts(obj.shortcuts, defaults.shortcuts),
    }
}
