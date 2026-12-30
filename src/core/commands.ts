export type BuiltinCommand =
    | { type: "help" }
    | { type: "settings" }
    | { type: "model"; query?: string; refresh?: boolean }
    | { type: "new"; title?: string }
    | { type: "chats"; query?: string }
    | { type: "rename"; title: string }
    | { type: "export"; filePath?: string }
    | { type: "clear" }
    | { type: "undo" }
    | { type: "retry" }
    | { type: "copy"; mode: "all" | "code" }
    | { type: "usage" }
    | { type: "shortcuts" }
    | { type: "system"; prompt?: string }
    | { type: "version" }
    | { type: "exit" }

export interface ShortcutExpansion {
    key: string
    template: string
    expandedPrompt: string
}

export function parseBuiltinCommand(rawInput: string): BuiltinCommand | null {
    const trimmed = rawInput.trim()
    if (!trimmed) return null

    if (trimmed === "?" || trimmed === "/?" || trimmed.toLowerCase() === "/help") {
        return { type: "help" }
    }
    if (!trimmed.startsWith("/")) return null

    const spaceIdx = trimmed.indexOf(" ")
    const cmd = (spaceIdx === -1 ? trimmed : trimmed.slice(0, spaceIdx)).toLowerCase()
    const arg = spaceIdx === -1 ? "" : trimmed.slice(spaceIdx + 1).trim()

    switch (cmd) {
        case "/settings":
        case "/config":
        case "/set":
            return { type: "settings" }

        case "/model":
        case "/models":
        case "/llm": {
            if (arg === "--refresh" || arg === "-r") {
                return { type: "model", refresh: true }
            }
            return { type: "model", query: arg || undefined }
        }

        case "/new":
            return { type: "new", title: arg || undefined }

        case "/chats":
        case "/chat":
        case "/history":
        case "/hist":
        case "/sessions":
        case "/h":
            return { type: "chats", query: arg || undefined }

        case "/rename":
            return { type: "rename", title: arg }

        case "/export":
            return { type: "export", filePath: arg || undefined }

        case "/clear":
            return { type: "clear" }

        case "/undo":
            return { type: "undo" }

        case "/retry":
        case "/regen":
            return { type: "retry" }

        case "/copy":
        case "/cp":
            return { type: "copy", mode: arg.toLowerCase() === "code" ? "code" : "all" }

        case "/usage":
        case "/cost":
        case "/credits":
            return { type: "usage" }

        case "/shortcuts":
        case "/cm":
            return { type: "shortcuts" }

        case "/system":
            return { type: "system", prompt: arg || undefined }

        case "/version":
        case "/v":
            return { type: "version" }

        case "/quit":
        case "/exit":
        case "/bye":
        case "/q":
            return { type: "exit" }

        default:
            return null
    }
}

export function expandShortcut(
    rawInput: string,
    shortcuts: Record<string, string>,
): ShortcutExpansion | null {
    const trimmed = rawInput.trim()
    if (!trimmed.startsWith("/")) return null

    const spaceIdx = trimmed.indexOf(" ")
    const key = (spaceIdx === -1 ? trimmed.slice(1) : trimmed.slice(1, spaceIdx)).toLowerCase()
    const rest = spaceIdx === -1 ? "" : trimmed.slice(spaceIdx + 1).trim()

    const template = shortcuts[key]
    if (!template) return null

    // If template has {{input}}, substitute cleanly; otherwise append nicely
    let expandedPrompt: string
    if (template.includes("{{input}}")) {
        expandedPrompt = template.replaceAll("{{input}}", rest).trim()
    } else if (rest) {
        expandedPrompt = `${template}: ${rest}`
    } else {
        expandedPrompt = template
    }

    return { key, template, expandedPrompt }
}

export function extractLastCodeBlock(markdown: string): string | null {
    const regex = /```[a-zA-Z0-9_+-]*\r?\n([\s\S]*?)```/g
    let lastMatch: string | null = null
    let match: RegExpExecArray | null
    while ((match = regex.exec(markdown)) !== null) {
        lastMatch = match[1].replace(/\n$/, "")
    }
    return lastMatch
}
