import type { PixConfig } from "../config/schema"
import {
    recordRecentModel,
    saveConfig,
    toggleFavoriteModel,
    type PixPaths,
} from "../config/store"
import {
    formatContextLength,
    formatModelPrice,
    loadModelsCatalog,
    searchModels,
    type ModelFilterTab,
} from "../openrouter/models"
import type { OpenRouterModel } from "../openrouter/types"
import { runPicker } from "./picker"
import { Spinner } from "./spinner"
import { promptText } from "./terminal"
import { padPlain, theme, truncatePlain } from "./theme"

export interface ModelPickerOptions {
    config: PixConfig
    paths: PixPaths
    initialQuery?: string
    forceRefresh?: boolean
    models?: OpenRouterModel[]
}

export interface ModelPickerResult {
    config: PixConfig
    selectedModel: OpenRouterModel | null
    selectedModelId: string | null
    models: OpenRouterModel[]
}

export async function runModelPicker(options: ModelPickerOptions): Promise<ModelPickerResult> {
    let currentConfig = options.config
    let models = options.models ?? []
    let initialStatus = ""

    if (models.length === 0 || options.forceRefresh) {
        const spinner = new Spinner(
            options.forceRefresh ? "Refreshing OpenRouter models..." : "Loading OpenRouter models...",
        )
        spinner.start()
        try {
            const loaded = await loadModelsCatalog({
                cacheFile: options.paths.modelsCacheFile,
                forceRefresh: options.forceRefresh,
            })
            spinner.stop()
            models = loaded.models
            if (loaded.warning) {
                initialStatus = loaded.warning
            }
        } catch (err) {
            spinner.stop()
            const manual = await promptText("Enter OpenRouter model ID manually", {
                defaultValue: currentConfig.openrouter.model,
                subtitle: `Catalog unavailable: ${err instanceof Error ? err.message : String(err)}`,
            })
            if (!manual || !manual.trim()) {
                return { config: currentConfig, selectedModel: null, selectedModelId: null, models }
            }
            const modelId = manual.trim()
            currentConfig = recordRecentModel(currentConfig, modelId)
            await saveConfig(currentConfig, options.paths)
            return { config: currentConfig, selectedModel: null, selectedModelId: modelId, models }
        }
    }

    // Exact match shortcut: e.g. `/model openai/gpt-4o-mini`
    if (options.initialQuery && !options.forceRefresh) {
        const exact = models.find(
            (m) => m.id.toLowerCase() === options.initialQuery!.trim().toLowerCase(),
        )
        if (exact) {
            currentConfig = recordRecentModel(currentConfig, exact.id)
            await saveConfig(currentConfig, options.paths)
            return { config: currentConfig, selectedModel: exact, selectedModelId: exact.id, models }
        }
    }

    const selected = await runPicker<OpenRouterModel, ModelFilterTab>({
        title: "OpenRouter Models",
        searchable: true,
        searchPlaceholder: "Search models (e.g. gemini, claude, gpt, deepseek, free)...",
        initialQuery: options.initialQuery ?? "",
        initialStatus,
        tabs: [
            { id: "all", label: "All" },
            { id: "favorites", label: "★ Favorites" },
            { id: "recent", label: "Recent" },
            { id: "free", label: "Free" },
        ],
        initialTab: "all",
        pageSize: 16,
        initialSelectedId: (m) => m.id === currentConfig.openrouter.model,
        getItems: (query, tab) =>
            searchModels(models, query, {
                tab,
                favorites: currentConfig.openrouter.favorites,
                recentModels: currentConfig.openrouter.recentModels,
            }),
        renderItem: (model, isSelected, width) => {
            const isFav = currentConfig.openrouter.favorites.includes(model.id)
            const isActive = model.id === currentConfig.openrouter.model
            const star = isFav ? "★" : " "
            const activeDot = isActive ? "●" : " "
            const ctx = padPlain(formatContextLength(model.contextLength), 5)
            const price = padPlain(formatModelPrice(model), 18)
            const rTag = model.supportsReasoning ? " [R]" : "    "
            const reserved = 2 + 2 + 2 + 5 + 2 + 18 + 4 + 2
            const idWidth = Math.max(18, width - reserved)
            const idText = padPlain(model.id, idWidth)

            if (isSelected) {
                return theme.highlightRow(`> ${star}${activeDot} ${idText}  ${ctx}  ${price}${rTag}`)
            }
            const starStyled = isFav ? theme.star("★") : " "
            const dotStyled = isActive ? theme.success("●") : " "
            const priceStyled = model.isFree ? theme.success(price) : theme.muted(price)
            const rStyled = model.supportsReasoning ? theme.badge(" [R]") : "    "
            return `  ${starStyled}${dotStyled} ${idText}  ${theme.muted(ctx)}  ${priceStyled}${rStyled}`
        },
        renderFooter: (model, width) => {
            if (!model) return theme.muted("No model selected.")
            const activeTag = model.id === currentConfig.openrouter.model ? " (active)" : ""
            const reasoningTag = model.supportsReasoning ? " · reasoning supported" : ""
            const line1 = `${theme.bold(truncatePlain(model.name, Math.max(20, width - 25)))}${theme.success(activeTag)}${theme.muted(reasoningTag)}`
            const desc = model.description
                ? theme.muted(truncatePlain(model.description.replace(/\s+/g, " "), width - 2))
                : theme.muted(`ID: ${model.id} · Context: ${formatContextLength(model.contextLength)}`)
            return [line1, desc]
        },
        helpLine: "↑↓/Wheel Navigate · Enter Select · Tab Filter · Ctrl+F Star · Ctrl+R Refresh · Esc Back",
        onAction: async (key, item, state) => {
            if (key.ctrl && key.name === "f" && item) {
                const toggled = toggleFavoriteModel(currentConfig, item.id)
                currentConfig = toggled.config
                await saveConfig(currentConfig, options.paths)
                return {
                    refreshItems: true,
                    statusMessage: toggled.isFavorite
                        ? `Starred ★ ${item.id}`
                        : `Unstarred ${item.id}`,
                }
            }
            if (key.ctrl && key.name === "r") {
                state.setStatus("Refreshing OpenRouter models...")
                try {
                    const loaded = await loadModelsCatalog({
                        cacheFile: options.paths.modelsCacheFile,
                        forceRefresh: true,
                    })
                    models = loaded.models
                    return {
                        refreshItems: true,
                        statusMessage: `Refreshed ${models.length} models from OpenRouter.`,
                    }
                } catch (err) {
                    return {
                        statusMessage: `Refresh failed: ${err instanceof Error ? err.message : String(err)}`,
                    }
                }
            }
        },
    })

    if (!selected) {
        return { config: currentConfig, selectedModel: null, selectedModelId: null, models }
    }

    currentConfig = recordRecentModel(currentConfig, selected.id)
    await saveConfig(currentConfig, options.paths)
    return {
        config: currentConfig,
        selectedModel: selected,
        selectedModelId: selected.id,
        models,
    }
}
