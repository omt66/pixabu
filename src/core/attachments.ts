import * as fs from "fs/promises"
import * as path from "path"
import type { AttachmentMeta } from "../storage/sessions"
import { readClipboard } from "../ui/clipboard"

export const MAX_ATTACHMENT_BYTES = 200 * 1024 // 200 KB per file

export interface ResolvedAttachments {
    promptWithContext: string
    attachments: AttachmentMeta[]
    warnings: string[]
}

export interface ResolveAttachmentsOptions {
    cwd?: string
    maxBytes?: number
    readClipboardFn?: () => Promise<string>
}

const EXT_TO_LANG: Record<string, string> = {
    ".ts": "ts",
    ".tsx": "tsx",
    ".js": "js",
    ".jsx": "jsx",
    ".mjs": "js",
    ".cjs": "js",
    ".json": "json",
    ".toml": "toml",
    ".yaml": "yaml",
    ".yml": "yaml",
    ".md": "markdown",
    ".py": "python",
    ".go": "go",
    ".rs": "rust",
    ".java": "java",
    ".kt": "kotlin",
    ".cs": "csharp",
    ".cpp": "cpp",
    ".c": "c",
    ".h": "c",
    ".sh": "bash",
    ".bash": "bash",
    ".zsh": "zsh",
    ".ps1": "powershell",
    ".sql": "sql",
    ".html": "html",
    ".css": "css",
    ".scss": "scss",
    ".xml": "xml",
    ".php": "php",
    ".rb": "ruby",
    ".txt": "text",
    ".log": "text",
}

function inferLang(filePath: string): string {
    const ext = path.extname(filePath).toLowerCase()
    return EXT_TO_LANG[ext] || ""
}

function looksLikeBinary(buffer: Buffer): boolean {
    const checkLen = Math.min(buffer.length, 4096)
    for (let i = 0; i < checkLen; i++) {
        if (buffer[i] === 0) return true
    }
    return false
}

function looksLikeFilePath(token: string): boolean {
    return (
        token.includes("/") ||
        token.includes("\\") ||
        token.startsWith(".") ||
        /\.[a-z0-9]{1,8}$/i.test(token)
    )
}

interface MentionToken {
    raw: string
    target: string
    quoted: boolean
}

export function extractAttachmentMentions(input: string): MentionToken[] {
    const tokens: MentionToken[] = []
    // Matches @ preceded by start-of-string or whitespace:
    //   @"path with spaces.txt"  OR  @path/to/file.ts  OR  @clipboard
    const regex = /(?:^|[\s(])@(?:(?:"([^"]+)")|(?:'([^']+)')|([^\s,;!?)]+))/g
    let match: RegExpExecArray | null
    while ((match = regex.exec(input)) !== null) {
        const quotedVal = match[1] ?? match[2]
        const bareVal = match[3]
        const target = (quotedVal ?? bareVal ?? "").trim()
        if (!target) continue
        tokens.push({
            raw: match[0].trimStart(),
            target,
            quoted: quotedVal !== undefined,
        })
    }
    return tokens
}

export async function resolveAttachments(
    prompt: string,
    options: ResolveAttachmentsOptions = {},
): Promise<ResolvedAttachments> {
    const cwd = options.cwd ?? process.cwd()
    const maxBytes = options.maxBytes ?? MAX_ATTACHMENT_BYTES
    const getClipboard = options.readClipboardFn ?? readClipboard

    const mentions = extractAttachmentMentions(prompt)
    if (mentions.length === 0) {
        return { promptWithContext: prompt, attachments: [], warnings: [] }
    }

    const attachments: AttachmentMeta[] = []
    const warnings: string[] = []
    const blocks: string[] = []
    const seen = new Set<string>()

    for (const mention of mentions) {
        const lower = mention.target.toLowerCase()
        if (lower === "clipboard") {
            if (seen.has("clipboard")) continue
            seen.add("clipboard")
            try {
                const clipText = await getClipboard()
                if (!clipText.trim()) {
                    warnings.push("Clipboard is empty.")
                    continue
                }
                const truncated =
                    Buffer.byteLength(clipText, "utf8") > maxBytes
                        ? `${clipText.slice(0, maxBytes)}\n... [truncated]`
                        : clipText
                const lines = truncated.split(/\r?\n/).length
                attachments.push({
                    kind: "clipboard",
                    label: "clipboard",
                    lines,
                    bytes: Buffer.byteLength(truncated, "utf8"),
                })
                blocks.push(`--- Attached clipboard (${lines} lines) ---\n\`\`\`text\n${truncated}\n\`\`\``)
            } catch (err) {
                warnings.push(err instanceof Error ? err.message : String(err))
            }
            continue
        }

        const resolvedPath = path.isAbsolute(mention.target)
            ? mention.target
            : path.resolve(cwd, mention.target)

        if (seen.has(resolvedPath)) continue

        let stat: Awaited<ReturnType<typeof fs.stat>> | null = null
        try {
            stat = await fs.stat(resolvedPath)
        } catch {
            stat = null
        }

        if (!stat) {
            if (mention.quoted || looksLikeFilePath(mention.target)) {
                warnings.push(`File not found: ${mention.target}`)
            }
            continue
        }

        if (stat.isDirectory()) {
            warnings.push(`Skipped directory: ${mention.target} (attach individual files)`)
            continue
        }

        seen.add(resolvedPath)

        try {
            const rawBuf = await fs.readFile(resolvedPath)
            if (looksLikeBinary(rawBuf)) {
                warnings.push(`Skipped binary file: ${mention.target}`)
                continue
            }

            let content = rawBuf.toString("utf8")
            let wasTruncated = false
            if (rawBuf.length > maxBytes) {
                content = rawBuf.subarray(0, maxBytes).toString("utf8")
                wasTruncated = true
                warnings.push(
                    `Truncated ${mention.target} to ${Math.round(maxBytes / 1024)} KB (was ${Math.round(rawBuf.length / 1024)} KB)`,
                )
            }

            const lines = content.split(/\r?\n/).length
            const lang = inferLang(resolvedPath)
            const relLabel = path.relative(cwd, resolvedPath) || mention.target

            attachments.push({
                kind: "file",
                label: relLabel,
                lines,
                bytes: Math.min(rawBuf.length, maxBytes),
            })

            const note = wasTruncated ? " [truncated]" : ""
            blocks.push(
                `--- Attached file: ${relLabel} (${lines} lines${note}) ---\n\`\`\`${lang}\n${content}\n\`\`\``,
            )
        } catch (err) {
            warnings.push(
                `Failed to read ${mention.target}: ${err instanceof Error ? err.message : String(err)}`,
            )
        }
    }

    if (blocks.length === 0) {
        return { promptWithContext: prompt, attachments, warnings }
    }

    return {
        promptWithContext: `${prompt}\n\n${blocks.join("\n\n")}`,
        attachments,
        warnings,
    }
}
