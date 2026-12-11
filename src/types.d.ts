import type { AutocompleteCommandContext, CommandData } from "commandkit";
import type {
    ApplicationCommandOptionType,
    CommandInteractionOptionResolver,
    RESTPostAPIChatInputApplicationCommandsJSONBody,
} from "discord.js";

type ParamType = Exclude<
    ApplicationCommandOptionType,
    ApplicationCommandOptionType.Subcommand | ApplicationCommandOptionType.SubcommandGroup
>;

type ParamReturnType = {
    [ApplicationCommandOptionType.Attachment]: NonNullable<ReturnType<CommandInteractionOptionResolver['getAttachment']>>;
    [ApplicationCommandOptionType.Boolean]: NonNullable<ReturnType<CommandInteractionOptionResolver['getBoolean']>>;
    [ApplicationCommandOptionType.Channel]: NonNullable<ReturnType<CommandInteractionOptionResolver['getChannel']>>;
    [ApplicationCommandOptionType.Integer]: NonNullable<ReturnType<CommandInteractionOptionResolver['getInteger']>>;
    [ApplicationCommandOptionType.Mentionable]: NonNullable<ReturnType<CommandInteractionOptionResolver['getMentionable']>>;
    [ApplicationCommandOptionType.Number]: NonNullable<ReturnType<CommandInteractionOptionResolver['getNumber']>>;
    [ApplicationCommandOptionType.Role]: NonNullable<ReturnType<CommandInteractionOptionResolver['getRole']>>;
    [ApplicationCommandOptionType.String]: NonNullable<ReturnType<CommandInteractionOptionResolver['getString']>>;
    [ApplicationCommandOptionType.User]: NonNullable<ReturnType<CommandInteractionOptionResolver['getUser']>>;
}

type ExtractArrayType<T> = T extends Array<infer R> ? R : never;

type KitOptions = ExtractArrayType<RESTPostAPIChatInputApplicationCommandsJSONBody['options']>

type KitOptionsParsed<T extends ParamType> = Omit<Extract<KitOptions, {
    type: T
}>, "type" | "name" | "required" | "autocomplete">

type MaybePromise<T> = T | Promise<T>;

type KitCommandData = Omit<CommandData, "description" | "options" | "name">;
type KitAutoCompleteReturnType = { name: string, value: string }[];
type KitAutoCompleteHandler = (query: AutocompleteCommandContext) => MaybePromise<KitAutoCompleteReturnType | void>;

type ParamOptions<T extends ParamType> =
    KitOptionsParsed<T> &
    (T extends ApplicationCommandOptionType.String
        ? { autocomplete?: KitAutoCompleteHandler }
        : {});

type SubCommandData = KitCommandData & {
    /**
     * The name of the $: SubCommandGroup() this subcommand belongs to.
     */
    group?: string;
};

declare global {
    function $param<
        T extends ParamType,
        R extends boolean = false
    >(
        type: T,
        options: ParamOptions<T> & { required?: R }
    ): R extends true ?
        ParamReturnType[T] :
        ParamReturnType[T] | undefined;

    function SlashCommand(description: string, options?: KitCommandData): void;

    function SubCommand(description: string, options?: SubCommandData): void;

    function SubCommandGroup(name: string, description: string, options?: KitCommandData): void;
}
