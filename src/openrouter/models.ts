import * as fs from "fs/promises"
import * as path from "path"
import { OPENROUTER_BASE_URL } from "./client"
import type { OpenRouterModel } from "./types"

interface RawOpenRouterModel {
    id?: string
    name?: string
    description?: string
    context_length?: number
    created?: number
    pricing?: {
        prompt?: string | number
        completion?: string | number
    }
    architecture?: {
        modality?: string
    }
    supported_parameters?: string[]
}

interface ModelsCachePayload {
    fetchedAt: number
    models: OpenRouterModel[]
}

export const DEFAULT_CACHE_TTL_MS = 12 * 60 * 60 * 1000 // 12 hours

function parsePerMillion(raw?: string | number): number {
    if (raw === undefined || raw === null) return 0
    const n = typeof raw === "number" ? raw : Number(raw)
    if (!Number.isFinite(n) || n < 0) return 0
    return n * 1_000_000
}

export function normalizeRawModel(raw: RawOpenRouterModel): OpenRouterModel | null {
    const id = raw.id?.trim()
    if (!id) return null
    const promptPricePerMillion = parsePerMillion(raw.pricing?.prompt)
    const completionPricePerMillion = parsePerMillion(raw.pricing?.completion)
    const isFree =
        id.endsWith(":free") || (promptPricePerMillion === 0 && completionPricePerMillion === 0)
    const params = Array.isArray(raw.supported_parameters) ? raw.supported_parameters : []
    const supportsReasoning =
        params.includes("reasoning") || params.includes("include_reasoning")

    return {
        id,
        name: raw.name?.trim() || id,
        description: raw.description?.trim(),
        contextLength: typeof raw.context_length === "number" ? raw.context_length : 0,
        promptPricePerMillion,
        completionPricePerMillion,
        isFree,
        supportsReasoning,
        modality: raw.architecture?.modality,
        created: raw.created,
    }
}

export async function fetchOpenRouterModels(
    fetchImpl: typeof fetch = fetch,
): Promise<OpenRouterModel[]> {
    const response = await fetchImpl(`${OPENROUTER_BASE_URL}/models`, {
        method: "GET",
        headers: {
            Accept: "application/json",
        },
    })

    if (!response.ok) {
        throw new Error(`Failed to fetch OpenRouter models (${response.status} ${response.statusText})`)
    }

    const json = (await response.json()) as { data?: RawOpenRouterModel[] }
    const list = Array.isArray(json.data) ? json.data : []
    const models: OpenRouterModel[] = []
    for (const raw of list) {
        const normalized = normalizeRawModel(raw)
        if (normalized) models.push(normalized)
    }

    // Sort newest/popular-feeling alphabetically by ID as a stable baseline
    models.sort((a, b) => a.id.localeCompare(b.id))
    return models
}

export interface LoadModelsOptions {
    cacheFile: string
    forceRefresh?: boolean
    ttlMs?: number
    fetchImpl?: typeof fetch
}

export interface LoadModelsResult {
    models: OpenRouterModel[]
    fromCache: boolean
    fetchedAt: number
    warning?: string
}

export async function loadModelsCatalog(options: LoadModelsOptions): Promise<LoadModelsResult> {
    const ttlMs = options.ttlMs ?? DEFAULT_CACHE_TTL_MS
    let cached: ModelsCachePayload | null = null

    try {
        const raw = await fs.readFile(options.cacheFile, "utf8")
        const parsed = JSON.parse(raw) as Partial<ModelsCachePayload>
        if (Array.isArray(parsed.models) && typeof parsed.fetchedAt === "number") {
            cached = { fetchedAt: parsed.fetchedAt, models: parsed.models }
        }
    } catch {
        cached = null
    }

    const now = Date.now()
    if (!options.forceRefresh && cached && now - cached.fetchedAt < ttlMs && cached.models.length > 0) {
        return {
            models: cached.models,
            fromCache: true,
            fetchedAt: cached.fetchedAt,
        }
    }

    try {
        const models = await fetchOpenRouterModels(options.fetchImpl)
        const payload: ModelsCachePayload = { fetchedAt: now, models }
        await fs.mkdir(path.dirname(options.cacheFile), { recursive: true })
        await fs.writeFile(options.cacheFile, JSON.stringify(payload), "utf8")
        return {
            models,
            fromCache: false,
            fetchedAt: now,
        }
    } catch (err) {
        if (cached && cached.models.length > 0) {
            return {
                models: cached.models,
                fromCache: true,
                fetchedAt: cached.fetchedAt,
                warning: `Using cached model list (${err instanceof Error ? err.message : String(err)})`,
            }
        }
        throw err
    }
}

