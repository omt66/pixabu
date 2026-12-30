import { fullScreen } from "./screen"
import { isInteractiveTty, parseKeyChunk, type KeyEvent } from "./terminal"
import { getTerminalSize, padAnsi, stripAnsi, theme, truncatePlain } from "./theme"

export interface PickerTab<TTab extends string = string> {
    id: TTab
    label: string
}

export interface PickerActionResult<T> {
    done?: boolean
    returnValue?: T | null
    statusMessage?: string
    refreshItems?: boolean
}

export interface PickerOptions<T, TTab extends string = string> {
    title: string
    searchable?: boolean
    searchPlaceholder?: string
    initialQuery?: string
    initialStatus?: string
    tabs?: PickerTab<TTab>[]
    initialTab?: TTab
    pageSize?: number
    getItems: (query: string, tab: TTab) => T[]
    renderItem: (item: T, selected: boolean, width: number) => string
    renderFooter?: (item: T | undefined, width: number) => string | string[]
    helpLine: string
    initialSelectedId?: (item: T) => boolean
    onAction?: (
        key: KeyEvent,
        item: T | undefined,
        state: { query: string; tab: TTab; setStatus: (msg: string) => void },
    ) => Promise<PickerActionResult<T> | void> | PickerActionResult<T> | void
}

function clampLine(line: string, maxWidth: number): string {
    const plain = stripAnsi(line)
    if (plain.length <= maxWidth) return line
    return truncatePlain(plain, maxWidth)
}

