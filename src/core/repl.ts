import * as fs from "fs/promises"
import * as path from "path"
import pkg from "../../package.json"
import { DEFAULT_SYSTEM_PROMPT, type PixConfig } from "../config/schema"
import {
    configExists,
    getPixPaths,
    loadConfig,
    recordRecentModel,
    resolveEffectiveApiKey,
    resolveEffectiveModel,
    saveConfig,
    type PixPaths,
} from "../config/store"
import {
    buildSystemMessages,
    fetchKeyInfo,
    runChatCompletion,
} from "../openrouter/client"
import { loadModelsCatalog, shortModelName } from "../openrouter/models"
import type { ChatMessage, OpenRouterModel } from "../openrouter/types"
import {
    SessionStore,
    type ChatSession,
    type StoredMessage,
} from "../storage/sessions"
import { runChatPicker } from "../ui/chat-picker"
import { ChatTui } from "../ui/chat-tui"
import { writeClipboard } from "../ui/clipboard"
import { runModelPicker } from "../ui/model-picker"
import { fullScreen } from "../ui/screen"
import { runFirstRunSetup, runSettingsMenu } from "../ui/settings-menu"
import { Spinner } from "../ui/spinner"
import { promptConfirm } from "../ui/terminal"
import {
    formatDateTime,
    formatDuration,
    formatRelativeTime,
    formatUsd,
    padPlain,
    setDateFormat,
    setMonochrome,
    truncatePlain,
} from "../ui/theme"
import { resolveAttachments } from "./attachments"
import {
    expandShortcut,
    extractLastCodeBlock,
    parseBuiltinCommand,
} from "./commands"

export interface ReplLaunchOptions {
    paths?: PixPaths
    modelOverride?: string
    systemOverride?: string
    noStream?: boolean
    startNew?: boolean
    openSettings?: boolean
    openModels?: boolean
    openChats?: boolean
}

const BUILTIN_COMPLETIONS = [
    "/help",
    "/settings",
    "/model",
    "/new",
    "/chats",
    "/rename",
    "/export",
    "/clear",
    "/undo",
    "/retry",
    "/copy",
    "/copy code",
    "/usage",
    "/shortcuts",
    "/system",
    "/version",
    "/exit",
]

export class PixRepl {
    private readonly paths: PixPaths
    private readonly store: SessionStore
    private config!: PixConfig
    private session!: ChatSession
    private tui!: ChatTui
    private modelsCache: OpenRouterModel[] = []
    private inputHistory: string[] = []
    private modelOverride?: string
    private systemOverride?: string
    private noStream: boolean

    constructor(private readonly options: ReplLaunchOptions = {}) {
        this.paths = options.paths ?? getPixPaths()
        this.store = new SessionStore(this.paths.dbFile)
        this.modelOverride = options.modelOverride
        this.systemOverride = options.systemOverride
        this.noStream = Boolean(options.noStream)
    }

    private get activeModel(): string {
        return resolveEffectiveModel(this.config, this.modelOverride)
    }

    private get activeSystemPrompt(): string {
        return this.systemOverride || this.session.systemPrompt || this.config.generation.systemPrompt
    }

    private get allCompletions(): string[] {
        return [
            ...BUILTIN_COMPLETIONS,
            ...Object.keys(this.config.shortcuts)
                .sort()
                .map((k) => `/${k}`),
        ]
    }

    private syncTuiState(): void {
        if (!this.tui) return
        this.tui.updateState({
            model: this.activeModel,
            session: this.session,
            renderMarkdown: this.config.ui.renderMarkdown,
            showReasoning: this.config.generation.showReasoning,
            showDateTime: this.config.ui.showDateTime,
            showUsage: this.config.ui.showUsage,
            showMascot: this.config.ui.showMascot,
            apiKeyMissing: !resolveEffectiveApiKey(this.config),
            completions: this.allCompletions,
            inputHistory: this.inputHistory,
        })
    }

    private async loadInputHistory(): Promise<void> {
        try {
            const raw = await fs.readFile(this.paths.historyFile, "utf8")
            const parsed = JSON.parse(raw)
            if (Array.isArray(parsed)) {
                this.inputHistory = parsed.filter((x): x is string => typeof x === "string").slice(-200)
            }
        } catch {
            this.inputHistory = []
        }
    }

