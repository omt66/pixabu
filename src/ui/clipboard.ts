export async function readClipboard(): Promise<string> {
    if (process.platform === "win32") {
        const proc = Bun.spawn(
            ["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", "Get-Clipboard -Raw"],
            { stdout: "pipe", stderr: "pipe" },
        )
        const text = await new Response(proc.stdout).text()
        const exitCode = await proc.exited
        if (exitCode !== 0) {
            throw new Error("Unable to read Windows clipboard")
        }
        return text.replace(/\r\n/g, "\n").trimEnd()
    }

    if (process.platform === "darwin") {
        const proc = Bun.spawn(["pbpaste"], { stdout: "pipe", stderr: "pipe" })
        const text = await new Response(proc.stdout).text()
        const exitCode = await proc.exited
        if (exitCode !== 0) throw new Error("Unable to read macOS clipboard (pbpaste)")
        return text
    }

    // Linux / WSL fallback chain
    const candidates: string[][] = [
        ["wl-paste", "--no-newline"],
        ["xclip", "-selection", "clipboard", "-o"],
        ["xsel", "--clipboard", "--output"],
    ]
    for (const cmd of candidates) {
        try {
            const proc = Bun.spawn(cmd, { stdout: "pipe", stderr: "pipe" })
            const text = await new Response(proc.stdout).text()
            const exitCode = await proc.exited
            if (exitCode === 0) return text
        } catch {
            // Try next clipboard utility
        }
    }
    throw new Error("No clipboard utility found (tried wl-paste, xclip, xsel)")
}

export async function writeClipboard(text: string): Promise<void> {
    if (process.platform === "win32") {
        const proc = Bun.spawn(
            [
                "powershell.exe",
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                "[Console]::InputEncoding = [System.Text.Encoding]::UTF8; $input | Out-String | Set-Clipboard",
            ],
            {
                stdin: new Blob([text]),
                stdout: "pipe",
                stderr: "pipe",
            },
        )
        const exitCode = await proc.exited
        if (exitCode !== 0) {
            // Fallback to clip.exe
            const clip = Bun.spawn(["clip.exe"], { stdin: new Blob([text]), stdout: "pipe", stderr: "pipe" })
            const clipExit = await clip.exited
            if (clipExit !== 0) throw new Error("Unable to write to Windows clipboard")
        }
        return
    }

    if (process.platform === "darwin") {
        const proc = Bun.spawn(["pbcopy"], { stdin: new Blob([text]), stdout: "pipe", stderr: "pipe" })
        const exitCode = await proc.exited
        if (exitCode !== 0) throw new Error("Unable to write to macOS clipboard (pbcopy)")
        return
    }

    const candidates: string[][] = [
        ["wl-copy"],
        ["xclip", "-selection", "clipboard"],
        ["xsel", "--clipboard", "--input"],
    ]
    for (const cmd of candidates) {
        try {
            const proc = Bun.spawn(cmd, { stdin: new Blob([text]), stdout: "pipe", stderr: "pipe" })
            const exitCode = await proc.exited
            if (exitCode === 0) return
        } catch {
            // Try next utility
        }
    }
    throw new Error("No clipboard utility found (tried wl-copy, xclip, xsel)")
}
