import {
    DEFAULT_SHORTCUTS,
    DEFAULT_SYSTEM_PROMPT,
    VALID_REASONING_EFFORTS,
    type PixConfig,
    type ReasoningEffort,
} from "../config/schema"
import {
    detectLegacyPikaConfig,
    maskApiKey,
    recordRecentModel,
    resolveEffectiveApiKey,
    saveConfig,
    type PixPaths,
} from "../config/store"
import { fetchKeyInfo } from "../openrouter/client"
import type { OpenRouterModel } from "../openrouter/types"
import { buildFirstRunWelcomeBody } from "./mascot"
import { runModelPicker } from "./model-picker"
import { promptMultilineText } from "./multiline-editor"
import { runPicker } from "./picker"
import { fullScreen } from "./screen"
import { Spinner } from "./spinner"
import { promptConfirm, promptText, showFullScreenMessage } from "./terminal"
import {
    DATE_FORMAT_PRESETS,
    formatDateWithPattern,
    formatUsd,
    padPlain,
    setDateFormat,
    setMonochrome,
    theme,
    truncatePlain,
    wrapAnsiText,
} from "./theme"

interface MenuItem {
    id: string
    label: string
    value: string
    description: string
}

export interface SettingsContext {
    config: PixConfig
    paths: PixPaths
    models?: OpenRouterModel[]
}

export interface SettingsResult {
    config: PixConfig
    models: OpenRouterModel[]
}

async function verifyKeyStatus(apiKey: string): Promise<{ ok: boolean; summary: string }> {
    const spinner = new Spinner("Verifying OpenRouter API key...")
    spinner.start()
    try {
        const info = await fetchKeyInfo(apiKey)
        spinner.stop()
        const parts: string[] = ["API key verified"]
        if (info.label) parts.push(`label: ${info.label}`)
        if (typeof info.limitRemaining === "number") {
            parts.push(`remaining: ${formatUsd(info.limitRemaining)}`)
        } else if (typeof info.usage === "number") {
            parts.push(`total spent: ${formatUsd(info.usage)}`)
        }
        if (info.isFreeTier) parts.push("free tier")
        return { ok: true, summary: parts.join(" · ") }
    } catch (err) {
        spinner.stop()
        return {
            ok: false,
            summary: `Could not verify key: ${err instanceof Error ? err.message : String(err)}`,
        }
    }
}

export async function runFirstRunSetup(ctx: SettingsContext): Promise<SettingsResult> {
    let config = ctx.config
    let models = ctx.models ?? []

    const { columns, rows } = fullScreen.getSize()
    const dialogMaxWidth = 104
    const innerWidth = Math.min(Math.max(44, columns - 6), dialogMaxWidth) - 4
    await showFullScreenMessage(
        "Welcome to Pixie",
        buildFirstRunWelcomeBody(innerWidth, rows),
        "Press any key to begin setup",
        dialogMaxWidth,
    )

    const envKey = process.env.OPENROUTER_API_KEY?.trim()
    if (envKey) {
        const saveEnvKey = await promptConfirm(
            `Detected OPENROUTER_API_KEY (${maskApiKey(envKey)}). Save to config.toml too?`,
            false,
        )
        if (saveEnvKey) {
            config = { ...config, openrouter: { ...config.openrouter, apiKey: envKey } }
        }
    } else {
        const legacy = await detectLegacyPikaConfig()
        let imported = false
        if (legacy) {
            const useLegacy = await promptConfirm(
                `Found OpenRouter API key in legacy PikaAI (${maskApiKey(legacy.apiKey)}). Import it?`,
                true,
            )
            if (useLegacy) {
                config = {
                    ...config,
                    openrouter: {
                        ...config.openrouter,
                        apiKey: legacy.apiKey,
                        model: legacy.model || config.openrouter.model,
                    },
                }
                imported = true
                const status = await verifyKeyStatus(legacy.apiKey)
                await showFullScreenMessage(
                    "Legacy Key Imported",
                    [status.ok ? theme.success(status.summary) : theme.warn(status.summary)],
                    "Press any key to choose your model",
                )
            }
        }

        if (!imported) {
            while (true) {
                const key = await promptText("OpenRouter API Key", {
                    mask: true,
                    hint: "input hidden, Esc to skip",
                    subtitle: "Create a key at https://openrouter.ai/keys",
                    allowEmpty: false,
                })
                if (key === null) break
                const trimmed = key.trim()
                if (!trimmed) continue
                const status = await verifyKeyStatus(trimmed)
                if (!status.ok) {
                    const keepAnyway = await promptConfirm(
                        `${status.summary}. Save this key anyway?`,
                        true,
                    )
                    if (!keepAnyway) continue
                }
                config = { ...config, openrouter: { ...config.openrouter, apiKey: trimmed } }
                break
            }
        }
    }

    const picked = await runModelPicker({
        config,
        paths: ctx.paths,
        models,
    })
    config = picked.config
    models = picked.models
    if (picked.selectedModelId) {
        config = recordRecentModel(config, picked.selectedModelId)
    }

    await saveConfig(config, ctx.paths)
    return { config, models }
}

