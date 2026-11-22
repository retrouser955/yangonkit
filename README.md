# YangonKit - CommandKit made simpler

YangonKit is a compiler plugin for CommandKit that introduces Svelte-like runes (icons) for your Discord bots. It also ships a small runtime plugin that teaches CommandKit how to route subcommands declared in a single command file.

# Getting started

## Installation

Create a [CommandKit bot](https://commandkit.js.org/docs/guide/getting-started/introduction) and install yangonkit:

```bash
npm install yangonkit
```

> [!IMPORTANT]
> `yangonKit()` includes a runtime plugin, so `yangonkit` must be a regular dependency. Do not install it with `--dev`.

## Configuration

Add YangonKit to your `commandkit.config.ts`:

```ts
import { defineConfig } from "commandkit/config";
import { yangonKit } from "yangonkit";

export default defineConfig({
    plugins: [
        yangonKit()
    ]
})
```

`yangonKit()` returns `[new YangonKitRuntime(), new YangonKit()]`. CommandKit flattens plugin arrays, so `plugins: [yangonKit()]` is all you need.

## Creating an icon-powered command

### What are icons?

Icons are compiler flags that yangonkit exposes. They tell yangonkit that a particular piece of code is related to the compiler. Icons are always prefixed with `$` and use the `$:` label (similar to Svelte's runes). They contain **no working code** — the compiler removes them.

Let us make a command. We will use a **say** command as an example as it makes great use of the `$param` icon.

```ts
import { ChatInputCommandContext } from "commandkit";
import { ApplicationCommandOptionType } from "discord.js";

$: SlashCommand("Say something")
export default function say({ interaction }: ChatInputCommandContext) {
    const message = $param(ApplicationCommandOptionType.String, {
        description: "What would you like to say?",
        required: true
    });

    interaction.reply(message);
}
```

When YangonKit compiles this code, it transforms it into:

```ts
import { ChatInputCommandContext } from "commandkit";
import { ApplicationCommandOptionType } from "discord.js";

export const command = {
    name: "say",
    description: "Say something",
    options: [
        {
            type: ApplicationCommandOptionType.String,
            name: "message",
            description: "What would you like to say?",
            required: true
        }
    ]
}

export function chatInput(__yk_ctx: ChatInputCommandContext) {
    const { interaction } = __yk_ctx;
    const message = interaction.options.getString("message", true);

    interaction.reply(message);
}
```

## Available icons

### `$: SlashCommand(description, options?)`

Creates a chat input (slash) command. The function immediately following this icon becomes the command handler.

**Parameters:**
- `description` (string, required): The command description shown in Discord
- `options` (object, optional): Additional command options (extends `CommandData` minus name, description, and options)

The command name is taken from the handler's function name. If the handler is omitted (only allowed when the file declares subcommands), the name is taken from the file name.

When the command has subcommands, the `SlashCommand` handler becomes the **entry point**: it runs before the selected subcommand handler. Return `false` from the entry to stop the subcommand from running. An empty entry is allowed.

### `$param(type, options)`

Declares a command option/parameter. Must be used inside a command handler body.

**Parameters:**
- `type` (`ApplicationCommandOptionType`): The option type
- `options` (object): Option configuration (name is inferred from the variable name)

*bonus: `$param` is completely type-safe!*

```ts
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
    interaction.reply(`Result: ${result}`);
}
```

> [!NOTE]
> `$param` cannot declare `Subcommand` or `SubcommandGroup` options. Use `$: SubCommand()` and `$: SubCommandGroup()` instead.

**Autocomplete:**

When using `ApplicationCommandOptionType.String` on **$param**, you can integrate autocomplete directly inside the declaration.

```ts
$: SlashCommand("Get information about pets")
export default async function pets({ interaction }: ChatInputCommandContext) {
    const pet = $param(ApplicationCommandOptionType.String, {
        description: "What pet to say",
        required: true,
        autocomplete: async (autocompleteContext) => {
            // handle your auto complete here
            return []; // use the return statement to let yangonkit handle sending to the Discord API or manually respond via autocompleteContext.interaction.respond()
        }
    })

    // do something with `pet`
}
```

> [!IMPORTANT]
> Under NO circumstances are variables declared outside the `autocomplete` scope usable. The autocomplete handler gets isolated at runtime and uses its own scope.

### `$: SubCommand(description, options?)`

Declares a subcommand in the same file as the `$: SlashCommand()`. Every subcommand needs a named handler function; its name becomes the subcommand name.

```ts
$: SlashCommand("Say something")
export default function say() {
    // optional shared entry; return false to stop the subcommand
}

$: SubCommand("Say it quietly")
export function quiet({ interaction }: ChatInputCommandContext) {
    const message = $param(ApplicationCommandOptionType.String, {
        description: "What to say",
        required: true
    });

    interaction.reply(`(whisper) ${message}`);
}

$: SubCommand("Say it loudly")
export function loud({ interaction }: ChatInputCommandContext) {
    const message = $param(ApplicationCommandOptionType.String, {
        description: "What to say",
        required: true
    });

    interaction.reply(`!!! ${message} !!!`);
}
```

Rules:

- A file can contain one `$: SlashCommand()` and any number of `$: SubCommand()` macros.
- Subcommands are only supported in flat files (`src/app/commands/<command>.ts`), not in `[command]/` or `{group}/` directories. Category directories such as `(general)/` are fine.
- Subcommand names must be valid Discord names. Enable `convertToSnake` or name your functions in lowercase.

### `$: SubCommandGroup(name, description, options?)`

Declares a subcommand group. Subcommands join a group by passing its name in the options argument.

```ts
$: SlashCommand("Manage notifications")
export default function notifications() {}

$: SubCommandGroup("channels", "Channel notification settings")

$: SubCommand("Enable notifications", { group: "channels" })
export function enable({ interaction }: ChatInputCommandContext) {
    const channel = $param(ApplicationCommandOptionType.Channel, {
        description: "Channel to enable"
    });

    interaction.reply(`Enabled for ${channel}`);
}

$: SubCommand("Disable notifications", { group: "channels" })
export function disable({ interaction }: ChatInputCommandContext) {
    interaction.reply("Disabled");
}
```

Rules:

- Every group needs at least one subcommand.
- If a file declares any `$: SubCommandGroup()`, every `$: SubCommand()` must specify a group.
- Groups cannot be nested (Discord limitation).

## Option Types

YangonKit supports these Discord.js `ApplicationCommandOptionType` options:

- `String` - Text input
- `Integer` - Whole number
- `Number` - Decimal number
- `Boolean` - True/false toggle
- `User` - Discord user
- `Role` - Discord role
- `Channel` - Discord channel
- `Mentionable` - User or role
- `Attachment` - File attachment

`Subcommand` and `SubcommandGroup` are not accepted by `$param`; use the icons above.

## Options

```ts
yangonKit({
    convertToSnake: true
})
```

- `convertToSnake` — converts function-derived command/subcommand names and `$param` option names from camelCase to snake_case. Example: `function playMedia` → `/play_media`. File-derived command names (used when the entry function is omitted) are kept as-is.

## File Structure

Place your icon-powered commands in the `src/app/commands/` directory:

```
src/
└── app/
    └── commands/
        ├── say.ts
        ├── ping.ts
        └── userinfo.ts
```

## How subcommands work

A command with subcommands is still one module. YangonKit compiles it into one `command` export, one `chatInput` dispatcher, and optionally one `autocomplete` dispatcher.

CommandKit resolves slash interactions by route key (`say.quiet`), and a flat command file is only indexed under `say`. The YangonKit runtime plugin adds the missing `say.quiet` routes at runtime. This keeps middleware, permission checks and analytics working, but:

- middleware and command metadata are shared by every subcommand in the file;
- per-subcommand permissions must be checked manually;
- `ctx.commandName` is the root command name (`say`), not the subcommand.

> [!WARNING]
> The runtime plugin relies on CommandKit's runtime route index. YangonKit supports `commandkit >=1.2.6 <2` and logs an error if the index is unavailable.

## Migrating to v2

- Install `yangonkit` as a regular dependency.
- `yangonKit()` now returns a tuple of two plugins. `plugins: [yangonKit()]` keeps working because CommandKit flattens plugin arrays.
- `$param` no longer accepts `Subcommand` / `SubcommandGroup`.
- Invalid Discord names (e.g. camelCase option names) now fail at compile time. Enable `convertToSnake` or rename them.

## Declaration

- LLM (Deepseek V4.1 Flash 1017) has been used to plan version 2 of this repository as well as write unit tests and documentation (particularly [AGENTS.md](./AGENTS.md)). We declare that all generated code has been properly reviewed and tested by either me (Retro) or any maintainer before being released into an NPM version.