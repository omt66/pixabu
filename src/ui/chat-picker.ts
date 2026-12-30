import * as fs from "fs/promises"
import * as path from "path"
import { shortModelName } from "../openrouter/models"
import type { ChatSessionSummary, SessionStore } from "../storage/sessions"
import { runPicker } from "./picker"
import { promptConfirm, promptText } from "./terminal"
import { formatDateTime, formatRelativeTime, formatUsd, padPlain, theme, truncatePlain } from "./theme"

export type ChatPickerOutcome =
    | { action: "resume"; session: ChatSessionSummary }
    | { action: "new" }
    | { action: "cancel" }

export interface ChatPickerOptions {
    store: SessionStore
    activeSessionId: string
    initialQuery?: string
}

function slugifyFilename(title: string, id: string): string {
    const slug = title
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 40)
    return `${slug || "chat"}-${id}.md`
}

export async function runChatPicker(options: ChatPickerOptions): Promise<ChatPickerOutcome> {
    let query = options.initialQuery ?? ""
    let notice = ""

    while (true) {
        type PendingAction = "select" | "new" | "rename" | "delete" | "export"
        const pending: { action: PendingAction; target: ChatSessionSummary | null } = {
            action: "select",
            target: null,
        }

        const currentStatus = notice
        notice = ""

        const chosen = await runPicker<ChatSessionSummary>({
            title: "Chat History",
            searchable: true,
            searchPlaceholder: "Search chats by title, model, or message...",
            initialQuery: query,
            initialStatus: currentStatus,
            pageSize: 16,
            initialSelectedId: (s) => s.id === options.activeSessionId,
            getItems: (q) => {
                query = q
                return options.store.listSessions(q)
            },
            renderItem: (session, isSelected, width) => {
                const pin = session.pinned ? "★" : " "
                const activeDot = session.id === options.activeSessionId ? "●" : " "
                const model = padPlain(shortModelName(session.model), 20)
                const msgs = padPlain(`${session.messageCount}m`, 4)
                const cost = padPlain(formatUsd(session.totalCostUsd) || "$0.00", 8)
                const when = padPlain(formatRelativeTime(session.updatedAt), 8)

                const reserved = 2 + 2 + 2 + 20 + 2 + 4 + 2 + 8 + 2 + 8 + 2
                const titleWidth = Math.max(16, width - reserved)
                const title = padPlain(session.title, titleWidth)

                if (isSelected) {
                    return theme.highlightRow(
                        `> ${pin}${activeDot} ${title}  ${model}  ${msgs}  ${cost}  ${when}`,
                    )
                }

                const pinStyled = session.pinned ? theme.star("★") : " "
                const dotStyled = session.id === options.activeSessionId ? theme.success("●") : " "
                return `  ${pinStyled}${dotStyled} ${title}  ${theme.accent(model)}  ${theme.muted(msgs)}  ${theme.muted(cost)}  ${theme.muted(when)}`
            },
            renderFooter: (session, width) => {
                if (!session) return theme.muted("Press Ctrl+N to start a new chat.")
                const preview = session.lastMessagePreview
                    ? truncatePlain(session.lastMessagePreview, width - 10)
                    : "(empty chat)"
                const tokens = `${session.totalPromptTokens.toLocaleString()} in / ${session.totalCompletionTokens.toLocaleString()} out`
                const created = formatDateTime(session.createdAt)
                const updated = formatDateTime(session.updatedAt)
                return [
                    `${theme.muted("Preview:")} ${preview}`,
                    `${theme.muted(`Model: ${session.model} · Tokens: ${tokens} · Created: ${created} · Updated: ${updated}`)}`,
                ]
            },
            helpLine:
                "Enter Resume · Ctrl+N New · Ctrl+R Rename · Ctrl+P Pin · Ctrl+E Export · Ctrl+D Delete · Esc Back",
            onAction: (key, item) => {
                if (key.ctrl && key.name === "n") {
                    pending.action = "new"
                    return { done: true, returnValue: null }
                }
                if (!item) return
                if (key.ctrl && key.name === "p") {
                    const pinned = options.store.togglePinSession(item.id)
                    return {
                        refreshItems: true,
                        statusMessage: pinned ? `Pinned "${item.title}"` : `Unpinned "${item.title}"`,
                    }
                }
                if (key.ctrl && key.name === "r") {
                    pending.action = "rename"
                    pending.target = item
                    return { done: true, returnValue: item }
                }
                if (key.ctrl && key.name === "e") {
                    pending.action = "export"
                    pending.target = item
                    return { done: true, returnValue: item }
                }
                if ((key.ctrl && key.name === "d") || key.name === "delete") {
                    pending.action = "delete"
                    pending.target = item
                    return { done: true, returnValue: item }
                }
            },
        })

        if (pending.action === "new") {
            return { action: "new" }
        }

        if (pending.action === "rename" && pending.target) {
            const target = pending.target
            const nextTitle = await promptText("Rename chat", {
                defaultValue: target.title,
            })
            if (nextTitle && nextTitle.trim()) {
                options.store.renameSession(target.id, nextTitle.trim())
                notice = `Renamed chat to "${nextTitle.trim()}"`
            }
            continue
        }

        if (pending.action === "delete" && pending.target) {
            const target = pending.target
            const confirmed = await promptConfirm(`Delete chat "${target.title}"?`, false)
            if (confirmed) {
                options.store.deleteSession(target.id)
                notice = `Deleted chat "${target.title}"`
            }
            continue
        }

        if (pending.action === "export" && pending.target) {
            const target = pending.target
            const defaultFile = slugifyFilename(target.title, target.id)
            const fileInput = await promptText("Export Markdown filename", {
                defaultValue: defaultFile,
            })
            if (fileInput && fileInput.trim()) {
                const outPath = path.resolve(process.cwd(), fileInput.trim())
                const md = options.store.exportSessionMarkdown(target.id)
                await fs.writeFile(outPath, md, "utf8")
                notice = `Exported to ${outPath}`
            }
            continue
        }

        if (!chosen) {
            return { action: "cancel" }
        }

        return { action: "resume", session: chosen }
    }
}