const REASONING_EFFORT_DESCRIPTIONS: Record<ReasoningEffort, string> = {
    off: "Disable explicit reasoning effort (fastest, lowest token usage)",
    low: "Light reasoning for straightforward tasks",
    medium: "Balanced reasoning depth and speed",
    high: "Deep reasoning for complex coding, math, or architecture problems",
}

async function runReasoningEffortPicker(
    currentEffort: ReasoningEffort,
): Promise<ReasoningEffort | null> {
    const items: MenuItem[] = VALID_REASONING_EFFORTS.map((effort) => ({
        id: effort,
        label: effort,
        value: effort === currentEffort ? "● active" : "",
        description: REASONING_EFFORT_DESCRIPTIONS[effort],
    }))

    const chosen = await runPicker<MenuItem>({
        title: "Settings › Generation › Reasoning Effort",
        searchable: false,
        initialSelectedId: (it) => it.id === currentEffort,
        getItems: () => items,
        renderItem: (item, sel, width) => {
            const left = padPlain(item.label, 14)
            const right = truncatePlain(item.value, Math.max(10, width - 20))
            if (sel) return theme.highlightRow(`> ${left}  ${right}`)
            return `  ${left}  ${theme.success(right)}`
        },
        renderFooter: (item) => theme.muted(item?.description ?? ""),
        helpLine: "↑↓ Select Reasoning Effort · Enter Confirm · Esc Back",
    })

    return chosen ? (chosen.id as ReasoningEffort) : null
}