    private async saveInputHistory(entry: string): Promise<void> {
        const trimmed = entry.trim()
        if (!trimmed) return
        if (this.inputHistory[this.inputHistory.length - 1] === trimmed) return
        this.inputHistory.push(trimmed)
        if (this.inputHistory.length > 200) {
            this.inputHistory = this.inputHistory.slice(-200)
        }
        try {
            await fs.mkdir(this.paths.dir, { recursive: true })
            await fs.writeFile(this.paths.historyFile, JSON.stringify(this.inputHistory), "utf8")
        } catch {
            // non-fatal
        }
    }

    private preloadModelsFromDisk(): void {
        void loadModelsCatalog({
            cacheFile: this.paths.modelsCacheFile,
            forceRefresh: false,
        })
            .then((res) => {
                this.modelsCache = res.models
            })
            .catch(() => {
                // Silent background cache warmup
            })
    }

    private findCachedModel(modelId: string): OpenRouterModel | undefined {
        return this.modelsCache.find((m) => m.id === modelId)
    }

    async start(): Promise<void> {
        fullScreen.enter()
        try {
            await this.initialize()
            await this.loop()
        } finally {
            this.tui?.leave()
            fullScreen.leave()
            this.store.close()
        }
    }

    private async initialize(): Promise<void> {
        await this.loadInputHistory()
        const hasConfig = await configExists(this.paths)
        this.config = await loadConfig(this.paths)
        setMonochrome(this.config.ui.monochrome)
        setDateFormat(this.config.ui.dateFormat)
        fullScreen.setMouseEnabled(this.config.ui.mouseScroll)

        if (!hasConfig && !process.env.OPENROUTER_API_KEY?.trim()) {
            const setup = await runFirstRunSetup({
                config: this.config,
                paths: this.paths,
                models: this.modelsCache,
            })
            this.config = setup.config
            this.modelsCache = setup.models
        } else {
            this.preloadModelsFromDisk()
        }

        if (this.options.openSettings) {
            const res = await runSettingsMenu({
                config: this.config,
                paths: this.paths,
                models: this.modelsCache,
            })
            this.config = res.config
            this.modelsCache = res.models
        }

        if (this.options.openModels) {
            const picked = await runModelPicker({
                config: this.config,
                paths: this.paths,
                models: this.modelsCache,
            })
            this.config = picked.config
            this.modelsCache = picked.models
        }

        if (this.options.startNew) {
            this.session = this.store.createSession({ model: this.activeModel })
        } else {
            const latest = this.store.getLatestSession()
            this.session = latest ?? this.store.createSession({ model: this.activeModel })
        }

        if (this.options.openChats) {
            const outcome = await runChatPicker({
                store: this.store,
                activeSessionId: this.session.id,
            })
            if (outcome.action === "new") {
                this.session = this.store.createSession({ model: this.activeModel })
            } else if (outcome.action === "resume") {
                this.session = this.store.getSession(outcome.session.id) ?? this.session
            }
        }

        this.tui = new ChatTui({
            model: this.activeModel,
            session: this.session,
            renderMarkdown: this.config.ui.renderMarkdown,
            showReasoning: this.config.generation.showReasoning,
            showDateTime: this.config.ui.showDateTime,
            showUsage: this.config.ui.showUsage,
            showMascot: this.config.ui.showMascot,
            apiKeyMissing: !resolveEffectiveApiKey(this.config),
            completions: this.allCompletions,
            inputHistory: this.inputHistory,
        })
        this.tui.enter()
        this.tui.loadMessages(this.store.getMessages(this.session.id))
    }

    private async loop(): Promise<void> {
        while (true) {
            this.syncTuiState()
            const evt = await this.tui.waitForInput()

            if (evt.type === "hotkey") {
                if (evt.action === "exit") {
                    if (this.config.ui.confirmExit) {
                        const shouldExit = await promptConfirm("Exit Pixie?", true)
                        this.tui.render()
                        if (!shouldExit) continue
                    }
                    return
                }
                if (evt.action === "model") {
                    await this.handleCommand({ type: "model" })
                    continue
                }
                if (evt.action === "settings") {
                    await this.handleCommand({ type: "settings" })
                    continue
                }
                if (evt.action === "chats") {
                    await this.handleCommand({ type: "chats" })
                    continue
                }
                if (evt.action === "new") {
                    await this.handleCommand({ type: "new" })
                    continue
                }
                if (evt.action === "toggle_mouse") {
                    const next = !fullScreen.isMouseEnabled()
                    fullScreen.setMouseEnabled(next)
                    this.config = {
                        ...this.config,
                        ui: { ...this.config.ui, mouseScroll: next },
                    }
                    await saveConfig(this.config, this.paths)
                    this.tui.setStatus(
                        next
                            ? "Mouse: Scrollbar & Wheel ON (hold Shift+Drag to select, F2 to switch)"
                            : "Mouse: Native Text Select ON (use PgUp/PgDn to scroll, F2 to switch)",
                        "info",
                    )
                    continue
                }
                continue
            }

            const input = evt.text.trim()
            if (!input) continue

            await this.saveInputHistory(input)
            this.syncTuiState()

            const builtin = parseBuiltinCommand(input)
            if (builtin) {
                const shouldContinue = await this.handleCommand(builtin)
                if (!shouldContinue) return
                continue
            }

            await this.sendUserTurn(input)
        }
    }

