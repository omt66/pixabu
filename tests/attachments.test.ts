import { afterEach, describe, expect, test } from "bun:test"
import * as fs from "fs/promises"
import * as os from "os"
import * as path from "path"
import { extractAttachmentMentions, resolveAttachments } from "../src/core/attachments"

const tempDirs: string[] = []

afterEach(async () => {
    while (tempDirs.length > 0) {
        await fs.rm(tempDirs.pop()!, { recursive: true, force: true }).catch(() => {})
    }
})

describe("@file and @clipboard attachments", () => {
    test("ignores emails while extracting @file, quoted paths, and @clipboard", () => {
        const mentions = extractAttachmentMentions(
            'Send mail to user@example.com and check @src/app.ts @"my notes.md" and @clipboard',
        )
        expect(mentions.map((m) => m.target)).toEqual(["src/app.ts", "my notes.md", "clipboard"])
    })

    test("attaches text files and clipboard, skips binary, warns on missing paths", async () => {
        const dir = await fs.mkdtemp(path.join(os.tmpdir(), "pixai-att-"))
        tempDirs.push(dir)

        await fs.writeFile(path.join(dir, "sample.ts"), "export const x = 42\n", "utf8")
        await fs.writeFile(path.join(dir, "my notes.txt"), "hello spaces", "utf8")
        await fs.writeFile(path.join(dir, "bin.dat"), Buffer.from([0x00, 0x01, 0x02, 0x03]))

        const res = await resolveAttachments(
            'Review @sample.ts @"my notes.txt" @bin.dat @missing.ts @decorator @clipboard',
            {
                cwd: dir,
                readClipboardFn: async () => "copied stack trace",
            },
        )

        expect(res.attachments).toHaveLength(3)
        expect(res.attachments.map((a) => a.label)).toEqual(["sample.ts", "my notes.txt", "clipboard"])
        expect(res.promptWithContext).toContain("export const x = 42")
        expect(res.promptWithContext).toContain("hello spaces")
        expect(res.promptWithContext).toContain("copied stack trace")
        // Binary & explicit missing path warn, plain @decorator does not warn
        expect(res.warnings.some((w) => w.includes("bin.dat"))).toBe(true)
        expect(res.warnings.some((w) => w.includes("missing.ts"))).toBe(true)
        expect(res.warnings.some((w) => w.includes("decorator"))).toBe(false)
    })
})