async function runGenerationSubmenu(config: PixConfig, paths: PixPaths): Promise<PixConfig> {
    let current = config
    let status = ""
    let lastSelectedId = "temperature"

    const buildItems = (): MenuItem[] => [
        {
            id: "temperature",
            label: "Temperature",
            value: String(current.generation.temperature),
            description: "Creativity / randomness (0.0 = deterministic, 2.0 = very creative)",
        },
        {
            id: "maxTokens",
            label: "Max Tokens",
            value: String(current.generation.maxTokens),
            description: "Maximum completion tokens per response (64 - 131072)",
        },
        {
            id: "topP",
            label: "Top P",
            value: String(current.generation.topP),
            description: "Nucleus sampling threshold (0.01 - 1.0)",
        },
        {
            id: "reasoningEffort",
            label: "Reasoning Effort",
            value: `◀ ${current.generation.reasoningEffort} ▶`,
            description:
                "Use ←/→ to switch (off, low, medium, high) or press Enter to pick with ↑/↓",
        },
        {
            id: "showReasoning",
            label: "Show Reasoning Output",
            value: `◀ ${current.generation.showReasoning ? "on" : "off"} ▶`,
            description:
                "Display model thinking/reasoning tokens before the answer (←/→ or Enter to toggle)",
        },
        {
            id: "back",
            label: "← Back",
            value: "",
            description: "Return to main settings menu",
        },
    ]

    while (true) {
        const initialStatus = status
        status = ""

        const choice = await runPicker<MenuItem>({
            title: "Settings › Generation",
            searchable: false,
            initialStatus,
            initialSelectedId: (it) => it.id === lastSelectedId,
            getItems: () => buildItems(),
            renderItem: (item, sel, width) => {
                const left = padPlain(item.label, 24)
                const right = truncatePlain(item.value, Math.max(10, width - 30))
                if (sel) return theme.highlightRow(`> ${left}  ${right}`)
                return `  ${left}  ${theme.accent(right)}`
            },
            renderFooter: (item) => theme.muted(item?.description ?? ""),
            helpLine: "↑↓ Navigate · ←→ Change Effort/Toggle · Enter Open/Edit · Esc Back",
            onAction: async (key, item) => {
                if (!item) return
                if (item.id === "reasoningEffort" && (key.name === "left" || key.name === "right")) {
                    const idx = VALID_REASONING_EFFORTS.indexOf(current.generation.reasoningEffort)
                    const delta = key.name === "right" ? 1 : -1
                    const nextIdx =
                        (idx + delta + VALID_REASONING_EFFORTS.length) %
                        VALID_REASONING_EFFORTS.length
                    const next = VALID_REASONING_EFFORTS[nextIdx]
                    current = {
                        ...current,
                        generation: { ...current.generation, reasoningEffort: next },
                    }
                    await saveConfig(current, paths)
                    return {
                        refreshItems: true,
                        statusMessage: `Reasoning effort: ${next}`,
                    }
                }
                if (item.id === "showReasoning" && (key.name === "left" || key.name === "right")) {
                    const next = !current.generation.showReasoning
                    current = {
                        ...current,
                        generation: { ...current.generation, showReasoning: next },
                    }
                    await saveConfig(current, paths)
                    return {
                        refreshItems: true,
                        statusMessage: `Show reasoning: ${next ? "on" : "off"}`,
                    }
                }
            },
        })

        if (!choice || choice.id === "back") return current
        lastSelectedId = choice.id

        if (choice.id === "temperature") {
            const ans = await promptText("Temperature (0.0 - 2.0)", {
                defaultValue: String(current.generation.temperature),
            })
            if (ans !== null) {
                const n = Number(ans.trim())
                if (Number.isFinite(n) && n >= 0 && n <= 2) {
                    current = { ...current, generation: { ...current.generation, temperature: n } }
                    await saveConfig(current, paths)
                    status = `Temperature set to ${n}`
                } else {
                    status = "Invalid temperature. Must be between 0 and 2."
                }
            }
        } else if (choice.id === "maxTokens") {
            const ans = await promptText("Max Tokens (64 - 131072)", {
                defaultValue: String(current.generation.maxTokens),
            })
            if (ans !== null) {
                const n = Math.round(Number(ans.trim()))
                if (Number.isFinite(n) && n >= 64 && n <= 131072) {
                    current = { ...current, generation: { ...current.generation, maxTokens: n } }
                    await saveConfig(current, paths)
                    status = `Max tokens set to ${n}`
                } else {
                    status = "Invalid maxTokens. Must be between 64 and 131072."
                }
            }
        } else if (choice.id === "topP") {
            const ans = await promptText("Top P (0.01 - 1.0)", {
                defaultValue: String(current.generation.topP),
            })
            if (ans !== null) {
                const n = Number(ans.trim())
                if (Number.isFinite(n) && n >= 0.01 && n <= 1) {
                    current = { ...current, generation: { ...current.generation, topP: n } }
                    await saveConfig(current, paths)
                    status = `Top P set to ${n}`
                } else {
                    status = "Invalid topP. Must be between 0.01 and 1.0."
                }
            }
        } else if (choice.id === "reasoningEffort") {
            const next = await runReasoningEffortPicker(current.generation.reasoningEffort)
            if (next) {
                current = { ...current, generation: { ...current.generation, reasoningEffort: next } }
                await saveConfig(current, paths)
                status = `Reasoning effort set to ${next}`
            }
        } else if (choice.id === "showReasoning") {
            const next = !current.generation.showReasoning
            current = { ...current, generation: { ...current.generation, showReasoning: next } }
            await saveConfig(current, paths)
            status = `Show reasoning: ${next ? "on" : "off"}`
        }
    }
}

