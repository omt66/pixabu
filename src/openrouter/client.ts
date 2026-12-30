import type {
    ChatMessage,
    CompletionRequestOptions,
    CompletionResult,
    OpenRouterKeyInfo,
    UsageInfo,
} from "./types"

export const OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1"

interface RawUsage {
    prompt_tokens?: number
    completion_tokens?: number
    total_tokens?: number
    cost?: number
    completion_tokens_details?: {
        reasoning_tokens?: number
    }
}

interface RawStreamChunk {
    id?: string
    model?: string
    error?: { message?: string; code?: number }
    usage?: RawUsage
    choices?: Array<{
        finish_reason?: string | null
        delta?: {
            content?: string | null
            reasoning?: string | null
            reasoning_content?: string | null
        }
        message?: {
            content?: string | null
            reasoning?: string | null
            reasoning_content?: string | null
        }
    }>
}

export function buildDateTimeContext(now: Date = new Date()): string {
    const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]
    const day = days[now.getDay()]
    const datePart = now.toLocaleDateString("en-US", {
        year: "numeric",
        month: "short",
        day: "numeric",
    })
    const timePart = now.toLocaleTimeString("en-US", {
        hour: "numeric",
        minute: "2-digit",
        hour12: true,
    })
    return `Current date and time: ${day}, ${datePart}, ${timePart}. Only mention the date or time when relevant or asked.`
}

export function buildSystemMessages(systemPrompt: string, now: Date = new Date()): ChatMessage[] {
    return [
        {
            role: "system",
            content: `${systemPrompt.trim()}\n\n${buildDateTimeContext(now)}`,
        },
    ]
}

export interface ParsedSseEvent {
    done?: boolean
    model?: string
    contentDelta?: string
    reasoningDelta?: string
    usage?: UsageInfo
    error?: string
}

function mapUsage(raw?: RawUsage): UsageInfo | undefined {
    if (!raw) return undefined
    const promptTokens = raw.prompt_tokens ?? 0
    const completionTokens = raw.completion_tokens ?? 0
    const totalTokens = raw.total_tokens ?? promptTokens + completionTokens
    return {
        promptTokens,
        completionTokens,
        totalTokens,
        reasoningTokens: raw.completion_tokens_details?.reasoning_tokens,
        costUsd: typeof raw.cost === "number" && Number.isFinite(raw.cost) ? raw.cost : undefined,
    }
}

export function parseSseDataLine(line: string): ParsedSseEvent | null {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith(":")) return null
    if (!trimmed.startsWith("data:")) return null

    const payload = trimmed.slice("data:".length).trim()
    if (!payload) return null
    if (payload === "[DONE]") return { done: true }

    let json: RawStreamChunk
    try {
        json = JSON.parse(payload) as RawStreamChunk
    } catch {
        return null
    }

    if (json.error?.message) {
        return { error: json.error.message }
    }

    const delta = json.choices?.[0]?.delta
    const reasoningDelta = delta?.reasoning ?? delta?.reasoning_content ?? undefined
    const contentDelta = delta?.content ?? undefined
    const usage = mapUsage(json.usage)

    if (!contentDelta && !reasoningDelta && !usage && !json.model) {
        return null
    }

    return {
        model: json.model,
        contentDelta: contentDelta || undefined,
        reasoningDelta: reasoningDelta || undefined,
        usage,
    }
}

function finalizeUsage(
    usage: UsageInfo,
    pricing?: { promptPricePerMillion: number; completionPricePerMillion: number },
): UsageInfo {
    if (typeof usage.costUsd === "number") return usage
    if (!pricing) return usage
    if (usage.promptTokens === 0 && usage.completionTokens === 0) return usage

    const estimated =
        (usage.promptTokens / 1_000_000) * pricing.promptPricePerMillion +
        (usage.completionTokens / 1_000_000) * pricing.completionPricePerMillion

    return {
        ...usage,
        costUsd: estimated,
        costEstimated: true,
    }
}

