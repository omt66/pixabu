import type { Database } from "bun:sqlite"
import * as crypto from "crypto"
import { formatDateTime } from "../ui/theme"
import { openDatabase } from "./db"

export type MessageRole = "user" | "assistant" | "system"

export interface AttachmentMeta {
    kind: "file" | "clipboard"
    label: string
    lines: number
    bytes: number
}

export interface ChatSession {
    id: string
    title: string
    model: string
    systemPrompt: string | null
    pinned: boolean
    totalPromptTokens: number
    totalCompletionTokens: number
    totalCostUsd: number
    createdAt: number
    updatedAt: number
}

export interface ChatSessionSummary extends ChatSession {
    messageCount: number
    lastMessagePreview: string
}

export interface StoredMessage {
    id: number
    sessionId: string
    role: MessageRole
    content: string
    displayContent: string | null
    reasoning: string | null
    model: string | null
    promptTokens: number
    completionTokens: number
    costUsd: number
    attachments: AttachmentMeta[]
    createdAt: number
}

export interface NewMessageInput {
    role: MessageRole
    content: string
    displayContent?: string | null
    reasoning?: string | null
    model?: string | null
    promptTokens?: number
    completionTokens?: number
    costUsd?: number
    attachments?: AttachmentMeta[]
    autoTitle?: boolean
}

interface SessionRow {
    id: string
    title: string
    model: string
    system_prompt: string | null
    pinned: number
    total_prompt_tokens: number
    total_completion_tokens: number
    total_cost_usd: number
    created_at: number
    updated_at: number
}

interface SessionSummaryRow extends SessionRow {
    message_count: number
    last_message_preview: string | null
}

interface MessageRow {
    id: number
    session_id: string
    role: MessageRole
    content: string
    display_content: string | null
    reasoning: string | null
    model: string | null
    prompt_tokens: number
    completion_tokens: number
    cost_usd: number
    attachments_json: string | null
    created_at: number
}

export const DEFAULT_SESSION_TITLE = "New Chat"

export function deriveChatTitle(prompt: string): string {
    const cleaned = prompt
        .replace(/\s+/g, " ")
        .replace(/^\/[a-z0-9_-]+\s+/i, "")
        .trim()
    if (!cleaned) return DEFAULT_SESSION_TITLE
    if (cleaned.length <= 56) return cleaned
    return `${cleaned.slice(0, 53).trimEnd()}...`
}

function mapSession(row: SessionRow): ChatSession {
    return {
        id: row.id,
        title: row.title,
        model: row.model,
        systemPrompt: row.system_prompt,
        pinned: row.pinned === 1,
        totalPromptTokens: row.total_prompt_tokens,
        totalCompletionTokens: row.total_completion_tokens,
        totalCostUsd: row.total_cost_usd,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
    }
}

function mapMessage(row: MessageRow): StoredMessage {
    let attachments: AttachmentMeta[] = []
    if (row.attachments_json) {
        try {
            const parsed = JSON.parse(row.attachments_json)
            if (Array.isArray(parsed)) attachments = parsed as AttachmentMeta[]
        } catch {
            attachments = []
        }
    }
    return {
        id: row.id,
        sessionId: row.session_id,
        role: row.role,
        content: row.content,
        displayContent: row.display_content,
        reasoning: row.reasoning,
        model: row.model,
        promptTokens: row.prompt_tokens,
        completionTokens: row.completion_tokens,
        costUsd: row.cost_usd,
        attachments,
        createdAt: row.created_at,
    }
}

export class SessionStore {
    private readonly db: Database

    constructor(dbPath: string) {
        this.db = openDatabase(dbPath)
    }

    createSession(opts: { model: string; title?: string; systemPrompt?: string | null }): ChatSession {
        const now = Date.now()
        const id = crypto.randomUUID().slice(0, 12)
        const title = opts.title?.trim() || DEFAULT_SESSION_TITLE
        this.db
            .query(
                `INSERT INTO sessions (id, title, model, system_prompt, created_at, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?)`,
            )
            .run(id, title, opts.model, opts.systemPrompt ?? null, now, now)

        return this.getSession(id)!
    }