async function runDateFormatPicker(currentFormat: string): Promise<string | null> {
    const now = Date.now()
    const items: MenuItem[] = [
        ...DATE_FORMAT_PRESETS.map((pattern) => ({
            id: `preset:${pattern}`,
            label: pattern,
            value: formatDateWithPattern(now, pattern),
            description:
                pattern === currentFormat
                    ? "Active format"
                    : "Select this preset date format",
        })),
        {
            id: "custom",
            label: "Custom Format...",
            value: currentFormat,
            description: "Tokens: YYYY YY MMMM MMM MM M DD D dddd ddd HH H hh h mm ss A a",
        },
        {
            id: "back",
            label: "← Back",
            value: "",
            description: "Keep current date format",
        },
    ]

    const chosen = await runPicker<MenuItem>({
        title: "Settings › UI Preferences › Date Format",
        searchable: false,
        initialSelectedId: (it) => it.id === `preset:${currentFormat}`,
        getItems: () => items,
        renderItem: (item, sel, width) => {
            const left = padPlain(item.label, 24)
            const right = truncatePlain(item.value, Math.max(12, width - 30))
            if (sel) return theme.highlightRow(`> ${left}  ${right}`)
            return `  ${left}  ${theme.accent(right)}`
        },
        renderFooter: (item) => theme.muted(item?.description ?? ""),
        helpLine: "↑↓ Navigate · Enter Select · Esc Back",
    })

    if (!chosen || chosen.id === "back") return null
    if (chosen.id.startsWith("preset:")) {
        return chosen.id.slice("preset:".length)
    }

    const custom = await promptText("Custom Date Format", {
        defaultValue: currentFormat,
        subtitle: "Tokens: YYYY YY MMMM MMM MM M DD D dddd ddd (optional time: HH h mm A)",
    })
    return custom && custom.trim() ? custom.trim() : null
}

async function runUiSubmenu(config: PixConfig, paths: PixPaths): Promise<PixConfig> {
    let current = config

    while (true) {
        const datePreview = formatDateWithPattern(Date.now(), current.ui.dateFormat)
        const items: MenuItem[] = [
            {
                id: "showMascot",
                label: "Show Pixie Mascot",
                value: current.ui.showMascot ? "on" : "off",
                description: "Display Pixie pixel art welcome screen on empty chats",
            },
            {
                id: "monochrome",
                label: "Black & White Mode",
                value: current.ui.monochrome ? "on" : "off",
                description: "Render the entire UI and Markdown in monochrome black & white (no colors)",
            },
            {
                id: "mouseScroll",
                label: "Mouse Scrollbar & Wheel",
                value: current.ui.mouseScroll ? "on" : "off",
                description:
                    "Enable mouse wheel & draggable scrollbar (Shift+Drag to select, or press F2 in chat)",
            },
            {
                id: "renderMarkdown",
                label: "Render Markdown",
                value: current.ui.renderMarkdown ? "on" : "off",
                description: "Format headings, lists, bold/inline code, and syntax-highlighted code blocks",
            },
            {
                id: "showUsage",
                label: "Show Usage & Cost",
                value: current.ui.showUsage ? "on" : "off",
                description: "Show model, token counts, OpenRouter USD cost, and latency after each reply",
            },
            {
                id: "showDateTime",
                label: "Show Date & Time",
                value: current.ui.showDateTime ? "on" : "off",
                description: "Show date/time in the chat header bar and timestamps on each message",
            },
            {
                id: "dateFormat",
                label: "Date Format",
                value: `${current.ui.dateFormat} (${datePreview})`,
                description: "Choose a preset or enter a custom date format (e.g. D MMM YYYY/ddd)",
            },
            {
                id: "stream",
                label: "Stream Responses",
                value: current.ui.stream ? "on" : "off",
                description: "Stream tokens live as OpenRouter generates them",
            },
            {
                id: "autoTitle",
                label: "Auto-title New Chats",
                value: current.ui.autoTitle ? "on" : "off",
                description: "Automatically title each new chat from your first message",
            },
            {
                id: "confirmExit",
                label: "Confirm on Ctrl+C Exit",
                value: current.ui.confirmExit ? "on" : "off",
                description: "Ask before exiting when pressing Ctrl+C at the prompt",
            },
            {
                id: "back",
                label: "← Back",
                value: "",
                description: "Return to main settings menu",
            },
        ]

        const choice = await runPicker<MenuItem>({
            title: "Settings › UI Preferences",
            searchable: false,
            getItems: () => items,
            renderItem: (item, sel, width) => {
                const left = padPlain(item.label, 26)
                const right = truncatePlain(item.value, Math.max(8, width - 32))
                if (sel) return theme.highlightRow(`> ${left}  ${right}`)
                const rightStyled =
                    item.value === "on"
                        ? theme.success(right)
                        : item.value === "off"
                          ? theme.muted(right)
                          : theme.accent(right)
                return `  ${left}  ${rightStyled}`
            },
            renderFooter: (item) => theme.muted(item?.description ?? ""),
            helpLine: "↑↓ Navigate · Enter Toggle/Edit · Esc Back",
        })

        if (!choice || choice.id === "back") return current

        if (choice.id === "dateFormat") {
            const nextFmt = await runDateFormatPicker(current.ui.dateFormat)
            if (nextFmt) {
                current = {
                    ...current,
                    ui: {
                        ...current.ui,
                        dateFormat: nextFmt,
                    },
                }
                setDateFormat(nextFmt)
                await saveConfig(current, paths)
            }
            continue
        }

        const key = choice.id as Exclude<keyof PixConfig["ui"], "dateFormat">
        const nextVal = !current.ui[key]
        current = {
            ...current,
            ui: {
                ...current.ui,
                [key]: nextVal,
            },
        }
        if (key === "monochrome") {
            setMonochrome(nextVal)
        } else if (key === "mouseScroll") {
            fullScreen.setMouseEnabled(nextVal)
        }
        await saveConfig(current, paths)
    }
}

