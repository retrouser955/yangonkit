import { describe, expect, it } from "vitest";
import { YangonKit } from "../src/index";
import type { TransformedResult } from "commandkit";
import path from "node:path";

const yangonKit = new YangonKit({});

// @ts-expect-error mock compiler plugin for yangonkit
await yangonKit.activate({
    registerTemplate() { }
})

const COMPILER_TEST_CODE_NO_JSX = `
import type { ChatInputCommandContext } from "commandkit";

$: SlashCommand("Replies with a pong!")
export default function ping({ interaction }: ChatInputCommandContext) {
    interaction.reply("pong!");
}
`.trim();

const COMPILER_TEST_CODE_SNAKE_CONVERSION = `
import type { ChatInputCommandContext } from "commandkit";

$: SlashCommand("Play a media source")
export default function playMedia({ interaction }: ChatInputCommandContext) {
    const mediaSource = $param(ApplicationCommandOptionType.String, {
        description: "source",
        required: true
    });
    interaction.reply("Playing media");
}
`.trim();

const COMPILER_TEST_CODE_NO_JSX_OPTIONS = `
$: SlashCommand("Add two numbers")
export default function add({ interaction }: ChatInputCommandContext) {
    const first_number = $param(ApplicationCommandOptionType.Integer, {
        description: "First number",
        required: true
    });

    const second_number = $param(ApplicationCommandOptionType.Integer, {
        description: "Second number",
        required: true
    });

    const result = first_number + second_number;
    interaction.reply(\`Result: \${result}\`);
}
`.trim();

const COMPILER_TEST_CODE_JSX = `
import type { ChatInputCommandContext } from "commandkit";
import { Container, TextDisplay } from "commandkit";

$: SlashCommand("Replies with a pong test JSX!")
export default function ping({ interaction }: ChatInputCommandContext) {
    const container = (
        <Container accentColor={Colors.Blue}>
            <TextDisplay content="Welcome!" />
            <TextDisplay content="This is a test example!" />
        </Container>
    );
}
`.trim();

const COMPILER_TEST_CODE_SUBCOMMANDS = `
import type { ChatInputCommandContext } from "commandkit";
import { ApplicationCommandOptionType } from "discord.js";

$: SlashCommand("Say something")
export default function say({ interaction }: ChatInputCommandContext) {
    // shared entry
}

$: SubCommand("Say it quietly")
export function quiet({ interaction }: ChatInputCommandContext) {
    const message = $param(ApplicationCommandOptionType.String, {
        description: "What to say",
        required: true
    });

    interaction.reply(message);
}

$: SubCommand("Say it loudly")
export async function loud({ interaction }: ChatInputCommandContext) {
    const repeat = $param(ApplicationCommandOptionType.Integer, {
        description: "How many times"
    });

    interaction.reply("loud");
}
`.trim();

const COMPILER_TEST_CODE_SUBCOMMANDS_NO_ENTRY = `
$: SlashCommand("Say something quietly")

$: SubCommand("Whisper")
export function whisper({ interaction }: ChatInputCommandContext) {
    interaction.reply("...");
}
`.trim();

const COMPILER_TEST_CODE_GROUPS = `
import type { ChatInputCommandContext } from "commandkit";
import { ApplicationCommandOptionType } from "discord.js";

$: SlashCommand("Manage notifications")
export default function notifications({ interaction }: ChatInputCommandContext) {}

$: SubCommandGroup("channels", "Channel notification settings")

$: SubCommand("Enable notifications", { group: "channels" })
export function enable({ interaction }: ChatInputCommandContext) {
    const channel = $param(ApplicationCommandOptionType.Channel, {
        description: "Channel to enable"
    });

    interaction.reply("enabled");
}

$: SubCommand("Disable notifications", { group: "channels" })
export function disable({ interaction }: ChatInputCommandContext) {
    interaction.reply("disabled");
}
`.trim();

const transform = (kit: YangonKit, code: string, id: string) =>
    kit.transform({ code, id });

const codeOf = (result: unknown) => (result as TransformedResult).code ?? "";

