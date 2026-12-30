import type { ReasoningEffort } from "../config/schema"

export interface ChatMessage {
    role: "system" | "user" | "assistant"
    content: string
}

export interface UsageInfo {
    promptTokens: number
    completionTokens: number
    totalTokens: number
    reasoningTokens?: number
    costUsd?: number
    costEstimated?: boolean
}

export interface OpenRouterModel {
    id: string
    name: string
    description?: string
    contextLength: number
    promptPricePerMillion: number
    completionPricePerMillion: number
    isFree: boolean
    supportsReasoning: boolean
    modality?: string
    created?: number
}

export interface OpenRouterKeyInfo {
    label?: string
    usage?: number
    usageDaily?: number
    usageMonthly?: number
    limit?: number | null
    limitRemaining?: number | null
    isFreeTier?: boolean
}

export interface CompletionRequestOptions {
    apiKey: string
    model: string
    messages: ChatMessage[]
    temperature: number
    maxTokens: number
    topP: number
    reasoningEffort?: ReasoningEffort
    stream: boolean
    siteUrl?: string
    appName?: string
    signal?: AbortSignal
    modelPricing?: { promptPricePerMillion: number; completionPricePerMillion: number }
    onFirstChunk?: () => void
    onToken?: (token: string) => void
    onReasoning?: (delta: string) => void
    fetchImpl?: typeof fetch
}

export interface CompletionResult {
    content: string
    reasoning: string
    usage: UsageInfo
    model: string
    elapsedMs: number
    cancelled: boolean
}