async function runShortcutsSubmenu(config: PixConfig, paths: PixPaths): Promise<PixConfig> {
    let current = config
    let status = ""

    while (true) {
        interface ShortcutRow {
            key: string
            template: string
            special?: "add" | "reset" | "back"
        }

        const buildRows = (q: string): ShortcutRow[] => {
            const lower = q.trim().toLowerCase()
            const entries = Object.entries(current.shortcuts)
                .sort(([a], [b]) => a.localeCompare(b))
                .filter(
                    ([k, v]) => !lower || k.toLowerCase().includes(lower) || v.toLowerCase().includes(lower),
                )
                .map(([key, template]) => ({ key, template }))

            return [
                { key: "+ Add Shortcut", template: "Create a new /shortcut prompt template", special: "add" },
                ...entries,
                { key: "Reset Defaults", template: "Restore built-in PikaAI/Pixie shortcuts", special: "reset" },
                { key: "← Back", template: "Return to main settings menu", special: "back" },
            ]
        }

        const pendingDelete: { target: ShortcutRow | null } = { target: null }
        const initialStatus = status
        status = ""

        const selected = await runPicker<ShortcutRow>({
            title: "Settings › Prompt Shortcuts",
            searchable: true,
            searchPlaceholder: "Filter shortcuts...",
            initialStatus,
            getItems: (q) => buildRows(q),
            renderItem: (row, sel, width) => {
                const label = row.special ? row.key : `/${row.key}`
                const left = padPlain(label, 16)
                const right = truncatePlain(row.template, Math.max(12, width - 22))
                if (sel) return theme.highlightRow(`> ${left}  ${right}`)
                if (row.special) return `  ${theme.accentBold(left)}  ${theme.muted(right)}`
                return `  ${theme.accent(left)}  ${right}`
            },
            renderFooter: (row, width) =>
                row
                    ? theme.muted(truncatePlain(row.template, width - 2))
                    : theme.muted("Use /<key> <prompt> in chat to expand a shortcut."),
            helpLine: "Enter Edit/Run · Ctrl+D Delete · Esc Back",
            onAction: (key, item) => {
                if ((key.ctrl && key.name === "d") || key.name === "delete") {
                    if (item && !item.special) {
                        pendingDelete.target = item
                        return { done: true, returnValue: item }
                    }
                }
            },
        })

        if (pendingDelete.target) {
            const target = pendingDelete.target
            const ok = await promptConfirm(`Delete shortcut /${target.key}?`, false)
            if (ok) {
                const nextShortcuts = { ...current.shortcuts }
                delete nextShortcuts[target.key]
                current = { ...current, shortcuts: nextShortcuts }
                await saveConfig(current, paths)
                status = `Deleted /${target.key}`
            }
            continue
        }

        if (!selected || selected.special === "back") return current

        if (selected.special === "add") {
            const keyRaw = await promptText("Shortcut name (without /)", { hint: "e.g. sum, fix, tr" })
            if (!keyRaw || !keyRaw.trim()) continue
            const cleanKey = keyRaw.trim().replace(/^\/+/, "").toLowerCase()
            const template = await promptText(`Prompt template for /${cleanKey}`, {
                hint: "optional {{input}} placeholder",
            })
            if (!template || !template.trim()) continue
            current = {
                ...current,
                shortcuts: { ...current.shortcuts, [cleanKey]: template.trim() },
            }
            await saveConfig(current, paths)
            status = `Saved shortcut /${cleanKey}`
            continue
        }

        if (selected.special === "reset") {
            const ok = await promptConfirm("Restore default shortcuts (keeps custom ones)?", true)
            if (ok) {
                current = {
                    ...current,
                    shortcuts: { ...DEFAULT_SHORTCUTS, ...current.shortcuts },
                }
                await saveConfig(current, paths)
                status = "Restored default shortcuts."
            }
            continue
        }

        const updated = await promptText(`Template for /${selected.key}`, {
            defaultValue: selected.template,
        })
        if (updated !== null && updated.trim()) {
            current = {
                ...current,
                shortcuts: { ...current.shortcuts, [selected.key]: updated.trim() },
            }
            await saveConfig(current, paths)
            status = `Updated /${selected.key}`
        }
    }
}