export async function runChatCompletion(options: CompletionRequestOptions): Promise<CompletionResult> {
    if (!options.apiKey?.trim()) {
        throw new Error("OpenRouter API key is not configured. Run /settings to add your key.")
    }

    const fetchFn = options.fetchImpl ?? fetch
    const startTime = Date.now()

    const body: Record<string, unknown> = {
        model: options.model,
        messages: options.messages,
        temperature: options.temperature,
        max_tokens: options.maxTokens,
        top_p: options.topP,
        stream: options.stream,
        usage: { include: true },
    }

    if (options.reasoningEffort && options.reasoningEffort !== "off") {
        body.reasoning = { effort: options.reasoningEffort }
    }

    const headers: Record<string, string> = {
        "Content-Type": "application/json",
        Authorization: `Bearer ${options.apiKey.trim()}`,
        "HTTP-Referer": options.siteUrl || "https://github.com/omt66/pixai",
        "X-Title": options.appName || "PixAI",
    }

    let response: Response
    try {
        response = await fetchFn(`${OPENROUTER_BASE_URL}/chat/completions`, {
            method: "POST",
            headers,
            body: JSON.stringify(body),
            signal: options.signal,
        })
    } catch (err) {
        if (options.signal?.aborted) {
            return {
                content: "",
                reasoning: "",
                usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
                model: options.model,
                elapsedMs: Date.now() - startTime,
                cancelled: true,
            }
        }
        throw err
    }

    if (!response.ok) {
        let errorMessage = `${response.status} ${response.statusText}`
        try {
            const errJson = (await response.json()) as {
                error?: { message?: string; metadata?: { raw?: string } }
            }
            const detail = errJson.error?.message || errJson.error?.metadata?.raw
            if (detail) errorMessage = `${response.status}: ${detail}`
        } catch {
            const text = await response.text().catch(() => "")
            if (text.trim()) errorMessage = `${response.status}: ${text.trim().slice(0, 240)}`
        }
        throw new Error(errorMessage)
    }

    if (!options.stream) {
        const json = (await response.json()) as RawStreamChunk
        if (json.error?.message) throw new Error(json.error.message)
        options.onFirstChunk?.()
        const msg = json.choices?.[0]?.message
        const content = msg?.content ?? ""
        const reasoning = msg?.reasoning ?? msg?.reasoning_content ?? ""
        if (reasoning) options.onReasoning?.(reasoning)
        if (content) options.onToken?.(content)
        const usage = finalizeUsage(
            mapUsage(json.usage) ?? { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
            options.modelPricing,
        )
        return {
            content,
            reasoning,
            usage,
            model: json.model || options.model,
            elapsedMs: Date.now() - startTime,
            cancelled: false,
        }
    }

    if (!response.body) {
        throw new Error("OpenRouter returned an empty response stream.")
    }

    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ""
    let content = ""
    let reasoning = ""
    let actualModel = options.model
    let usage: UsageInfo = { promptTokens: 0, completionTokens: 0, totalTokens: 0 }
    let sawFirstChunk = false
    let cancelled = false

    const handleLine = (line: string): boolean => {
        const evt = parseSseDataLine(line)
        if (!evt) return false
        if (evt.error) throw new Error(evt.error)
        if (evt.done) return true
        if (evt.model) actualModel = evt.model
        if (evt.usage) usage = evt.usage

        if (evt.reasoningDelta) {
            if (!sawFirstChunk) {
                sawFirstChunk = true
                options.onFirstChunk?.()
            }
            reasoning += evt.reasoningDelta
            options.onReasoning?.(evt.reasoningDelta)
        }
        if (evt.contentDelta) {
            if (!sawFirstChunk) {
                sawFirstChunk = true
                options.onFirstChunk?.()
            }
            content += evt.contentDelta
            options.onToken?.(evt.contentDelta)
        }
        return false
    }

    try {
        while (true) {
            const { value, done } = await reader.read()
            if (done) break

            buffer += decoder.decode(value, { stream: true })
            const lines = buffer.split(/\r?\n/)
            buffer = lines.pop() ?? ""

            let reachedDone = false
            for (const line of lines) {
                if (handleLine(line)) {
                    reachedDone = true
                    break
                }
            }
            if (reachedDone) break
        }

        const trailing = buffer + decoder.decode()
        if (trailing.trim()) {
            for (const line of trailing.split(/\r?\n/)) {
                if (handleLine(line)) break
            }
        }
    } catch (err) {
        if (options.signal?.aborted) {
            cancelled = true
        } else {
            throw err
        }
    } finally {
        reader.releaseLock()
    }

    return {
        content,
        reasoning,
        usage: finalizeUsage(usage, options.modelPricing),
        model: actualModel,
        elapsedMs: Date.now() - startTime,
        cancelled,
    }
}

export async function fetchKeyInfo(
    apiKey: string,
    fetchImpl: typeof fetch = fetch,
): Promise<OpenRouterKeyInfo> {
    if (!apiKey.trim()) {
        throw new Error("API key is empty.")
    }

    const response = await fetchImpl(`${OPENROUTER_BASE_URL}/key`, {
        method: "GET",
        headers: {
            Authorization: `Bearer ${apiKey.trim()}`,
        },
    })

    if (!response.ok) {
        throw new Error(`Key verification failed (${response.status} ${response.statusText})`)
    }

    const json = (await response.json()) as {
        data?: {
            label?: string
            usage?: number
            usage_daily?: number
            usage_monthly?: number
            limit?: number | null
            limit_remaining?: number | null
            is_free_tier?: boolean
        }
    }

    const d = json.data ?? {}
    return {
        label: d.label,
        usage: typeof d.usage === "number" ? d.usage : undefined,
        usageDaily: typeof d.usage_daily === "number" ? d.usage_daily : undefined,
        usageMonthly: typeof d.usage_monthly === "number" ? d.usage_monthly : undefined,
        limit: d.limit ?? null,
        limitRemaining: d.limit_remaining ?? null,
        isFreeTier: d.is_free_tier,
    }
}