    private async handleCommand(
        cmd: NonNullable<ReturnType<typeof parseBuiltinCommand>>,
    ): Promise<boolean> {
        switch (cmd.type) {
            case "help":
                this.showHelpInTranscript()
                return true

            case "settings": {
                const prevModel = this.config.openrouter.model
                const res = await runSettingsMenu({
                    config: this.config,
                    paths: this.paths,
                    models: this.modelsCache,
                })
                this.config = res.config
                this.modelsCache = res.models
                setMonochrome(this.config.ui.monochrome)
                setDateFormat(this.config.ui.dateFormat)
                fullScreen.setMouseEnabled(this.config.ui.mouseScroll)
                if (this.config.openrouter.model !== prevModel) {
                    this.modelOverride = undefined
                    this.store.updateSessionModel(this.session.id, this.activeModel)
                    this.session = this.store.getSession(this.session.id) ?? this.session
                }
                this.syncTuiState()
                this.tui.setStatus("Settings updated.", "success")
                return true
            }

            case "model": {
                const picked = await runModelPicker({
                    config: this.config,
                    paths: this.paths,
                    initialQuery: cmd.query,
                    forceRefresh: cmd.refresh,
                    models: this.modelsCache,
                })
                this.config = picked.config
                this.modelsCache = picked.models
                if (picked.selectedModelId) {
                    this.modelOverride = undefined
                    this.config = recordRecentModel(this.config, picked.selectedModelId)
                    await saveConfig(this.config, this.paths)
                    this.store.updateSessionModel(this.session.id, picked.selectedModelId)
                    this.session = this.store.getSession(this.session.id) ?? this.session
                    this.syncTuiState()
                    this.tui.setStatus(
                        `Switched model to ${picked.selectedModelId} (history preserved)`,
                        "success",
                    )
                } else {
                    this.syncTuiState()
                    this.tui.render()
                }
                return true
            }

            case "new": {
                this.session = this.store.createSession({
                    model: this.activeModel,
                    title: cmd.title,
                })
                this.syncTuiState()
                this.tui.loadMessages([])
                this.tui.setStatus(`Started new chat: "${this.session.title}"`, "success")
                return true
            }

            case "chats": {
                const outcome = await runChatPicker({
                    store: this.store,
                    activeSessionId: this.session.id,
                    initialQuery: cmd.query,
                })
                if (outcome.action === "new") {
                    this.session = this.store.createSession({ model: this.activeModel })
                    this.syncTuiState()
                    this.tui.loadMessages([])
                    this.tui.setStatus(`Started new chat: "${this.session.title}"`, "success")
                } else if (outcome.action === "resume") {
                    const loaded = this.store.getSession(outcome.session.id)
                    if (loaded) {
                        this.session = loaded
                        this.syncTuiState()
                        this.tui.loadMessages(this.store.getMessages(this.session.id))
                        this.tui.setStatus(`Resumed "${this.session.title}"`, "success")
                    }
                } else {
                    const stillThere = this.store.getSession(this.session.id)
                    if (!stillThere) {
                        this.session =
                            this.store.getLatestSession() ??
                            this.store.createSession({ model: this.activeModel })
                    } else {
                        this.session = stillThere
                    }
                    this.syncTuiState()
                    this.tui.loadMessages(this.store.getMessages(this.session.id))
                }
                return true
            }

            case "rename": {
                if (!cmd.title) {
                    this.tui.setStatus("Usage: /rename <new title>", "warn")
                    return true
                }
                this.store.renameSession(this.session.id, cmd.title)
                this.session = this.store.getSession(this.session.id) ?? this.session
                this.syncTuiState()
                this.tui.setStatus(`Renamed chat to "${this.session.title}"`, "success")
                return true
            }

            case "export": {
                const slug = this.session.title
                    .toLowerCase()
                    .replace(/[^a-z0-9]+/g, "-")
                    .replace(/^-+|-+$/g, "")
                    .slice(0, 40)
                const filename = cmd.filePath || `${slug || "chat"}-${this.session.id}.md`
                const outPath = path.resolve(process.cwd(), filename)
                const markdown = this.store.exportSessionMarkdown(this.session.id)
                await fs.writeFile(outPath, markdown, "utf8")
                this.tui.setStatus(`Exported chat to ${outPath}`, "success")
                return true
            }

            case "clear": {
                this.store.clearMessages(this.session.id)
                this.session = this.store.getSession(this.session.id) ?? this.session
                this.syncTuiState()
                this.tui.loadMessages([])
                this.tui.setStatus("Cleared messages in current chat.", "success")
                return true
            }

            case "undo": {
                const removed = this.store.undoLastTurn(this.session.id)
                this.session = this.store.getSession(this.session.id) ?? this.session
                this.syncTuiState()
                if (removed.length === 0) {
                    this.tui.setStatus("Nothing to undo in this chat.", "warn")
                } else {
                    this.tui.loadMessages(this.store.getMessages(this.session.id))
                    this.tui.setStatus(
                        `Removed last ${removed.length} message${removed.length === 1 ? "" : "s"}.`,
                        "success",
                    )
                }
                return true
            }

            case "retry": {
                const msgs = this.store.getMessages(this.session.id)
                if (msgs.length === 0) {
                    this.tui.setStatus("No previous message to retry.", "warn")
                    return true
                }
                if (msgs[msgs.length - 1].role === "assistant") {
                    this.store.removeLastAssistantMessage(this.session.id)
                }
                const remaining = this.store.getMessages(this.session.id)
                const lastUser = [...remaining].reverse().find((m) => m.role === "user")
                if (!lastUser) {
                    this.tui.setStatus("No user message found to regenerate.", "warn")
                    return true
                }
                this.session = this.store.getSession(this.session.id) ?? this.session
                this.syncTuiState()
                this.tui.loadMessages(remaining)
                await this.runAssistantCompletion(remaining)
                return true
            }

            case "copy": {
                const msgs = this.store.getMessages(this.session.id)
                const lastAssistant = [...msgs].reverse().find((m) => m.role === "assistant")
                if (!lastAssistant) {
                    this.tui.setStatus("No assistant reply to copy yet.", "warn")
                    return true
                }
                let toCopy = lastAssistant.content
                if (cmd.mode === "code") {
                    const code = extractLastCodeBlock(lastAssistant.content)
                    if (!code) {
                        this.tui.setStatus("No fenced code block found in the last reply.", "warn")
                        return true
                    }
                    toCopy = code
                }
                try {
                    await writeClipboard(toCopy)
                    this.tui.setStatus(
                        `Copied ${cmd.mode === "code" ? "last code block" : "last reply"} (${toCopy.length} chars) to clipboard.`,
                        "success",
                    )
                } catch (err) {
                    this.tui.setStatus(
                        `Clipboard copy failed: ${err instanceof Error ? err.message : String(err)}`,
                        "error",
                    )
                }
                return true
            }

            case "usage": {
                this.session = this.store.getSession(this.session.id) ?? this.session
                const msgCount = this.store.getMessages(this.session.id).length
                const lines = [
                    `Session: ${this.session.title}`,
                    `Created: ${formatDateTime(this.session.createdAt)} · Updated: ${formatDateTime(this.session.updatedAt)} (${formatRelativeTime(this.session.updatedAt)})`,
                    `Model:   ${this.activeModel} (${msgCount} msgs)`,
                    `Tokens:  ${this.session.totalPromptTokens.toLocaleString()} prompt / ${this.session.totalCompletionTokens.toLocaleString()} completion`,
                    `Cost:    ${formatUsd(this.session.totalCostUsd) || "$0.00"}`,
                ]

                const apiKey = resolveEffectiveApiKey(this.config)
                if (apiKey) {
                    const spinner = new Spinner("Checking OpenRouter key credits...")
                    spinner.start()
                    try {
                        const info = await fetchKeyInfo(apiKey)
                        spinner.stop()
                        const parts: string[] = []
                        if (info.label) parts.push(`label=${info.label}`)
                        if (typeof info.usage === "number") parts.push(`total=${formatUsd(info.usage)}`)
                        if (typeof info.usageDaily === "number")
                            parts.push(`today=${formatUsd(info.usageDaily)}`)
                        if (typeof info.limitRemaining === "number") {
                            parts.push(`remaining=${formatUsd(info.limitRemaining)}`)
                        } else if (info.limit === null) {
                            parts.push("limit=unlimited")
                        }
                        lines.push(`Account: ${parts.join(" · ") || "connected"}`)
                    } catch (err) {
                        spinner.stop()
                        lines.push(
                            `Account: unable to fetch (${err instanceof Error ? err.message : String(err)})`,
                        )
                    }
                }
                this.tui.addSystemEntry(lines.join("\n"), "info")
                return true
            }

            case "shortcuts": {
                const lines = ["Configured Prompt Shortcuts (edit in /settings or Ctrl+G):"]
                for (const [key, val] of Object.entries(this.config.shortcuts).sort(([a], [b]) =>
                    a.localeCompare(b),
                )) {
                    lines.push(`  ${padPlain(`/${key}`, 12)} ${val}`)
                }
                this.tui.addSystemEntry(lines.join("\n"), "info")
                return true
            }

            case "system": {
                if (!cmd.prompt) {
                    this.tui.addSystemEntry(
                        `Active System Prompt:\n${this.activeSystemPrompt}\n\nTip: /system <new prompt>  or  /system reset`,
                        "info",
                    )
                    return true
                }
                if (cmd.prompt.toLowerCase() === "reset") {
                    this.systemOverride = undefined
                    this.config = {
                        ...this.config,
                        generation: { ...this.config.generation, systemPrompt: DEFAULT_SYSTEM_PROMPT },
                    }
                    await saveConfig(this.config, this.paths)
                    this.tui.setStatus("System prompt reset to default.", "success")
                } else {
                    this.systemOverride = undefined
                    this.config = {
                        ...this.config,
                        generation: { ...this.config.generation, systemPrompt: cmd.prompt },
                    }
                    await saveConfig(this.config, this.paths)
                    this.tui.setStatus("System prompt updated and saved.", "success")
                }
                return true
            }

            case "version":
                this.tui.setStatus(`Pixie v${pkg.version} (Bun ${Bun.version})`, "info")
                return true

            case "exit":
                return false
        }
    }

