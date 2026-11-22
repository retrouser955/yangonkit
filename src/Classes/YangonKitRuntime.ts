import { Logger, RuntimePlugin } from "commandkit";
import type { CommandKitPluginRuntime, LoadedCommand } from "commandkit";
import { ApplicationCommandOptionType } from "discord.js";

interface CommandOptionJson {
    type: number;
    name: string;
    options?: CommandOptionJson[];
}

interface CommandJson {
    name?: string;
    options?: CommandOptionJson[];
}

interface RuntimeRouteIndex {
    has(route: string): boolean;
    set(route: string, command: LoadedCommand): unknown;
}

interface CommandHandlerLike {
    runtimeRouteIndex?: RuntimeRouteIndex;
    getRuntimeCommandsArray?: () => LoadedCommand[];
    getCommandsArray: () => LoadedCommand[];
}

let warnedAboutCompatibility = false;

/**
 * Runtime half of YangonKit.
 *
 * CommandKit resolves slash interactions by building a route key from the
 * command name and the selected subcommand/group. A flat command file is only
 * indexed under its command name, so `/say quiet` would never reach the
 * generated dispatcher without an additional route entry.
 */
export class YangonKitRuntime extends RuntimePlugin {
    public readonly name = "com.retrouser955.commadkit.yangonkit.runtime";

    constructor(options: Record<string, unknown> = {}) {
        super(options);
    }

    async activate(): Promise<void> {
        (globalThis as Record<symbol, unknown>)[Symbol.for("yangonkit.runtime.installed")] = true;
    }

    async deactivate(): Promise<void> {
        delete (globalThis as Record<symbol, unknown>)[Symbol.for("yangonkit.runtime.installed")];
    }

    async onAfterCommandsLoad(ctx: CommandKitPluginRuntime): Promise<void> {
        const handler = ctx.commandkit.commandHandler as unknown as CommandHandlerLike;
        const index = handler.runtimeRouteIndex;

        if (!index || typeof index.has !== "function" || typeof index.set !== "function") {
            if (!warnedAboutCompatibility) {
                warnedAboutCompatibility = true;
                Logger.error(
                    "[yangonkit] CommandKit does not expose a runtime route index. " +
                    "Subcommand routing is disabled; please update CommandKit.",
                );
            }
            return;
        }

        const commands = typeof handler.getRuntimeCommandsArray === "function"
            ? handler.getRuntimeCommandsArray()
            : handler.getCommandsArray();

        const visited = new Set<LoadedCommand>();

        for (const command of commands) {
            if (visited.has(command)) continue;
            visited.add(command);

            if (!command.data?.chatInput && !command.data?.autocomplete) continue;

            const json = command.data.command as CommandJson | undefined;
            if (!json?.name) continue;

            for (const route of collectSubcommandRoutes(json.name, json.options)) {
                if (!index.has(route)) {
                    index.set(route, command);
                }
            }
        }
    }
}

/**
 * Collects the executable route keys for a command's subcommands and groups.
 * Exported for testing.
 */
export function collectSubcommandRoutes(
    commandName: string,
    options: CommandOptionJson[] | undefined,
    routes: string[] = [],
): string[] {
    for (const option of options ?? []) {
        if (option.type === ApplicationCommandOptionType.Subcommand) {
            routes.push(`${commandName}.${option.name}`);
            continue;
        }

        if (option.type === ApplicationCommandOptionType.SubcommandGroup) {
            for (const child of option.options ?? []) {
                if (child.type === ApplicationCommandOptionType.Subcommand) {
                    routes.push(`${commandName}.${option.name}.${child.name}`);
                }
            }
        }
    }

    return routes;
}