describe("YangonKit.transform()", () => {
    it("should transform a SlashCommand macro", async () => {
        const result = await transform(yangonKit, COMPILER_TEST_CODE_NO_JSX, path.join("commands", "ping.ts"));

        expect(result).toBeDefined();
        expect(result).not.toBe(false);
        expect(codeOf(result)).toContain("name: \"ping\"");
        expect(codeOf(result)).toContain("description: \"Replies with a pong!\"");
    });

    it("should perserve JSX and transform", async () => {
        const result = await transform(yangonKit, COMPILER_TEST_CODE_JSX, path.join("commands", "jsxtest.tsx"));

        expect(result).toBeDefined();
        expect(result).not.toBe(false);
        expect(codeOf(result)).toContain("name: \"ping\"");
        expect(codeOf(result)).toContain("description: \"Replies with a pong test JSX!\"");
    });

    it("should parse the option correctly", async () => {
        const result = await transform(yangonKit, COMPILER_TEST_CODE_NO_JSX_OPTIONS, path.join("commands", "options.ts"));

        expect(result).toBeDefined();
        expect(result).not.toBe(false);

        // main command test
        expect(codeOf(result)).toContain("name: \"add\"");
        expect(codeOf(result)).toContain("description: \"Add two numbers\"");

        // options test
        expect(codeOf(result)).toContain("name: \"first_number\"");
        expect(codeOf(result)).toContain("description: \"First number\"");
    });

    it("should convert the options to snake_case", async () => {
        const yangonSnake = new YangonKit({
            convertToSnake: true
        });

        // @ts-expect-error mock compiler plugin for yangonkit
        await yangonSnake.activate({
            registerTemplate() { }
        })

        const result = await transform(yangonSnake, COMPILER_TEST_CODE_SNAKE_CONVERSION, path.join("commands", "playmedia.ts"));

        expect(result).toBeDefined();
        expect(result).not.toBe(false);

        expect(codeOf(result)).toContain("play_media");
        expect(codeOf(result)).toContain("media_source");
    })

    it("should transform subcommands into one command with a dispatcher", async () => {
        const result = await transform(yangonKit, COMPILER_TEST_CODE_SUBCOMMANDS, path.join("commands", "say.ts"));
        const code = codeOf(result);

        expect(code).toContain("name: \"say\"");
        expect(code).toContain("description: \"Say something\"");
        expect(code).toContain("name: \"quiet\"");
        expect(code).toContain("description: \"Say it quietly\"");
        expect(code).toContain("name: \"loud\"");
        expect(code).toContain("type: ApplicationCommandOptionType.Subcommand");
        expect(code).toContain("getSubcommand(false)");
        expect(code).toContain("__yk_group === null && __yk_sub === \"quiet\"");
        expect(code).toContain("if (__yk_entry)");
        expect(code).toContain("if (__yk_result === false) return;");
        expect(code).toContain("getString(\"message\", true)");
        expect(code).toContain("getInteger(\"repeat\") ?? undefined");
        expect(code).not.toContain("$param(");
        expect(code).not.toContain("$: SubCommand");
    });

    it("should fall back to the file name when there is no entry function", async () => {
        const result = await transform(yangonKit, COMPILER_TEST_CODE_SUBCOMMANDS_NO_ENTRY, path.join("commands", "whisper.ts"));
        const code = codeOf(result);

        expect(code).toContain("name: \"whisper\"");
        expect(code).not.toContain("if (__yk_entry)");
    });

    it("should transform subcommand groups", async () => {
        const result = await transform(yangonKit, COMPILER_TEST_CODE_GROUPS, path.join("commands", "notifications.ts"));
        const code = codeOf(result);

        expect(code).toContain("name: \"notifications\"");
        expect(code).toContain("type: ApplicationCommandOptionType.SubcommandGroup");
        expect(code).toContain("getSubcommandGroup(false)");
        expect(code).toContain("__yk_group === \"channels\" && __yk_sub === \"enable\"");
        expect(code).toContain("__yk_group === \"channels\" && __yk_sub === \"disable\"");
        expect(code).toContain("getChannel(\"channel\") ?? undefined");
        expect(code).not.toContain("group: \"channels\"");
    });

    it("should convert subcommand and option names to snake_case", async () => {
        const kit = new YangonKit({ convertToSnake: true });

        // @ts-expect-error mock compiler plugin for yangonkit
        await kit.activate({ registerTemplate() { } });

        const code = `
$: SlashCommand("Play media")
export default function playMedia({ interaction }: ChatInputCommandContext) {}

$: SubCommand("Play a file")
export function playFile({ interaction }: ChatInputCommandContext) {
    const mediaSource = $param(ApplicationCommandOptionType.String, { description: "source" });
    const filePath = $param(ApplicationCommandOptionType.String, { description: "file" });
}
`.trim();

        const result = await transform(kit, code, path.join("commands", "playMedia.ts"));
        const output = codeOf(result);

        expect(output).toContain("name: \"play_media\"");
        expect(output).toContain("name: \"play_file\"");
        expect(output).toContain("name: \"media_source\"");
        expect(output).toContain("getString(\"file_path\") ?? undefined");
    });

    it("should reject $param Subcommand options", async () => {
        const code = `
$: SlashCommand("Nope")
export default function nope({ interaction }: ChatInputCommandContext) {
    const nested = $param(ApplicationCommandOptionType.Subcommand, { description: "nested" });
}
`.trim();

        await expect(transform(yangonKit, code, path.join("commands", "nope.ts")))
            .rejects.toThrow(/cannot declare "Subcommand" options/);
    });

    it("should reject subcommands outside flat command files", async () => {
        const code = `
$: SlashCommand("Nested")
export default function nested({ interaction }: ChatInputCommandContext) {}

$: SubCommand("Child")
export function child({ interaction }: ChatInputCommandContext) {}
`.trim();

        await expect(transform(yangonKit, code, path.join("commands", "[nested]", "command.ts")))
            .rejects.toThrow(/only supported in flat command files/);
    });

    it("should reject multiple SlashCommand macros", async () => {
        const code = `
$: SlashCommand("One")
export default function one({ interaction }: ChatInputCommandContext) {}

$: SlashCommand("Two")
export function two({ interaction }: ChatInputCommandContext) {}
`.trim();

        await expect(transform(yangonKit, code, path.join("commands", "one.ts")))
            .rejects.toThrow(/Multiple \$: SlashCommand/);
    });

    it("should reject SubCommand without SlashCommand", async () => {
        const code = `
$: SubCommand("Orphan")
export function orphan({ interaction }: ChatInputCommandContext) {}
`.trim();

        await expect(transform(yangonKit, code, path.join("commands", "orphan.ts")))
            .rejects.toThrow(/Missing \$: SlashCommand/);
    });

    it("should reject duplicate subcommand names", async () => {
        const code = `
$: SlashCommand("Duplicates")
export function duplicates({ interaction }: ChatInputCommandContext) {}

$: SubCommand("First")
export function same({ interaction }: ChatInputCommandContext) {}

$: SubCommand("Second")
export function same({ interaction }: ChatInputCommandContext) {}
`.trim();

        await expect(transform(yangonKit, code, path.join("commands", "duplicates.ts")))
            .rejects.toThrow(/Duplicate \$: SubCommand/);
    });

    it("should reject undeclared groups", async () => {
        const code = `
$: SlashCommand("Groups")
export function groups({ interaction }: ChatInputCommandContext) {}

$: SubCommand("Child", { group: "missing" })
export function child({ interaction }: ChatInputCommandContext) {}
`.trim();

        await expect(transform(yangonKit, code, path.join("commands", "groups.ts")))
            .rejects.toThrow(/undeclared group "missing"/);
    });

    it("should reject mixing grouped and ungrouped subcommands", async () => {
        const code = `
$: SlashCommand("Mixed")
export function mixed({ interaction }: ChatInputCommandContext) {}

$: SubCommandGroup("group", "A group")

$: SubCommand("Grouped", { group: "group" })
export function grouped({ interaction }: ChatInputCommandContext) {}

$: SubCommand("Loose")
export function loose({ interaction }: ChatInputCommandContext) {}
`.trim();

        await expect(transform(yangonKit, code, path.join("commands", "mixed.ts")))
            .rejects.toThrow(/must specify a group/);
    });

    it("should reject empty groups", async () => {
        const code = `
$: SlashCommand("Empty group")
export function emptygroup({ interaction }: ChatInputCommandContext) {}

$: SubCommandGroup("empty", "Nothing here")
`.trim();

        await expect(transform(yangonKit, code, path.join("commands", "emptygroup.ts")))
            .rejects.toThrow(/does not contain any subcommands/);
    });

    it("should reject group handlers", async () => {
        const code = `
$: SlashCommand("Group handler")
export function groupHandler({ interaction }: ChatInputCommandContext) {}

$: SubCommandGroup("group", "A group")
export function notAllowed({ interaction }: ChatInputCommandContext) {}
`.trim();

        await expect(transform(yangonKit, code, path.join("commands", "grouphandler.ts")))
            .rejects.toThrow(/does not accept a handler/);
    });

    it("should reject $param in the entry handler when subcommands exist", async () => {
        const code = `
$: SlashCommand("Entry params")
export function entry({ interaction }: ChatInputCommandContext) {
    const bad = $param(ApplicationCommandOptionType.String, { description: "bad" });
}

$: SubCommand("Child")
export function child({ interaction }: ChatInputCommandContext) {}
`.trim();

        await expect(transform(yangonKit, code, path.join("commands", "entryparams.ts")))
            .rejects.toThrow(/cannot be used in the \$: SlashCommand\(\) entry/);
    });

    it("should reject an entry-only command without a handler", async () => {
        const code = `
$: SlashCommand("No handler")
`.trim();

        await expect(transform(yangonKit, code, path.join("commands", "nohandler.ts")))
            .rejects.toThrow(/has no handler and no subcommands/);
    });

    it("should reject uppercase subcommand names without convertToSnake", async () => {
        const code = `
$: SlashCommand("Uppercase")
export function uppercase({ interaction }: ChatInputCommandContext) {}

$: SubCommand("Child")
export function childCommand({ interaction }: ChatInputCommandContext) {}
`.trim();

        await expect(transform(yangonKit, code, path.join("commands", "uppercase.ts")))
            .rejects.toThrow(/not a valid Discord name/);
    });

    it("should use the file name for an anonymous entry function", async () => {
        const code = `
$: SlashCommand("Anonymous")
export default function ({ interaction }: ChatInputCommandContext) {
    interaction.reply("hi");
}
`.trim();

        const result = await transform(yangonKit, code, path.join("commands", "anonymous.ts"));

        expect(codeOf(result)).toContain("name: \"anonymous\"");
        expect(codeOf(result)).toContain("chatInput");
    });

    it("should dispatch root autocomplete by focused option", async () => {
        const code = `
$: SlashCommand("Root autocomplete")
export default function rootac({ interaction }: ChatInputCommandContext) {
    const value = $param(ApplicationCommandOptionType.String, {
        description: "value",
        autocomplete: async () => []
    });
}
`.trim();

        const result = await transform(yangonKit, code, path.join("commands", "rootac.ts"));
        const output = codeOf(result);

        expect(output).toContain("getFocused(true).name");
        expect(output).toContain("__yk_focused === \"value\"");
        expect(output).not.toContain("getSubcommand(false)");
    });

    it("should dispatch autocomplete by subcommand and focused option", async () => {
        const code = `
$: SlashCommand("Autocomplete")
export function ac({ interaction }: ChatInputCommandContext) {}

$: SubCommand("First")
export function first({ interaction }: ChatInputCommandContext) {
    const first_value = $param(ApplicationCommandOptionType.String, {
        description: "first",
        autocomplete: async () => []
    });
}

$: SubCommand("Second")
export function second({ interaction }: ChatInputCommandContext) {
    const second_value = $param(ApplicationCommandOptionType.String, {
        description: "second",
        autocomplete: async () => []
    });
}
`.trim();

        const result = await transform(yangonKit, code, path.join("commands", "autocomplete.ts"));
        const output = codeOf(result);

        expect(output).toContain("getFocused(true).name");
        expect(output).toContain("__yk_sub === \"first\"");
        expect(output).toContain("__yk_sub === \"second\"");
        expect(output).toContain("autocomplete: true");
        expect(output).not.toContain("slice(4, -2)");
    });

    it("should respond with choices returned by an autocomplete handler", async () => {
        const code = `
$: SlashCommand("Root autocomplete")
export default function rootac({ interaction }: ChatInputCommandContext) {
    const value = $param(ApplicationCommandOptionType.String, {
        description: "value",
        autocomplete: async () => [
            { name: "one", value: "1" },
        ]
    });
}
`.trim();

        const result = await transform(yangonKit, code, path.join("commands", "rootac.ts"));
        const output = codeOf(result);

        expect(output).toContain("const __yk_choices = await __yk_auto_root_0(__yk_ctx)");
        expect(output).toContain("Array.isArray(__yk_choices)");
        expect(output).toContain("!__yk_ctx.interaction.responded");
        expect(output).toContain("await __yk_ctx.interaction.respond(__yk_choices)");
    });
});