    private showHelpInTranscript(): void {
        const lines = [
            `Pixie v${pkg.version} — Commands & Shortcuts`,
            "",
            "Models & Settings:",
            "  Ctrl+K  /model [query]    Browse live OpenRouter models (Tab filter, Ctrl+F star, Ctrl+R refresh)",
            "  Ctrl+G  /settings         Interactive settings (API key, temperature, max tokens, reasoning, shortcuts)",
            "  /system [text | reset]    View, set, or reset the system prompt",
            "  /usage                    Show session tokens/cost & live OpenRouter key credits",
            "",
            "Chats & History:",
            "  Ctrl+N  /new [title]      Start a new chat (current chat remains saved)",
            "  Ctrl+O  /chats [query]    Search & select past chats (resume, rename, pin, export, delete)",
            "  /rename <title>           Rename the current chat",
            "  /export [file.md]         Export current chat to Markdown",
            "  /undo  /retry  /clear     Undo last turn, regenerate reply, or clear current chat",
            "",
            "Context, Navigation & Editing:",
            "  @path/to/file  @clipboard Attach files or clipboard contents inside any prompt",
            "  /copy [code]              Copy last reply (or last fenced code block) to clipboard",
            "  /shortcuts                List customizable /shortcut prompts (/t, /w, /lt, /ts, /lin ...)",
            "  Ctrl+J / Shift+Enter      Insert a newline inside the composer",
            "  PgUp / PgDn / Mouse Wheel Scroll through conversation history",
            "  Esc / Ctrl+C              Cancel streaming response · Ctrl+C at prompt to quit",
        ]
        this.tui.addSystemEntry(lines.join("\n"), "info")
    }