    getSession(id: string): ChatSession | null {
        const row = this.db.query("SELECT * FROM sessions WHERE id = ?").get(id) as SessionRow | null
        return row ? mapSession(row) : null
    }

    getLatestSession(): ChatSession | null {
        const row = this.db
            .query("SELECT * FROM sessions ORDER BY updated_at DESC LIMIT 1")
            .get() as SessionRow | null
        return row ? mapSession(row) : null
    }

    listSessions(query?: string): ChatSessionSummary[] {
        const rows = this.db
            .query(
                `SELECT
                    s.*,
                    (SELECT COUNT(*) FROM messages m WHERE m.session_id = s.id) AS message_count,
                    (SELECT COALESCE(m.display_content, m.content)
                     FROM messages m
                     WHERE m.session_id = s.id
                     ORDER BY m.id DESC
                     LIMIT 1) AS last_message_preview
                 FROM sessions s
                 ORDER BY s.pinned DESC, s.updated_at DESC`,
            )
            .all() as SessionSummaryRow[]

        const summaries: ChatSessionSummary[] = rows.map((row) => ({
            ...mapSession(row),
            messageCount: row.message_count ?? 0,
            lastMessagePreview: (row.last_message_preview ?? "").replace(/\s+/g, " ").trim().slice(0, 120),
        }))

        const q = query?.trim().toLowerCase()
        if (!q) return summaries
        return summaries.filter(
            (s) =>
                s.title.toLowerCase().includes(q) ||
                s.model.toLowerCase().includes(q) ||
                s.lastMessagePreview.toLowerCase().includes(q),
        )
    }

    renameSession(id: string, title: string): void {
        const clean = title.trim()
        if (!clean) return
        this.db.query("UPDATE sessions SET title = ?, updated_at = ? WHERE id = ?").run(clean, Date.now(), id)
    }

    updateSessionModel(id: string, model: string): void {
        this.db.query("UPDATE sessions SET model = ?, updated_at = ? WHERE id = ?").run(model, Date.now(), id)
    }

    togglePinSession(id: string): boolean {
        const session = this.getSession(id)
        if (!session) return false
        const next = session.pinned ? 0 : 1
        this.db.query("UPDATE sessions SET pinned = ? WHERE id = ?").run(next, id)
        return next === 1
    }

    deleteSession(id: string): void {
        this.db.query("DELETE FROM sessions WHERE id = ?").run(id)
    }