export async function runSettingsMenu(ctx: SettingsContext): Promise<SettingsResult> {
    let config = ctx.config
    let models = ctx.models ?? []
    let status = ""

    while (true) {
        const effectiveKey = resolveEffectiveApiKey(config)
        const keySource = process.env.OPENROUTER_API_KEY?.trim() ? " (env)" : ""
        const genSummary = `temp=${config.generation.temperature} · max=${config.generation.maxTokens} · reasoning=${config.generation.reasoningEffort}`
        const uiSummary = `bw=${config.ui.monochrome ? "on" : "off"} · time=${config.ui.showDateTime ? "on" : "off"} · md=${config.ui.renderMarkdown ? "on" : "off"} · usage=${config.ui.showUsage ? "on" : "off"}`

        const items: MenuItem[] = [
            {
                id: "model",
                label: "Model",
                value: config.openrouter.model,
                description: "Browse live OpenRouter models with search, pricing, and favorites",
            },
            {
                id: "apiKey",
                label: "OpenRouter API Key",
                value: `${maskApiKey(effectiveKey)}${keySource}`,
                description: "Set or update your OpenRouter API key and verify account balance",
            },
            {
                id: "generation",
                label: "Generation Settings",
                value: genSummary,
                description: "Configure temperature, max tokens, top-p, and reasoning effort",
            },
            {
                id: "systemPrompt",
                label: "System Prompt",
                value: config.generation.systemPrompt.split(/\r?\n/)[0] ?? "",
                description: "View, edit, or reset the assistant's default system instructions",
            },
            {
                id: "shortcuts",
                label: "Prompt Shortcuts",
                value: `${Object.keys(config.shortcuts).length} shortcuts`,
                description: "Manage customizable /t, /w, /ts, /lin, and custom prompt shortcuts",
            },
            {
                id: "ui",
                label: "UI Preferences",
                value: uiSummary,
                description: "Toggle Markdown rendering, cost/usage footer, streaming, and auto-title",
            },
            {
                id: "account",
                label: "Verify Key & Paths",
                value: ctx.paths.configFile,
                description: "Check live OpenRouter credits and show config/database locations",
            },
            {
                id: "done",
                label: "✓ Done",
                value: "",
                description: "Return to chat",
            },
        ]

        const initialStatus = status
        status = ""

        const choice = await runPicker<MenuItem>({
            title: "Pixie Settings",
            searchable: false,
            initialStatus,
            getItems: () => items,
            renderItem: (item, sel, width) => {
                const left = padPlain(item.label, 22)
                const right = truncatePlain(item.value, Math.max(12, width - 28))
                if (sel) return theme.highlightRow(`> ${left}  ${right}`)
                return `  ${left}  ${theme.accent(right)}`
            },
            renderFooter: (item) => theme.muted(item?.description ?? ""),
            helpLine: "↑↓ Navigate · Enter Open · Esc Close",
        })

        if (!choice || choice.id === "done") {
            return { config, models }
        }

        if (choice.id === "model") {
            const picked = await runModelPicker({ config, paths: ctx.paths, models })
            config = picked.config
            models = picked.models
            if (picked.selectedModelId) {
                status = `Active model: ${picked.selectedModelId}`
            }
        } else if (choice.id === "apiKey") {
            const key = await promptText("New OpenRouter API Key", {
                mask: true,
                hint: "input hidden, Esc to cancel",
                subtitle: "Get a key at https://openrouter.ai/keys",
                allowEmpty: false,
            })
            if (key && key.trim()) {
                const trimmed = key.trim()
                const verified = await verifyKeyStatus(trimmed)
                config = { ...config, openrouter: { ...config.openrouter, apiKey: trimmed } }
                await saveConfig(config, ctx.paths)
                status = verified.summary
            }
        } else if (choice.id === "generation") {
            config = await runGenerationSubmenu(config, ctx.paths)
        } else if (choice.id === "systemPrompt") {
            const action = await runPicker<MenuItem>({
                title: "Settings › System Prompt",
                searchable: false,
                getItems: () => [
                    { id: "edit", label: "Edit System Prompt", value: "", description: "Open full-screen multi-line editor (Enter = newline, Ctrl+S = save)" },
                    { id: "view", label: "View Full Prompt", value: "", description: "Read the current system prompt" },
                    { id: "reset", label: "Reset to Default", value: "", description: "Restore Pixie default system prompt" },
                    { id: "back", label: "← Back", value: "", description: "" },
                ],
                renderItem: (it, sel) => (sel ? theme.highlightRow(`> ${it.label}`) : `  ${it.label}`),
                renderFooter: () =>
                    theme.muted(truncatePlain(config.generation.systemPrompt.replace(/\s+/g, " "), 80)),
                helpLine: "Enter Select · Esc Back",
            })
            if (action?.id === "view") {
                await showFullScreenMessage(
                    "Current System Prompt",
                    wrapAnsiText(config.generation.systemPrompt, 76),
                )
            } else if (action?.id === "edit") {
                const next = await promptMultilineText("Edit System Prompt", {
                    defaultValue: config.generation.systemPrompt,
                    subtitle: "Press Enter for new lines · Press Ctrl+S (or Ctrl+D) to save · Esc to cancel",
                })
                if (next !== null && next.trim()) {
                    config = {
                        ...config,
                        generation: { ...config.generation, systemPrompt: next.trim() },
                    }
                    await saveConfig(config, ctx.paths)
                    status = "System prompt updated."
                }
            } else if (action?.id === "reset") {
                config = {
                    ...config,
                    generation: { ...config.generation, systemPrompt: DEFAULT_SYSTEM_PROMPT },
                }
                await saveConfig(config, ctx.paths)
                status = "System prompt reset to default."
            }
        } else if (choice.id === "shortcuts") {
            config = await runShortcutsSubmenu(config, ctx.paths)
        } else if (choice.id === "ui") {
            config = await runUiSubmenu(config, ctx.paths)
        } else if (choice.id === "account") {
            const infoLines = [
                `${theme.muted("Config:")}   ${ctx.paths.configFile}`,
                `${theme.muted("Database:")} ${ctx.paths.dbFile}`,
                `${theme.muted("Models:")}   ${ctx.paths.modelsCacheFile}`,
                "",
            ]
            if (effectiveKey) {
                const verified = await verifyKeyStatus(effectiveKey)
                infoLines.push(
                    verified.ok ? theme.success(verified.summary) : theme.warn(verified.summary),
                )
            } else {
                infoLines.push(theme.warn("No OpenRouter API key configured."))
            }
            await showFullScreenMessage("Account & Paths", infoLines)
        }
    }
}