    private async sendUserTurn(rawInput: string): Promise<void> {
        let promptBody = rawInput
        let shortcutHint: string | undefined
        const shortcut = expandShortcut(rawInput, this.config.shortcuts)
        if (shortcut) {
            promptBody = shortcut.expandedPrompt
            shortcutHint = `/${shortcut.key}: ${truncatePlain(shortcut.template, 72)}`
        }

        const resolved = await resolveAttachments(promptBody)
        for (const warn of resolved.warnings) {
            this.tui.addSystemEntry(`! ${warn}`, "warn")
        }

        const userMessage = this.store.addMessage(this.session.id, {
            role: "user",
            content: resolved.promptWithContext,
            displayContent: rawInput,
            attachments: resolved.attachments,
            autoTitle: this.config.ui.autoTitle,
        })
        this.session = this.store.getSession(this.session.id) ?? this.session
        this.syncTuiState()
        this.tui.addUserEntry(rawInput, resolved.attachments, shortcutHint, userMessage.createdAt)

        const history = this.store.getMessages(this.session.id)
        const ok = await this.runAssistantCompletion(history)
        if (!ok) {
            const currentMsgs = this.store.getMessages(this.session.id)
            if (currentMsgs[currentMsgs.length - 1]?.id === userMessage.id) {
                this.store.undoLastTurn(this.session.id)
                this.session = this.store.getSession(this.session.id) ?? this.session
                this.syncTuiState()
            }
        }
    }

