import { fullScreen } from "./screen"
import { buildCenteredDialogFrame } from "./terminal"
import { theme } from "./theme"

const FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"]

export class Spinner {
    private timer: ReturnType<typeof setInterval> | null = null
    private frameIdx = 0
    private startedAt = 0
    private label: string
    private active = false

    constructor(label: string) {
        this.label = label
    }

    start(): void {
        if (this.active || !process.stdout.isTTY) return
        this.active = true
        this.startedAt = Date.now()
        this.frameIdx = 0
        this.render()
        this.timer = setInterval(() => {
            this.frameIdx = (this.frameIdx + 1) % FRAMES.length
            this.render()
        }, 80)
    }

    update(label: string): void {
        this.label = label
        if (this.active) this.render()
    }

    private render(): void {
        const elapsed = ((Date.now() - this.startedAt) / 1000).toFixed(1)
        const frame = theme.accent(FRAMES[this.frameIdx])

        if (fullScreen.isActive()) {
            const dialog = buildCenteredDialogFrame(
                "Please wait",
                ["", `  ${frame}  ${this.label} ${theme.muted(`(${elapsed}s)`)}`, ""],
                "Fetching from OpenRouter...",
            )
            fullScreen.renderFrame(dialog.lines, null)
            return
        }

        process.stdout.write(`\r\x1b[2K${frame} ${theme.muted(`${this.label} (${elapsed}s)`)}`)
    }

    stop(): void {
        if (!this.active) return
        this.active = false
        if (this.timer) {
            clearInterval(this.timer)
            this.timer = null
        }
        if (!fullScreen.isActive()) {
            process.stdout.write("\r\x1b[2K")
        }
    }
}
