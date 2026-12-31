import {
    getPixPaths,
    loadConfig,
    resolveEffectiveApiKey,
    resolveEffectiveModel,
    type PixPaths,
} from "../config/store"
import { buildSystemMessages, runChatCompletion } from "../openrouter/client"
import { loadModelsCatalog } from "../openrouter/models"
import { StreamingMarkdownRenderer } from "../ui/markdown"
import { formatDuration, formatUsd, setDateFormat, setMonochrome, theme } from "../ui/theme"
import { resolveAttachments } from "./attachments"
import { expandShortcut } from "./commands"

export interface OneShotOptions {
    prompt: string
    stdinText?: string
    modelOverride?: string
    systemOverride?: string
    raw?: boolean
    noStream?: boolean
    paths?: PixPaths
}

export async function runOneShot(options: OneShotOptions): Promise<number> {
    const paths = options.paths ?? getPixPaths()
    const config = await loadConfig(paths)
    setMonochrome(config.ui.monochrome)
    setDateFormat(config.ui.dateFormat)
    const apiKey = resolveEffectiveApiKey(config)
    if (!apiKey) {
        console.error(
            theme.error(
                "OpenRouter API key is not configured. Run `pixieai --settings` or set OPENROUTER_API_KEY.",
            ),
        )
        return 1
    }

    const model = resolveEffectiveModel(config, options.modelOverride)
    const rawMode = Boolean(options.raw || !process.stdout.isTTY)

    let promptBody = options.prompt.trim()
    const shortcut = expandShortcut(promptBody, config.shortcuts)
    if (shortcut) {
        promptBody = shortcut.expandedPrompt
    }

    const resolved = await resolveAttachments(promptBody)
    for (const warn of resolved.warnings) {
        console.error(theme.warn(`! ${warn}`))
    }

    let finalUserPrompt = resolved.promptWithContext
    if (options.stdinText && options.stdinText.trim()) {
        finalUserPrompt = finalUserPrompt
            ? `${finalUserPrompt}\n\n--- Piped stdin ---\n\`\`\`text\n${options.stdinText.trimEnd()}\n\`\`\``
            : options.stdinText.trimEnd()
    }

    if (!finalUserPrompt.trim()) {
        console.error(theme.error("No prompt provided."))
        return 1
    }

    // Try cached model pricing for cost estimate fallback
    let modelPricing: { promptPricePerMillion: number; completionPricePerMillion: number } | undefined
    try {
        const catalog = await loadModelsCatalog({ cacheFile: paths.modelsCacheFile })
        const found = catalog.models.find((m) => m.id === model)
        if (found) {
            modelPricing = {
                promptPricePerMillion: found.promptPricePerMillion,
                completionPricePerMillion: found.completionPricePerMillion,
            }
        }
    } catch {
        // optional
    }

    const systemPrompt = options.systemOverride || config.generation.systemPrompt
    const messages = [
        ...buildSystemMessages(systemPrompt),
        { role: "user" as const, content: finalUserPrompt },
    ]

    const controller = new AbortController()
    const onSigint = () => controller.abort()
    process.once("SIGINT", onSigint)

    const renderer = new StreamingMarkdownRenderer(
        (chunk) => process.stdout.write(chunk),
        !rawMode && config.ui.renderMarkdown,
    )

    try {
        const result = await runChatCompletion({
            apiKey,
            model,
            messages,
            temperature: config.generation.temperature,
            maxTokens: config.generation.maxTokens,
            topP: config.generation.topP,
            reasoningEffort: config.generation.reasoningEffort,
            stream: config.ui.stream && !options.noStream,
            siteUrl: config.openrouter.siteUrl,
            appName: config.openrouter.appName,
            signal: controller.signal,
            modelPricing,
            onToken: (tok) => renderer.push(tok),
        })

        renderer.finish()
        process.stdout.write("\n")

        if (!rawMode && config.ui.showUsage) {
            const parts: string[] = [result.model || model]
            if (result.usage.promptTokens > 0 || result.usage.completionTokens > 0) {
                parts.push(
                    `${result.usage.promptTokens.toLocaleString()} in / ${result.usage.completionTokens.toLocaleString()} out`,
                )
            }
            if (typeof result.usage.costUsd === "number") {
                parts.push(`${result.usage.costEstimated ? "~" : ""}${formatUsd(result.usage.costUsd)}`)
            }
            parts.push(formatDuration(result.elapsedMs))
            console.error(theme.muted(parts.join(" · ")))
        }

        return result.cancelled ? 130 : 0
    } catch (err) {
        renderer.finish()
        console.error(theme.error(`Error: ${err instanceof Error ? err.message : String(err)}`))
        return 1
    } finally {
        process.off("SIGINT", onSigint)
    }
}