    private async runAssistantCompletion(history: StoredMessage[]): Promise<boolean> {
        const apiKey = resolveEffectiveApiKey(this.config)
        if (!apiKey) {
            this.tui.addSystemEntry(
                "OpenRouter API key is not configured. Press Ctrl+G (or /settings) or set OPENROUTER_API_KEY.",
                "error",
            )
            return false
        }

        const model = this.activeModel
        const cachedModel = this.findCachedModel(model)
        const messages: ChatMessage[] = [
            ...buildSystemMessages(this.activeSystemPrompt),
            ...history.map((m) => ({ role: m.role, content: m.content })),
        ]

        const controller = new AbortController()
        const entryIdx = this.tui.startAssistantEntry(model)
        const stopWatch = this.tui.watchStreamingInput(() => controller.abort())

        try {
            const result = await runChatCompletion({
                apiKey,
                model,
                messages,
                temperature: this.config.generation.temperature,
                maxTokens: this.config.generation.maxTokens,
                topP: this.config.generation.topP,
                reasoningEffort: this.config.generation.reasoningEffort,
                stream: this.config.ui.stream && !this.noStream,
                siteUrl: this.config.openrouter.siteUrl,
                appName: this.config.openrouter.appName,
                signal: controller.signal,
                modelPricing: cachedModel
                    ? {
                          promptPricePerMillion: cachedModel.promptPricePerMillion,
                          completionPricePerMillion: cachedModel.completionPricePerMillion,
                      }
                    : undefined,
                onReasoning: (delta) => {
                    this.tui.appendAssistantDelta(entryIdx, undefined, delta)
                },
                onToken: (token) => {
                    this.tui.appendAssistantDelta(entryIdx, token, undefined)
                },
            })

            if (result.cancelled && !result.content.trim()) {
                this.tui.finishAssistantEntry(entryIdx, { cancelled: true })
                this.tui.setStatus("Generation cancelled.", "warn")
                return false
            }

            const finalContent = result.cancelled
                ? `${result.content}\n\n[cancelled]`
                : result.content

            this.store.addMessage(this.session.id, {
                role: "assistant",
                content: finalContent,
                reasoning: result.reasoning || null,
                model: result.model || model,
                promptTokens: result.usage.promptTokens,
                completionTokens: result.usage.completionTokens,
                costUsd: result.usage.costUsd ?? 0,
            })
            this.session = this.store.getSession(this.session.id) ?? this.session
            this.syncTuiState()

            const usageParts: string[] = []
            if (result.usage.promptTokens > 0 || result.usage.completionTokens > 0) {
                usageParts.push(
                    `${result.usage.promptTokens.toLocaleString()} in / ${result.usage.completionTokens.toLocaleString()} out`,
                )
            }
            if (typeof result.usage.costUsd === "number") {
                const est = result.usage.costEstimated ? "~" : ""
                usageParts.push(`${est}${formatUsd(result.usage.costUsd)}`)
            }
            usageParts.push(formatDuration(result.elapsedMs))
            const meta = usageParts.join(" · ")

            this.tui.finishAssistantEntry(entryIdx, {
                model: result.model || model,
                content: result.content || "(empty response)",
                meta,
                cancelled: result.cancelled,
            })

            return true
        } catch (err) {
            this.tui.finishAssistantEntry(entryIdx, {})
            this.tui.removeEntry(entryIdx)
            this.tui.addSystemEntry(
                `Error: ${err instanceof Error ? err.message : String(err)}`,
                "error",
            )
            return false
        } finally {
            stopWatch()
        }
    }
}