export function fuzzyScore(query: string, target: string): number {
    const q = query.trim().toLowerCase()
    const t = target.toLowerCase()
    if (!q) return 1
    if (t === q) return 1000
    if (t.startsWith(q)) return 800 - (t.length - q.length) * 0.1

    const idx = t.indexOf(q)
    if (idx !== -1) {
        // Bonus if match starts right after a separator (/ - _ space)
        const sepBonus = idx === 0 || "/-_ :".includes(t[idx - 1]) ? 80 : 0
        return 500 + sepBonus - idx * 0.5
    }

    // Multi-token AND match (e.g. "claude 3.7" or "gemini flash")
    const tokens = q.split(/\s+/).filter(Boolean)
    if (tokens.length > 1) {
        let tokenScore = 0
        for (const tok of tokens) {
            const pos = t.indexOf(tok)
            if (pos === -1) {
                tokenScore = 0
                break
            }
            tokenScore += 180 - Math.min(pos, 100) * 0.5
        }
        if (tokenScore > 0) return tokenScore
    }

    // Ordered character subsequence match
    let qi = 0
    let streak = 0
    let score = 0
    for (let ti = 0; ti < t.length && qi < q.length; ti++) {
        if (t[ti] === q[qi]) {
            streak++
            score += 10 + streak * 4
            if (ti === 0 || "/-_ :".includes(t[ti - 1])) score += 8
            qi++
        } else {
            streak = 0
        }
    }

    if (qi !== q.length) return 0
    return Math.max(1, score - (t.length - q.length) * 0.15)
}

export type ModelFilterTab = "all" | "favorites" | "recent" | "free"

export interface SearchModelsOptions {
    tab?: ModelFilterTab
    favorites?: string[]
    recentModels?: string[]
}

export function searchModels(
    models: OpenRouterModel[],
    query: string,
    options: SearchModelsOptions = {},
): OpenRouterModel[] {
    const tab = options.tab ?? "all"
    const favSet = new Set(options.favorites ?? [])
    const recentOrder = new Map<string, number>()
    ;(options.recentModels ?? []).forEach((id, idx) => recentOrder.set(id, idx))

    let filtered = models
    if (tab === "favorites") {
        filtered = models.filter((m) => favSet.has(m.id))
    } else if (tab === "recent") {
        filtered = models.filter((m) => recentOrder.has(m.id))
    } else if (tab === "free") {
        filtered = models.filter((m) => m.isFree)
    }

    const q = query.trim()
    const scored = filtered
        .map((model) => {
            const idScore = fuzzyScore(q, model.id)
            const nameScore = fuzzyScore(q, model.name) * 0.85
            const base = q ? Math.max(idScore, nameScore) : 1
            if (base <= 0) return null

            let boost = 0
            if (favSet.has(model.id)) boost += 30
            if (recentOrder.has(model.id)) {
                boost += 20 - Math.min(recentOrder.get(model.id)!, 15)
            }
            return { model, score: base + boost, recentIdx: recentOrder.get(model.id) }
        })
        .filter((x): x is NonNullable<typeof x> => x !== null)

    scored.sort((a, b) => {
        if (!q && tab === "recent") {
            return (a.recentIdx ?? 999) - (b.recentIdx ?? 999)
        }
        if (b.score !== a.score) return b.score - a.score
        return a.model.id.localeCompare(b.model.id)
    })

    return scored.map((s) => s.model)
}

export function formatContextLength(ctx: number): string {
    if (!ctx || ctx <= 0) return "-"
    if (ctx >= 1_000_000) {
        const m = ctx / 1_000_000
        return `${Number.isInteger(m) ? m : m.toFixed(1)}M`
    }
    if (ctx >= 1_000) {
        return `${Math.round(ctx / 1_000)}K`
    }
    return String(ctx)
}

function formatDollarCompact(perMillion: number): string {
    if (perMillion === 0) return "$0"
    if (perMillion < 0.01) return `$${perMillion.toFixed(4)}`
    if (perMillion < 1) return `$${perMillion.toFixed(2)}`
    if (perMillion < 10) return `$${perMillion.toFixed(2)}`
    return `$${perMillion.toFixed(1)}`
}

export function formatModelPrice(model: OpenRouterModel): string {
    if (model.isFree) return "free"
    return `${formatDollarCompact(model.promptPricePerMillion)}/${formatDollarCompact(model.completionPricePerMillion)} /1M`
}

export function shortModelName(modelId: string): string {
    const slash = modelId.indexOf("/")
    return slash >= 0 ? modelId.slice(slash + 1) : modelId
}
