import { describe, expect, it, vi } from "vitest";
import { ApplicationCommandOptionType, Collection } from "discord.js";
import { Logger } from "commandkit";
import {
    collectSubcommandRoutes,
    YangonKitRuntime,
} from "../src/Classes/YangonKitRuntime";
import { YangonKit, yangonKit } from "../src";

function makeCommand(options: unknown[] | undefined, overrides: Record<string, unknown> = {}) {
    return {
        command: { id: "say", name: "say" },
        metadata: {},
        data: {
            chatInput: () => undefined,
            command: { name: "say", options },
            ...overrides,
        },
    } as any;
}

function makeContext(index: unknown, commands: unknown[]) {
    return {
        commandkit: {
            commandHandler: {
                runtimeRouteIndex: index,
                getRuntimeCommandsArray: () => commands,
            },
        },
    } as any;
}

describe("collectSubcommandRoutes()", () => {
    it("collects direct subcommands and grouped subcommands", () => {
        const routes = collectSubcommandRoutes("say", [
            { type: ApplicationCommandOptionType.Subcommand, name: "quiet" },
            {
                type: ApplicationCommandOptionType.SubcommandGroup,
                name: "notifications",
                options: [
                    { type: ApplicationCommandOptionType.Subcommand, name: "enable" },
                    { type: ApplicationCommandOptionType.Subcommand, name: "disable" },
                ],
            },
            { type: ApplicationCommandOptionType.String, name: "ignored" },
        ]);

        expect(routes).toEqual([
            "say.quiet",
            "say.notifications.enable",
            "say.notifications.disable",
        ]);
    });

    it("handles commands without options", () => {
        expect(collectSubcommandRoutes("say", undefined)).toEqual([]);
    });
});

describe("YangonKitRuntime", () => {
    it("adds runtime route aliases for subcommands", async () => {
        const runtime = new YangonKitRuntime({});
        const index = new Collection<string, unknown>();
        const command = makeCommand([
            { type: ApplicationCommandOptionType.Subcommand, name: "quiet", options: [] },
            {
                type: ApplicationCommandOptionType.SubcommandGroup,
                name: "notifications",
                options: [
                    { type: ApplicationCommandOptionType.Subcommand, name: "enable", options: [] },
                ],
            },
        ]);

        await runtime.onAfterCommandsLoad(makeContext(index, [command]));

        expect(Array.from(index.keys())).toEqual([
            "say.quiet",
            "say.notifications.enable",
        ]);
        expect(index.get("say.quiet")).toBe(command);
    });

    it("does not overwrite an existing route", async () => {
        const runtime = new YangonKitRuntime({});
        const existing = { existing: true };
        const index = new Collection<string, unknown>([["say.quiet", existing]]);
        const command = makeCommand([
            { type: ApplicationCommandOptionType.Subcommand, name: "quiet" },
            { type: ApplicationCommandOptionType.Subcommand, name: "loud" },
        ]);

        await runtime.onAfterCommandsLoad(makeContext(index, [command]));

        expect(index.get("say.quiet")).toBe(existing);
        expect(index.get("say.loud")).toBe(command);
    });

    it("skips commands without executable handlers", async () => {
        const runtime = new YangonKitRuntime({});
        const index = new Collection<string, unknown>();
        const command = makeCommand(
            [{ type: ApplicationCommandOptionType.Subcommand, name: "quiet" }],
            { chatInput: undefined, autocomplete: undefined },
        );

        await runtime.onAfterCommandsLoad(makeContext(index, [command]));

        expect(index.size).toBe(0);
    });

    it("does not throw when the runtime route index is unavailable", async () => {
        const runtime = new YangonKitRuntime({});
        const errorSpy = vi.spyOn(Logger, "error").mockImplementation(() => { });

        try {
            await expect(
                runtime.onAfterCommandsLoad({
                    commandkit: {
                        commandHandler: {},
                    },
                } as any),
            ).resolves.toBeUndefined();

            expect(errorSpy).toHaveBeenCalledWith(
                expect.stringContaining("runtime route index"),
            );
        } finally {
            errorSpy.mockRestore();
        }
    });
});

describe("yangonKit()", () => {
    it("returns the runtime plugin and the compiler plugin", () => {
        const plugins = yangonKit();

        expect(plugins).toHaveLength(2);
        expect(plugins[0]).toBeInstanceOf(YangonKitRuntime);
        expect(plugins[1]).toBeInstanceOf(YangonKit);
    });
});
