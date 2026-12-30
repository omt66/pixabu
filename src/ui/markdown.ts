import pc from "picocolors"
import { isMonochrome } from "./theme"

const CODE_KEYWORDS = new Set([
    "const",
    "let",
    "var",
    "function",
    "return",
    "async",
    "await",
    "import",
    "export",
    "from",
    "default",
    "class",
    "extends",
    "implements",
    "interface",
    "type",
    "enum",
    "public",
    "private",
    "protected",
    "readonly",
    "if",
    "else",
    "for",
    "while",
    "do",
    "switch",
    "case",
    "break",
    "continue",
    "try",
    "catch",
    "finally",
    "throw",
    "new",
    "typeof",
    "instanceof",
    "in",
    "of",
    "true",
    "false",
    "null",
    "undefined",
    "def",
    "None",
    "True",
    "False",
    "elif",
    "pass",
    "lambda",
    "with",
    "as",
    "yield",
    "fn",
    "pub",
    "mut",
    "struct",
    "impl",
    "trait",
    "match",
    "func",
    "package",
    "defer",
    "go",
    "chan",
    "SELECT",
    "FROM",
    "WHERE",
    "INSERT",
    "INTO",
    "UPDATE",
    "DELETE",
    "CREATE",
    "TABLE",
    "JOIN",
    "ORDER",
    "BY",
    "GROUP",
    "LIMIT",
])

export function highlightCodeLine(line: string, lang: string): string {
    const mono = isMonochrome()
    const trimmed = line.trimStart()
    // Full-line comments
    if (
        trimmed.startsWith("//") ||
        (trimmed.startsWith("#") && !["html", "css", "markdown", "md"].includes(lang)) ||
        trimmed.startsWith("-- ")
    ) {
        return mono ? pc.italic(line) : pc.italic(pc.white(line))
    }

    // Tokenize strings, inline comments, numbers, and identifiers cleanly
    let result = ""
    let i = 0
    while (i < line.length) {
        const ch = line[i]

        // Inline // comment
        if (ch === "/" && line[i + 1] === "/") {
            const comment = line.slice(i)
            result += mono ? pc.italic(comment) : pc.italic(pc.white(comment))
            break
        }

        // Quoted strings
        if (ch === '"' || ch === "'" || ch === "`") {
            let j = i + 1
            while (j < line.length) {
                if (line[j] === "\\") {
                    j += 2
                    continue
                }
                if (line[j] === ch) {
                    j++
                    break
                }
                j++
            }
            const seg = line.slice(i, j)
            result += mono ? pc.italic(seg) : pc.green(seg)
            i = j
            continue
        }

        // Numbers
        if (/[0-9]/.test(ch) && (i === 0 || !/[A-Za-z0-9_$]/.test(line[i - 1]))) {
            let j = i
            while (j < line.length && /[0-9._xXa-fA-F]/.test(line[j])) j++
            const seg = line.slice(i, j)
            result += mono ? seg : pc.yellow(seg)
            i = j
            continue
        }

        // Identifiers / keywords
        if (/[A-Za-z_$]/.test(ch)) {
            let j = i
            while (j < line.length && /[A-Za-z0-9_$]/.test(line[j])) j++
            const word = line.slice(i, j)
            if (CODE_KEYWORDS.has(word)) {
                result += mono ? pc.bold(word) : pc.magenta(word)
            } else if (line[j] === "(") {
                result += mono ? pc.underline(word) : pc.cyan(word)
            } else {
                result += word
            }
            i = j
            continue
        }

        result += ch
        i++
    }

    return result
}

