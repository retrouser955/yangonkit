import { CompilerPlugin, CompilerPluginRuntime, Logger, MaybeFalsey, PluginTransformParameters, TransformedResult } from "commandkit";
import { writeFile } from "node:fs/promises";
import path from "node:path";

export interface YangonKitOptions {
    /**
     * Convert Discord variable names to snake_case
     * Example: function playMedia -> /play_media
     */
    convertToSnake?: boolean
}

const HIERARCHICAL_DIRECTORY = /^(\[[^[\]]+\]|\{[^{}]+\})$/;

export class YangonKit extends CompilerPlugin<YangonKitOptions> {
    public readonly name = "com.retrouser955.commadkit.yangonkit";

    async activate(ctx: CompilerPluginRuntime): Promise<void> {
        Logger.info("YangonKit Activated");
        ctx.registerTemplate("command", async (args) => {
            const namePlain = args.splice(0, 1)[0];
            if (!namePlain) throw new Error("name is required.")

            const nameArr = namePlain.split("/");

            const name = nameArr[nameArr.length - 1];

            const description = args.join(" ")
            const template = `
            import { ChatInputCommandContext } from "commandkit";
                
            $: SlashCommand("${description.trim() ?? "A Slash Command"}")
            export default function ${name}({ interaction }: ChatInputCommandContext) {  
                interaction.reply("Hello from ${name}");
            }
            `.trim();

            await writeFile(path.join(process.cwd(), "src", "app", "commands", namePlain + ".ts"), template);
        })
    }

    async deactivate(ctx: CompilerPluginRuntime): Promise<void> {
        ctx.unregisterTemplate("command");
        Logger.info("YangonKit going out!");
    }

    async transform(params: PluginTransformParameters): Promise<MaybeFalsey<TransformedResult>> {
        const { code, id } = params;

        // no transformation on non command files
        const pathSegments = id.split(path.sep);
        if (!pathSegments.includes("commands")) return;
        Logger.info(`[YANGON KIT]: Generating code for: ${id}`);

        // Loaded lazily so importing the runtime plugin does not pull in ts-morph.
        const { Project } = await import("ts-morph");
        const { analyzeCommandFile, processCommandFile } = await import("./Generators");

        const project = new Project({
            skipAddingFilesFromTsConfig: true,
            useInMemoryFileSystem: true
        })

        const source = project.createSourceFile(id, code, {
            overwrite: true
        });

        const ir = analyzeCommandFile(source);

        // if there are no labels, just ignore the file.
        if (!ir) {
            Logger.info("No labels found for file.");
            return;
        }

        const hasSubcommands = ir.subcommands.length > 0 || ir.groups.length > 0;

        if (hasSubcommands) {
            const directorySegments = pathSegments.slice(0, -1);
            const insideHierarchy = directorySegments.some((segment) => HIERARCHICAL_DIRECTORY.test(segment));

            if (insideHierarchy || /\.subcommand\.[^./\\]+$/.test(path.basename(id))) {
                throw new Error(
                    "$: SubCommand() and $: SubCommandGroup() are only supported in flat command files " +
                    "(src/app/commands/<command>.ts), not inside [command]/ or {group}/ directories.",
                );
            }
        }

        const result = processCommandFile(source, ir, this.options, path.parse(id).name);

        Logger.info(`[YANGON KIT]: Finished code for: ${id}`);

        if (result) return {
            code: result
        }
    }
}
