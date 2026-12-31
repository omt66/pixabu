#!/usr/bin/env bun
import pkg from "../package.json"
import { runOneShot } from "./core/oneshot"
import { PixRepl } from "./core/repl"
import { buildCliHelpBanner } from "./ui/mascot"
import { theme } from "./ui/theme"

export interface ParsedCliArgs {
    model?: string
    system?: string
    raw: boolean
    noStream: boolean
    startNew: boolean
    openSettings: boolean
    openModels: boolean
    openChats: boolean
    showHelp: boolean
    showVersion: boolean
    promptParts: string[]
}

export function parseCliArgs(argv: string[]): ParsedCliArgs {
    const out: ParsedCliArgs = {
        raw: false,
        noStream: false,
        startNew: false,
        openSettings: false,
        openModels: false,
        openChats: false,
        showHelp: false,
        showVersion: false,
        promptParts: [],
    }

    let afterDoubleDash = false
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i]
        if (afterDoubleDash) {
            out.promptParts.push(arg)
            continue
        }
        if (arg === "--") {
            afterDoubleDash = true
            continue
        }
        if (arg === "-h" || arg === "--help") {
            out.showHelp = true
        } else if (arg === "-v" || arg === "--version") {
            out.showVersion = true
        } else if (arg === "-m" || arg === "--model") {
            const val = argv[++i]
            if (val) out.model = val
        } else if (arg.startsWith("--model=")) {
            out.model = arg.slice("--model=".length)
        } else if (arg === "-s" || arg === "--system") {
            const val = argv[++i]
            if (val) out.system = val
        } else if (arg.startsWith("--system=")) {
            out.system = arg.slice("--system=".length)
        } else if (arg === "--raw") {
            out.raw = true
        } else if (arg === "--no-stream") {
            out.noStream = true
        } else if (arg === "--new") {
            out.startNew = true
        } else if (arg === "--settings" || arg === "--config") {
            out.openSettings = true
        } else if (arg === "--models") {
            out.openModels = true
        } else if (arg === "--chats" || arg === "--history") {
            out.openChats = true
        } else {
            out.promptParts.push(arg)
        }
    }

    return out
}

function printCliHelp(): void {
    for (const line of buildCliHelpBanner(pkg.version)) {
        console.log(line)
    }
    console.log("")
    console.log(theme.bold("Usage:"))
    console.log("  pixieai                          Start interactive chat (resumes latest session)")
    console.log('  pixieai "your prompt"            Run a one-shot prompt and exit')
    console.log('  cat app.log | pixieai "explain"  Pipe stdin context into a prompt')
    console.log("")
    console.log(theme.bold("Options:"))
    console.log("  -m, --model <id>     Override OpenRouter model for this run")
    console.log("  -s, --system <text>  Override system prompt for this run")
    console.log("  --new                Start a fresh chat session on launch")
    console.log("  --chats, --history   Open the interactive chat history picker on launch")
    console.log("  --models             Open the interactive OpenRouter model picker on launch")
    console.log("  --settings, --config Open the interactive settings menu on launch")
    console.log("  --raw                Plain output without Markdown/usage formatting (for piping)")
    console.log("  --no-stream          Wait for full completion instead of streaming tokens")
    console.log("  -v, --version        Show version")
    console.log("  -h, --help           Show this help")
    console.log("")
    console.log(theme.bold("Environment:"))
    console.log("  OPENROUTER_API_KEY   Override saved OpenRouter API key")
    console.log("  PIXIE_MODEL          Override saved default model")
    console.log("  PIXIE_CONFIG_DIR     Override config/database directory (~/.config/pixie)")
}

async function readPipedStdin(): Promise<string> {
    if (process.stdin.isTTY) return ""
    const chunks: Buffer[] = []
    for await (const chunk of process.stdin) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
    }
    return Buffer.concat(chunks).toString("utf8")
}

async function main(): Promise<void> {
    const args = parseCliArgs(process.argv.slice(2))

    if (args.showHelp) {
        printCliHelp()
        return
    }

    if (args.showVersion) {
        console.log(`pixieai v${pkg.version} (Bun ${Bun.version})`)
        return
    }

    const pipedStdin = await readPipedStdin()
    const prompt = args.promptParts.join(" ").trim()

    if (prompt || pipedStdin.trim()) {
        const exitCode = await runOneShot({
            prompt,
            stdinText: pipedStdin,
            modelOverride: args.model,
            systemOverride: args.system,
            raw: args.raw,
            noStream: args.noStream,
        })
        process.exit(exitCode)
    }

    const repl = new PixRepl({
        modelOverride: args.model,
        systemOverride: args.system,
        noStream: args.noStream,
        startNew: args.startNew,
        openSettings: args.openSettings,
        openModels: args.openModels,
        openChats: args.openChats,
    })

    await repl.start()
}

if (import.meta.main) {
    main().catch((err) => {
        console.error(theme.error(err instanceof Error ? err.message : String(err)))
        process.exit(1)
    })
}