export async function runPicker<T, TTab extends string = string>(
    options: PickerOptions<T, TTab>,
): Promise<T | null> {
    if (!isInteractiveTty()) {
        const initialTab = options.initialTab ?? (options.tabs?.[0]?.id as TTab)
        const items = options.getItems(options.initialQuery ?? "", initialTab)
        return items[0] ?? null
    }

    const stdin = process.stdin
    const stdout = process.stdout
    let query = options.initialQuery ?? ""
    let tabIdx = Math.max(
        0,
        options.tabs?.findIndex((t) => t.id === options.initialTab) ?? 0,
    )
    const getCurrentTab = (): TTab => (options.tabs?.[tabIdx]?.id ?? ("default" as TTab))

    let items = options.getItems(query, getCurrentTab())
    let selectedIdx = 0
    if (options.initialSelectedId) {
        const idx = items.findIndex(options.initialSelectedId)
        if (idx >= 0) selectedIdx = idx
    }
    let scrollOffset = 0
    let statusMessage = options.initialStatus ?? ""
    let renderedLines = 0
    let busy = false

    const clearInlineFrame = () => {
        if (!fullScreen.isActive() && renderedLines > 0) {
            stdout.write(`\x1b[${renderedLines}A\r\x1b[J`)
            renderedLines = 0
        }
    }

    const computePageSize = (footerCount: number): number => {
        const { rows } = getTerminalSize()
        if (fullScreen.isActive()) {
            const topRows =
                1 + // header bar
                (options.tabs && options.tabs.length > 0 ? 1 : 0) +
                (options.searchable ? 1 : 0) +
                1 // top divider
            const bottomRows =
                1 + // bottom divider
                footerCount +
                1 + // status line
                1 // help bar
            return Math.max(4, rows - topRows - bottomRows)
        }
        const maxFit = Math.max(5, rows - 9)
        return Math.min(options.pageSize ?? 12, maxFit)
    }

    const syncScroll = (pageSize: number) => {
        if (items.length === 0) {
            selectedIdx = 0
            scrollOffset = 0
            return
        }
        if (selectedIdx < 0) selectedIdx = 0
        if (selectedIdx >= items.length) selectedIdx = items.length - 1
        if (selectedIdx < scrollOffset) scrollOffset = selectedIdx
        if (selectedIdx >= scrollOffset + pageSize) {
            scrollOffset = selectedIdx - pageSize + 1
        }
    }

    const renderFullScreen = () => {
        const { columns, rows } = getTerminalSize()
        const innerWidth = Math.max(40, columns - 4)

        const footerRaw = options.renderFooter
            ? options.renderFooter(items[selectedIdx], innerWidth)
            : []
        const footerLines = Array.isArray(footerRaw) ? footerRaw : footerRaw ? [footerRaw] : []
        const pageSize = computePageSize(footerLines.length)
        syncScroll(pageSize)

        const lines: string[] = []

        // Row 1: Full-width header bar
        const posLabel =
            items.length > 0
                ? `${selectedIdx + 1}/${items.length}`
                : "0 items"
        const leftHeader = `  PixAI  │  ${options.title}`
        const rightHeader = `${posLabel}  `
        const gap = Math.max(1, columns - leftHeader.length - rightHeader.length)
        lines.push(
            theme.headerBar(
                truncatePlain(`${leftHeader}${" ".repeat(gap)}${rightHeader}`, columns),
            ),
        )

        // Optional tabs row
        if (options.tabs && options.tabs.length > 0) {
            const tabStr = options.tabs
                .map((t, idx) =>
                    idx === tabIdx ? theme.highlightRow(` ${t.label} `) : theme.muted(` ${t.label} `),
                )
                .join(" ")
            lines.push(`  ${tabStr}`)
        }

        // Optional search row
        if (options.searchable) {
            const placeholder = options.searchPlaceholder ?? "Type to search..."
            const qDisplay = query ? `${query}${theme.accent("▏")}` : theme.muted(placeholder)
            lines.push(`  ${theme.accent("›")} ${qDisplay}`)
        }

        // Divider
        lines.push(theme.muted("─".repeat(columns)))

        // Viewport list rows (exact pageSize rows with optional right-edge scrollbar)
        const hasScroll = items.length > pageSize
        const thumbSize = hasScroll ? Math.max(1, Math.round((pageSize / items.length) * pageSize)) : 0
        const thumbTop = hasScroll
            ? Math.min(
                  pageSize - thumbSize,
                  Math.round((scrollOffset / Math.max(1, items.length - pageSize)) * (pageSize - thumbSize)),
              )
            : 0

        for (let row = 0; row < pageSize; row++) {
            const idx = scrollOffset + row
            let content = ""
            if (items.length === 0 && row === 1) {
                content = theme.muted("  (no matching items)")
            } else if (idx < items.length) {
                const isSel = idx === selectedIdx
                content = clampLine(options.renderItem(items[idx], isSel, innerWidth), innerWidth)
            }
            const padded = ` ${padAnsi(content, innerWidth)} `
            const scrollChar = hasScroll
                ? row >= thumbTop && row < thumbTop + thumbSize
                    ? theme.accent("┃")
                    : theme.muted("│")
                : " "
            lines.push(`${padded}${scrollChar}`)
        }

        // Bottom divider
        lines.push(theme.muted("─".repeat(columns)))

        // Detail footer lines
        for (const fl of footerLines) {
            lines.push(`  ${clampLine(fl, innerWidth)}`)
        }

        // Status line
        lines.push(statusMessage ? `  ${clampLine(theme.warn(statusMessage), innerWidth)}` : "")

        // Bottom help bar
        lines.push(theme.footerBar(padAnsi(`  ${truncatePlain(options.helpLine, columns - 4)}`, columns)))

        while (lines.length < rows) lines.push("")
        fullScreen.renderFrame(lines, null)
    }

    const renderInline = () => {
        const { columns } = getTerminalSize()
        const width = Math.max(40, columns - 2)
        const pageSize = computePageSize(0)
        syncScroll(pageSize)

        const lines: string[] = []
        const countLabel = theme.muted(`${items.length} item${items.length === 1 ? "" : "s"}`)
        lines.push(`${theme.brand(options.title)}  ${countLabel}`)

        if (options.tabs && options.tabs.length > 0) {
            const tabStr = options.tabs
                .map((t, idx) =>
                    idx === tabIdx ? theme.highlightRow(` ${t.label} `) : theme.muted(` ${t.label} `),
                )
                .join(" ")
            lines.push(tabStr)
        }

        if (options.searchable) {
            const placeholder = options.searchPlaceholder ?? "Type to search..."
            const qDisplay = query ? `${query}${theme.accent("▏")}` : theme.muted(placeholder)
            lines.push(`${theme.accent(">")} ${qDisplay}`)
        }

        lines.push(theme.muted("─".repeat(Math.min(width, 96))))

        if (items.length === 0) {
            lines.push(theme.muted("  (no matching items)"))
            for (let i = 1; i < Math.min(pageSize, 4); i++) lines.push("")
        } else {
            const end = Math.min(items.length, scrollOffset + pageSize)
            for (let i = scrollOffset; i < end; i++) {
                const isSel = i === selectedIdx
                const rawRow = options.renderItem(items[i], isSel, width)
                lines.push(clampLine(rawRow, width))
            }
            const shown = end - scrollOffset
            if (items.length > pageSize) {
                const pct = Math.round(((selectedIdx + 1) / items.length) * 100)
                lines.push(
                    theme.muted(
                        `  ${scrollOffset > 0 ? "▲" : " "} ${selectedIdx + 1}/${items.length} (${pct}%) ${end < items.length ? "▼" : " "}`,
                    ),
                )
            } else if (shown < Math.min(pageSize, 4)) {
                for (let i = shown; i < Math.min(pageSize, 4); i++) lines.push("")
            }
        }

        lines.push(theme.muted("─".repeat(Math.min(width, 96))))

        if (options.renderFooter) {
            const footer = options.renderFooter(items[selectedIdx], width)
            const footerLines = Array.isArray(footer) ? footer : [footer]
            for (const fl of footerLines) {
                lines.push(clampLine(fl, width))
            }
        }

        if (statusMessage) {
            lines.push(clampLine(theme.warn(statusMessage), width))
        }
        lines.push(clampLine(theme.muted(options.helpLine), width))

        clearInlineFrame()
        stdout.write(lines.map((l) => `\x1b[2K${l}`).join("\n") + "\n")
        renderedLines = lines.length
    }

    const render = () => {
        if (fullScreen.isActive()) {
            renderFullScreen()
        } else {
            renderInline()
        }
    }

    return new Promise<T | null>((resolve) => {
        const wasRaw = stdin.isRaw
        const unsubResize = fullScreen.isActive() ? fullScreen.onResize(render) : () => {}

        const cleanup = () => {
            unsubResize()
            stdin.off("data", onData)
            clearInlineFrame()
            if (!fullScreen.isActive()) stdout.write("\x1b[?25h")
            try {
                stdin.setRawMode(Boolean(wasRaw))
            } catch {
                // ignore
            }
            stdin.pause()
        }

        const finish = (val: T | null) => {
            cleanup()
            resolve(val)
        }

        const refreshList = (preserveItem?: T) => {
            items = options.getItems(query, getCurrentTab())
            if (preserveItem) {
                const idx = items.indexOf(preserveItem)
                selectedIdx = idx >= 0 ? idx : Math.min(selectedIdx, Math.max(0, items.length - 1))
            } else {
                selectedIdx = 0
                scrollOffset = 0
            }
        }

        const handleKey = async (key: KeyEvent) => {
            if (busy) return

            if (key.name === "escape" || (key.ctrl && key.name === "c")) {
                finish(null)
                return
            }

            if (key.name === "enter") {
                finish(items[selectedIdx] ?? null)
                return
            }

            if (key.name === "up" || (key.ctrl && key.name === "k") || key.name === "wheelup") {
                if (items.length > 0) {
                    const step = key.name === "wheelup" ? 3 : 1
                    selectedIdx =
                        key.name === "wheelup"
                            ? Math.max(0, selectedIdx - step)
                            : selectedIdx > 0
                              ? selectedIdx - 1
                              : items.length - 1
                }
                statusMessage = ""
                render()
                return
            }

            if (key.name === "down" || (key.ctrl && key.name === "j") || key.name === "wheeldown") {
                if (items.length > 0) {
                    const step = key.name === "wheeldown" ? 3 : 1
                    selectedIdx =
                        key.name === "wheeldown"
                            ? Math.min(items.length - 1, selectedIdx + step)
                            : selectedIdx < items.length - 1
                              ? selectedIdx + 1
                              : 0
                }
                statusMessage = ""
                render()
                return
            }

            if (key.name === "pageup") {
                selectedIdx = Math.max(0, selectedIdx - computePageSize(2))
                render()
                return
            }

            if (key.name === "pagedown") {
                selectedIdx = Math.min(
                    Math.max(0, items.length - 1),
                    selectedIdx + computePageSize(2),
                )
                render()
                return
            }

            if (key.name === "home") {
                selectedIdx = 0
                render()
                return
            }

            if (key.name === "end") {
                selectedIdx = Math.max(0, items.length - 1)
                render()
                return
            }

            if (key.name === "tab" && options.tabs && options.tabs.length > 1) {
                tabIdx = key.shift
                    ? (tabIdx - 1 + options.tabs.length) % options.tabs.length
                    : (tabIdx + 1) % options.tabs.length
                statusMessage = ""
                refreshList()
                render()
                return
            }

            if (options.onAction && (key.ctrl || key.name === "delete" || !options.searchable)) {
                busy = true
                try {
                    const currentItem = items[selectedIdx]
                    const actionRes = await options.onAction(key, currentItem, {
                        query,
                        tab: getCurrentTab(),
                        setStatus: (msg: string) => {
                            statusMessage = msg
                            render()
                        },
                    })
                    if (actionRes) {
                        if (actionRes.statusMessage !== undefined) {
                            statusMessage = actionRes.statusMessage
                        }
                        if (actionRes.done) {
                            finish(actionRes.returnValue ?? null)
                            return
                        }
                        if (actionRes.refreshItems) {
                            refreshList(currentItem)
                        }
                        render()
                        return
                    }
                } finally {
                    busy = false
                }
            }

            if (options.searchable) {
                if (key.name === "backspace") {
                    if (query.length > 0) {
                        query = query.slice(0, -1)
                        statusMessage = ""
                        refreshList()
                        render()
                    }
                    return
                }
                if (key.ctrl && key.name === "u") {
                    if (query.length > 0) {
                        query = ""
                        statusMessage = ""
                        refreshList()
                        render()
                    }
                    return
                }
                if (key.name === "char" && !key.ctrl) {
                    query += key.text
                    statusMessage = ""
                    refreshList()
                    render()
                    return
                }
            }
        }

        const onData = (chunk: Buffer) => {
            const keys = parseKeyChunk(chunk)
            void (async () => {
                for (const key of keys) {
                    await handleKey(key)
                }
            })()
        }

        if (!fullScreen.isActive()) stdout.write("\x1b[?25l")
        stdin.setRawMode(true)
        stdin.resume()
        stdin.on("data", onData)
        render()
    })
}