    addMessage(sessionId: string, input: NewMessageInput): StoredMessage {
        const now = Date.now()
        const promptTokens = input.promptTokens ?? 0
        const completionTokens = input.completionTokens ?? 0
        const costUsd = input.costUsd ?? 0
        const attachmentsJson =
            input.attachments && input.attachments.length > 0 ? JSON.stringify(input.attachments) : null

        const insertResult = this.db
            .query(
                `INSERT INTO messages (
                    session_id, role, content, display_content, reasoning, model,
                    prompt_tokens, completion_tokens, cost_usd, attachments_json, created_at
                 ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            )
            .run(
                sessionId,
                input.role,
                input.content,
                input.displayContent ?? null,
                input.reasoning ?? null,
                input.model ?? null,
                promptTokens,
                completionTokens,
                costUsd,
                attachmentsJson,
                now,
            )

        const session = this.getSession(sessionId)
        if (session) {
            const shouldAutoTitle =
                (input.autoTitle ?? true) &&
                input.role === "user" &&
                session.title === DEFAULT_SESSION_TITLE
            const nextTitle = shouldAutoTitle
                ? deriveChatTitle(input.displayContent || input.content)
                : session.title

            this.db
                .query(
                    `UPDATE sessions
                     SET title = ?,
                         total_prompt_tokens = total_prompt_tokens + ?,
                         total_completion_tokens = total_completion_tokens + ?,
                         total_cost_usd = total_cost_usd + ?,
                         updated_at = ?
                     WHERE id = ?`,
                )
                .run(nextTitle, promptTokens, completionTokens, costUsd, now, sessionId)
        }

        const row = this.db
            .query("SELECT * FROM messages WHERE id = ?")
            .get(Number(insertResult.lastInsertRowid)) as MessageRow
        return mapMessage(row)
    }

    getMessages(sessionId: string): StoredMessage[] {
        const rows = this.db
            .query("SELECT * FROM messages WHERE session_id = ? ORDER BY id ASC")
            .all(sessionId) as MessageRow[]
        return rows.map(mapMessage)
    }

    clearMessages(sessionId: string): void {
        this.db.query("DELETE FROM messages WHERE session_id = ?").run(sessionId)
        this.db
            .query(
                `UPDATE sessions
                 SET total_prompt_tokens = 0,
                     total_completion_tokens = 0,
                     total_cost_usd = 0,
                     updated_at = ?
                 WHERE id = ?`,
            )
            .run(Date.now(), sessionId)
    }

    private recalculateTotals(sessionId: string): void {
        const totals = this.db
            .query(
                `SELECT
                    COALESCE(SUM(prompt_tokens), 0) AS pt,
                    COALESCE(SUM(completion_tokens), 0) AS ct,
                    COALESCE(SUM(cost_usd), 0) AS cost
                 FROM messages WHERE session_id = ?`,
            )
            .get(sessionId) as { pt: number; ct: number; cost: number }

        this.db
            .query(
                `UPDATE sessions
                 SET total_prompt_tokens = ?,
                     total_completion_tokens = ?,
                     total_cost_usd = ?,
                     updated_at = ?
                 WHERE id = ?`,
            )
            .run(totals.pt, totals.ct, totals.cost, Date.now(), sessionId)
    }

    undoLastTurn(sessionId: string): StoredMessage[] {
        const messages = this.getMessages(sessionId)
        if (messages.length === 0) return []

        const toRemove: StoredMessage[] = []
        const last = messages[messages.length - 1]
        if (last.role === "assistant") {
            toRemove.push(last)
            const prev = messages[messages.length - 2]
            if (prev && prev.role === "user") {
                toRemove.unshift(prev)
            }
        } else {
            toRemove.push(last)
        }

        const del = this.db.query("DELETE FROM messages WHERE id = ?")
        for (const msg of toRemove) {
            del.run(msg.id)
        }
        this.recalculateTotals(sessionId)
        return toRemove
    }

    removeLastAssistantMessage(sessionId: string): StoredMessage | null {
        const messages = this.getMessages(sessionId)
        const last = messages[messages.length - 1]
        if (!last || last.role !== "assistant") return null
        this.db.query("DELETE FROM messages WHERE id = ?").run(last.id)
        this.recalculateTotals(sessionId)
        return last
    }

    exportSessionMarkdown(sessionId: string): string {
        const session = this.getSession(sessionId)
        if (!session) throw new Error(`Session ${sessionId} not found`)
        const messages = this.getMessages(sessionId)

        const lines: string[] = [
            `# ${session.title}`,
            "",
            `- **Session ID**: \`${session.id}\``,
            `- **Model**: \`${session.model}\``,
            `- **Created**: ${formatDateTime(session.createdAt)}`,
            `- **Updated**: ${formatDateTime(session.updatedAt)}`,
            `- **Tokens**: ${session.totalPromptTokens.toLocaleString()} in / ${session.totalCompletionTokens.toLocaleString()} out`,
            `- **Cost**: $${session.totalCostUsd.toFixed(6)}`,
            "",
            "---",
            "",
        ]

        for (const msg of messages) {
            const stamp = new Date(msg.createdAt).toLocaleTimeString()
            const heading =
                msg.role === "user"
                    ? `## You (${stamp})`
                    : msg.role === "assistant"
                      ? `## Assistant${msg.model ? ` — \`${msg.model}\`` : ""} (${stamp})`
                      : `## System (${stamp})`
            lines.push(heading, "")

            if (msg.attachments.length > 0) {
                lines.push(
                    `> Attachments: ${msg.attachments.map((a) => `\`${a.label}\` (${a.lines} lines)`).join(", ")}`,
                    "",
                )
            }

            if (msg.reasoning) {
                lines.push("<details>", "<summary>Reasoning</summary>", "", msg.reasoning, "", "</details>", "")
            }

            lines.push(msg.displayContent || msg.content, "")
        }

        return lines.join("\n")
    }

    close(): void {
        this.db.close()
    }
}