export function formatInlineMarkdown(text: string): string {
    const mono = isMonochrome()
    // 1. Protect inline code spans first so inner asterisks aren't treated as bold/italic
    const codeSpans: string[] = []
    let out = text.replace(/`([^`\n]+)`/g, (_m, code: string) => {
        const token = `\x00CODE${codeSpans.length}\x00`
        codeSpans.push(mono ? pc.bold(code) : pc.cyan(code))
        return token
    })

    // 2. Markdown links [label](url)
    out = out.replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, (_m, label: string, url: string) => {
        const styledLabel = mono ? pc.underline(pc.bold(label)) : pc.underline(pc.cyan(label))
        return `${styledLabel} (${url})`
    })

    // 3. Bold (**text** or __text__)
    out = out.replace(/\*\*([^*\n]+)\*\*/g, (_m, inner: string) => pc.bold(inner))
    out = out.replace(/__([^_\n]+)__/g, (_m, inner: string) => pc.bold(inner))

    // 4. Strikethrough (~~text~~)
    out = out.replace(/~~([^~\n]+)~~/g, (_m, inner: string) => pc.strikethrough(inner))

    // 5. Italic (*text*) - avoid matching bullets or math multipliers
    out = out.replace(/(?<!\*)\*([^*\n]+)\*(?!\*)/g, (_m, inner: string) => pc.italic(inner))

    // Restore inline code spans
    out = out.replace(/\x00CODE(\d+)\x00/g, (_m, idx: string) => codeSpans[Number(idx)] ?? "")
    return out
}

export class StreamingMarkdownRenderer {
    private inCodeBlock = false
    private codeLang = ""
    private lineBuffer = ""
    private readonly enabled: boolean
    private readonly writeFn: (chunk: string) => void

    constructor(writeFn: (chunk: string) => void, enabled = true) {
        this.writeFn = writeFn
        this.enabled = enabled
    }

    push(delta: string): void {
        if (!delta) return
        if (!this.enabled) {
            this.writeFn(delta)
            return
        }

        const normalized = delta.replace(/\r\n/g, "\n")
        for (let i = 0; i < normalized.length; i++) {
            const ch = normalized[i]
            if (ch === "\n") {
                this.emitLine(this.lineBuffer, true)
                this.lineBuffer = ""
            } else {
                this.lineBuffer += ch
            }
        }
    }

    finish(): void {
        if (!this.enabled) return
        if (this.lineBuffer.length > 0) {
            this.emitLine(this.lineBuffer, false)
            this.lineBuffer = ""
        }
        if (this.inCodeBlock) {
            this.writeFn("\n└────────────────────────────────────────")
            this.inCodeBlock = false
            this.codeLang = ""
        }
    }

    private emitLine(line: string, withNewline: boolean): void {
        const mono = isMonochrome()
        const nl = withNewline ? "\n" : ""
        const trimmed = line.trim()

        // Code fence toggle
        if (trimmed.startsWith("```")) {
            if (!this.inCodeBlock) {
                this.inCodeBlock = true
                this.codeLang = trimmed.slice(3).trim().toLowerCase()
                const langStyled = mono ? pc.bold(this.codeLang) : pc.cyan(this.codeLang)
                const header = this.codeLang
                    ? `┌─ ${langStyled} ──────────────────────────────`
                    : "┌────────────────────────────────────────"
                this.writeFn(header + nl)
            } else {
                this.inCodeBlock = false
                this.codeLang = ""
                this.writeFn("└────────────────────────────────────────" + nl)
            }
            return
        }

        if (this.inCodeBlock) {
            this.writeFn(`│ ${highlightCodeLine(line, this.codeLang)}${nl}`)
            return
        }

        // Horizontal rule
        if (/^(\s*[-*_]\s*){3,}$/.test(line) && trimmed.length >= 3) {
            this.writeFn("────────────────────────────────────────" + nl)
            return
        }

        // Headings
        const headingMatch = line.match(/^(#{1,6})\s+(.*)$/)
        if (headingMatch) {
            const level = headingMatch[1].length
            const text = formatInlineMarkdown(headingMatch[2])
            const styled = mono
                ? level === 1
                    ? pc.bold(pc.underline(text))
                    : pc.bold(text)
                : level === 1
                  ? pc.bold(pc.underline(pc.cyan(text)))
                  : level === 2
                    ? pc.bold(pc.cyan(text))
                    : pc.bold(pc.blue(text))
            this.writeFn(styled + nl)
            return
        }

        // Blockquotes
        const quoteMatch = line.match(/^(\s*)>\s?(.*)$/)
        if (quoteMatch) {
            this.writeFn(`${quoteMatch[1]}▎ ${pc.italic(formatInlineMarkdown(quoteMatch[2]))}${nl}`)
            return
        }

        // Unordered list items
        const bulletMatch = line.match(/^(\s*)[-*+]\s+(.*)$/)
        if (bulletMatch) {
            const bullet = mono ? pc.bold("•") : pc.cyan("•")
            this.writeFn(`${bulletMatch[1]}${bullet} ${formatInlineMarkdown(bulletMatch[2])}${nl}`)
            return
        }

        // Ordered list items
        const orderedMatch = line.match(/^(\s*)(\d+\.)\s+(.*)$/)
        if (orderedMatch) {
            const num = mono ? pc.bold(orderedMatch[2]) : pc.cyan(orderedMatch[2])
            this.writeFn(`${orderedMatch[1]}${num} ${formatInlineMarkdown(orderedMatch[3])}${nl}`)
            return
        }

        // Markdown table separator / rows
        if (trimmed.startsWith("|") && trimmed.endsWith("|")) {
            if (/^\|[\s:|-]+\|$/.test(trimmed)) {
                this.writeFn(line + nl)
            } else {
                this.writeFn(formatInlineMarkdown(line) + nl)
            }
            return
        }

        this.writeFn(formatInlineMarkdown(line) + nl)
    }
}

export function renderMarkdown(markdown: string, enabled = true): string {
    if (!enabled) return markdown
    let out = ""
    const renderer = new StreamingMarkdownRenderer((chunk) => {
        out += chunk
    }, true)
    renderer.push(markdown)
    renderer.finish()
    return out
}
