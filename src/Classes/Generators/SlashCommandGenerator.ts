import { Logger } from "commandkit";
import type {
    CallExpression,
    FunctionDeclaration,
    Node,
    SourceFile,
    VariableDeclaration,
} from "ts-morph";
import { SyntaxKind, VariableDeclarationKind } from "ts-morph";
import { OPTION_TYPES_MAP } from "../../Constants";
import type { YangonKitOptions } from "../YangonKit";
import { camelToSnake } from "../Utils";
import type { CommandFileIR, GroupMacro, SubMacro } from "./Analyzer";

interface PreparedSubcommand {
    macro: SubMacro;
    name: string;
    group?: string;
    internalName: string;
    optionVars: string[];
}

interface AutocompleteEntry {
    handlerName: string;
    optionName: string;
    group?: string;
    sub?: string;
}

interface HandlerResult {
    optionVars: string[];
    autocompletes: AutocompleteEntry[];
}

interface RewriteConfig {
    internalName: string;
    exportAs?: string;
    collectOptions: boolean;
    namePrefix: string;
    autocompleteKey?: { group?: string; sub?: string };
}

type OptionEntry =
    | { kind: "subcommand"; subcommand: PreparedSubcommand }
    | { kind: "group"; group: GroupMacro; subcommands: PreparedSubcommand[] };

const NAME_PATTERN = /^[\p{L}\p{N}_-]{1,32}$/u;

export function processCommandFile(
    source: SourceFile,
    ir: CommandFileIR,
    kitOptions: YangonKitOptions,
    fileBaseName: string,
): string {
    const rootName = resolveRootName(ir, kitOptions, fileBaseName);
    assertDescription(ir.root.description, "$: SlashCommand()");

    const subcommands = prepareSubcommands(ir, kitOptions);
    const groups = prepareGroups(ir, subcommands);

    if (!subcommands.length && !ir.root.handler) {
        throw new Error(
            "$: SlashCommand() has no handler and no subcommands. " +
            "Add a function after it or declare at least one $: SubCommand().",
        );
    }

    if (!subcommands.length && groups.size) {
        throw new Error("A $: SubCommandGroup() requires at least one $: SubCommand().");
    }

    if (subcommands.length && ir.root.handler && containsParamMacro(ir.root.handler)) {
        throw new Error(
            "$param() cannot be used in the $: SlashCommand() entry when subcommands are present. " +
            "Declare options inside the relevant $: SubCommand().",
        );
    }

    const optionType = subcommands.length ? ensureOptionTypeImport(source) : undefined;
    const autocompletes: AutocompleteEntry[] = [];
    let rootOptionVars: string[] = [];

    if (!subcommands.length) {
        const result = rewriteHandler(
            source,
            ir.root.handler!,
            {
                internalName: "chatInput",
                exportAs: "chatInput",
                collectOptions: true,
                namePrefix: "root",
            },
            kitOptions,
        );

        rootOptionVars = result.optionVars;
        autocompletes.push(...result.autocompletes);
    } else {
        if (ir.root.handler) {
            rewriteHandler(
                source,
                ir.root.handler,
                {
                    internalName: "__yk_entry",
                    collectOptions: false,
                    namePrefix: "entry",
                },
                kitOptions,
            );
        }

        subcommands.forEach((subcommand, index) => {
            const result = rewriteHandler(
                source,
                subcommand.macro.handler,
                {
                    internalName: subcommand.internalName,
                    collectOptions: true,
                    namePrefix: `${index}`,
                    autocompleteKey: {
                        group: subcommand.group,
                        sub: subcommand.name,
                    },
                },
                kitOptions,
            );

            subcommand.optionVars = result.optionVars;
            autocompletes.push(...result.autocompletes);
        });
    }

    const optionEntries: OptionEntry[] = [];

    if (groups.size) {
        for (const group of ir.groups) {
            optionEntries.push({
                kind: "group",
                group,
                subcommands: subcommands.filter((subcommand) => subcommand.group === group.name),
            });
        }
    } else {
        for (const subcommand of subcommands) {
            optionEntries.push({ kind: "subcommand", subcommand });
        }
    }

    emitCommand(source, {
        rootName,
        description: ir.root.description,
        extras: ir.root.extras,
        optionEntries,
        rootOptionVars,
        optionType,
    });

    if (subcommands.length) {
        emitChatInput(source, subcommands, !!ir.root.handler);
        emitRuntimeWarning(source);
    }

    if (autocompletes.length) {
        emitAutocomplete(source, autocompletes);
    }

    for (const label of [
        ir.root.label,
        ...ir.subcommands.map((subcommand) => subcommand.label),
        ...ir.groups.map((group) => group.label),
    ]) {
        label.remove();
    }

    return source.getText();
}

function resolveRootName(ir: CommandFileIR, kitOptions: YangonKitOptions, fileBaseName: string): string {
    const handlerName = ir.root.handler?.getName();
    const rawName = handlerName ?? fileBaseName;
    const name = handlerName && kitOptions.convertToSnake ? camelToSnake(handlerName) : rawName;

    assertDiscordName(name, "$: SlashCommand()");
    return name;
}

function prepareSubcommands(ir: CommandFileIR, kitOptions: YangonKitOptions): PreparedSubcommand[] {
    const prepared: PreparedSubcommand[] = [];
    const seen = new Set<string>();

    ir.subcommands.forEach((macro, index) => {
        const rawName = macro.handler.getName();

        if (!rawName) {
            throw new Error(
                `$: SubCommand() at line ${macro.label.getStartLineNumber()} must have a named handler function.`,
            );
        }

        const name = kitOptions.convertToSnake ? camelToSnake(rawName) : rawName;
        assertDiscordName(name, `$: SubCommand() "${rawName}"`);
        assertDescription(macro.description, `$: SubCommand() "${name}"`);

        const key = `${macro.group ?? ""}\u0000${name}`;
        if (seen.has(key)) {
            throw new Error(
                `Duplicate $: SubCommand() name "${name}"` +
                (macro.group ? ` in group "${macro.group}"` : "") + ".",
            );
        }
        seen.add(key);

        prepared.push({
            macro,
            name,
            group: macro.group,
            internalName: `__yk_sub_${index}`,
            optionVars: [],
        });
    });

    return prepared;
}

function prepareGroups(ir: CommandFileIR, subcommands: PreparedSubcommand[]): Map<string, GroupMacro> {
    const groups = new Map<string, GroupMacro>();

    for (const group of ir.groups) {
        assertDiscordName(group.name, "$: SubCommandGroup()");
        assertDescription(group.description, `$: SubCommandGroup() "${group.name}"`);

        if (groups.has(group.name)) {
            throw new Error(`Duplicate $: SubCommandGroup() "${group.name}".`);
        }

        groups.set(group.name, group);
    }

    for (const subcommand of subcommands) {
        if (subcommand.group && !groups.has(subcommand.group)) {
            throw new Error(
                `$: SubCommand() "${subcommand.name}" references undeclared group "${subcommand.group}".`,
            );
        }
    }

    if (groups.size) {
        const ungrouped = subcommands.find((subcommand) => !subcommand.group);
        if (ungrouped) {
            throw new Error(
                `$: SubCommand() "${ungrouped.name}" must specify a group, because this command declares $: SubCommandGroup().`,
            );
        }

        for (const group of ir.groups) {
            if (!subcommands.some((subcommand) => subcommand.group === group.name)) {
                throw new Error(`$: SubCommandGroup() "${group.name}" does not contain any subcommands.`);
            }
        }
    } else {
        const grouped = subcommands.find((subcommand) => subcommand.group);
        if (grouped) {
            throw new Error(
                `$: SubCommand() "${grouped.name}" references group "${grouped.group}", but no $: SubCommandGroup() was declared.`,
            );
        }
    }

    return groups;
}

function rewriteHandler(
    source: SourceFile,
    handler: FunctionDeclaration,
    config: RewriteConfig,
    kitOptions: YangonKitOptions,
): HandlerResult {
    // Rename before removing `export default`: an anonymous default function
    // cannot be turned into a plain unnamed function declaration.
    if (handler.getName()) {
        handler.rename(config.internalName);
    } else {
        handler.set({ name: config.internalName });
    }

    handler.setIsDefaultExport(false);
    handler.setIsExported(!!config.exportAs);

    const contextName = `__yk_ctx_${config.namePrefix}`;
    handler.insertParameter(0, {
        name: contextName,
        type: "import('commandkit').ChatInputCommandContext",
    });

    const parameters = handler.getParameters().slice(1);
    if (parameters.length > 1) {
        throw new Error(`${describeHandler(handler)}: handlers may accept at most one parameter.`);
    }

    const optionsName = `__yk_opts_${config.namePrefix}`;
    const body = handler.getBodyText() ?? "";

    let destructure = "";
    if (parameters.length === 1) {
        const pattern = parameters[0].getNameNode();
        const names = collectBindingNames(pattern);

        // Avoid generating an unused local (e.g. an intentionally empty handler).
        if (names.some((name) => new RegExp(`\\b${escapeRegExp(name)}\\b`).test(body))) {
            destructure = `const ${pattern.getText()} = ${contextName};`;
        }

        parameters[0].remove();
    }

    const discoveredCalls = collectParamCalls(handler);

    const isolatedCalls = discoveredCalls.filter((call) => isInsideAutocomplete(call));
    if (isolatedCalls.length) {
        throw new Error(`$param() cannot be used inside an autocomplete handler.`);
    }

    if (!config.collectOptions && discoveredCalls.length) {
        throw new Error(
            "$param() cannot be used in the $: SlashCommand() entry when subcommands are present.",
        );
    }

    const lines: string[] = [];

    if (destructure) lines.push(destructure);
    if (config.collectOptions && discoveredCalls.length) {
        lines.push(`const ${optionsName} = ${contextName}.interaction.options;`);
    }
    if (body) lines.push(body);

    handler.setBodyText(lines.join("\n"));

    const paramCalls = config.collectOptions ? collectParamCalls(handler) : [];

    const optionVars: string[] = [];
    const autocompletes: AutocompleteEntry[] = [];
    const seenOptions = new Set<string>();

    paramCalls.forEach((call, index) => {
        const declaration = call.getParentIfKind(SyntaxKind.VariableDeclaration);
        if (!declaration) {
            throw new Error("$param() must be assigned to a variable, e.g. const name = $param(...).");
        }

        const rawName = getOptionName(declaration);
        const name = kitOptions.convertToSnake ? camelToSnake(rawName) : rawName;

        assertDiscordName(name, `$param() "${rawName}"`);

        if (seenOptions.has(name)) {
            throw new Error(`Duplicate $param() option name "${name}".`);
        }
        seenOptions.add(name);

        const args = call.getArguments();
        if (!args.length) {
            throw new Error(`$param() requires an option type as its first argument.`);
        }

        const typeText = args[0].getText();
        const typeKey = typeText.replace(/^ApplicationCommandOptionType\./, "");
        const getter = OPTION_TYPES_MAP[typeKey as keyof typeof OPTION_TYPES_MAP];

        if (!getter) {
            throw new Error(
                `$param() cannot declare "${typeKey}" options. ` +
                "Use $: SubCommand() and $: SubCommandGroup() to declare subcommands.",
            );
        }

        const options = args[1]?.asKind(SyntaxKind.ObjectLiteralExpression);
        if (!options) {
            throw new Error(`$param() requires an options object literal as its second argument.`);
        }

        for (const key of ["type", "name"]) {
            options.getProperty(key)?.remove();
        }

        options.addPropertyAssignment({
            name: "type",
            initializer: typeText,
        });
        options.addPropertyAssignment({
            name: "name",
            initializer: JSON.stringify(name),
        });

        const autocomplete = options.getProperty("autocomplete");

        if (autocomplete && autocomplete.isKind(SyntaxKind.PropertyAssignment)) {
            const initializer = autocomplete.getInitializer();

            if (
                initializer &&
                (initializer.isKind(SyntaxKind.ArrowFunction) ||
                    initializer.isKind(SyntaxKind.FunctionExpression) ||
                    initializer.isKind(SyntaxKind.Identifier))
            ) {
                const handlerName = `__yk_auto_${config.namePrefix}_${index}`;

                source.addVariableStatement({
                    declarationKind: VariableDeclarationKind.Const,
                    declarations: [{
                        name: handlerName,
                        type: "import('commandkit').AutocompleteCommand",
                        initializer: initializer.getText(),
                    }],
                });

                autocomplete.setInitializer("true");
                autocompletes.push({
                    handlerName,
                    optionName: name,
                    group: config.autocompleteKey?.group,
                    sub: config.autocompleteKey?.sub,
                });
            } else {
                Logger.warn(
                    `Autocomplete handler for option "${name}" is not a function or identifier. ` +
                    "Skipping autocomplete handler generation for this option.",
                );
                autocomplete.remove();
            }
        }

        const optionVar = `__yk_opt_${config.namePrefix}_${index}`;

        source.addVariableStatement({
            declarationKind: VariableDeclarationKind.Const,
            declarations: [{
                name: optionVar,
                initializer: options.getText(),
            }],
        });

        optionVars.push(optionVar);

        const requiredProperty = options.getProperty("required");
        const isRequired = requiredProperty?.isKind(SyntaxKind.PropertyAssignment) &&
            requiredProperty.getInitializer()?.isKind(SyntaxKind.TrueKeyword);

        const access = isRequired
            ? `${optionsName}.${getter}(${JSON.stringify(name)}, true)`
            : `${optionsName}.${getter}(${JSON.stringify(name)}) ?? undefined`;

        call.replaceWithText(access);
    });

    return { optionVars, autocompletes };
}

function emitCommand(
    source: SourceFile,
    data: {
        rootName: string;
        description: string;
        extras: Array<{ text: string }>;
        optionEntries: OptionEntry[];
        rootOptionVars: string[];
        optionType?: string;
    },
): void {
    source.addVariableStatement({
        declarationKind: VariableDeclarationKind.Const,
        isExported: true,
        declarations: [{
            name: "command",
            initializer: (writer) => {
                writer.writeLine("{");
                writer.indent(() => {
                    writer.writeLine(`name: ${JSON.stringify(data.rootName)},`);
                    writer.writeLine(`description: ${JSON.stringify(data.description)},`);

                    for (const extra of data.extras) {
                        writer.writeLine(`${extra.text},`);
                    }

                    writer.writeLine("options: [");
                    writer.indent(() => {
                        if (data.optionEntries.length) {
                            for (const entry of data.optionEntries) {
                                if (entry.kind === "group") {
                                    writeGroupEntry(writer, entry.group, entry.subcommands, data.optionType!);
                                } else {
                                    writeSubcommandEntry(writer, entry.subcommand, data.optionType!);
                                }
                            }
                        } else {
                            for (const option of data.rootOptionVars) {
                                writer.writeLine(`${option},`);
                            }
                        }
                    });
                    writer.writeLine("],");
                });
                writer.write("}");
            },
        }],
    });
}

function writeSubcommandEntry(writer: any, subcommand: PreparedSubcommand, optionType: string): void {
    writer.writeLine("{");
    writer.indent(() => {
        writer.writeLine(`type: ${optionType}.Subcommand,`);
        writer.writeLine(`name: ${JSON.stringify(subcommand.name)},`);
        writer.writeLine(`description: ${JSON.stringify(subcommand.macro.description)},`);

        for (const extra of subcommand.macro.extras) {
            writer.writeLine(`${extra.text},`);
        }

        writer.writeLine("options: [");
        writer.indent(() => {
            for (const option of subcommand.optionVars) {
                writer.writeLine(`${option},`);
            }
        });
        writer.writeLine("],");
    });
    writer.writeLine("},");
}

function writeGroupEntry(
    writer: any,
    group: GroupMacro,
    subcommands: PreparedSubcommand[],
    optionType: string,
): void {
    writer.writeLine("{");
    writer.indent(() => {
        writer.writeLine(`type: ${optionType}.SubcommandGroup,`);
        writer.writeLine(`name: ${JSON.stringify(group.name)},`);
        writer.writeLine(`description: ${JSON.stringify(group.description)},`);

        for (const extra of group.extras) {
            writer.writeLine(`${extra.text},`);
        }

        writer.writeLine("options: [");
        writer.indent(() => {
            for (const subcommand of subcommands) {
                writeSubcommandEntry(writer, subcommand, optionType);
            }
        });
        writer.writeLine("],");
    });
    writer.writeLine("},");
}

function emitChatInput(source: SourceFile, subcommands: PreparedSubcommand[], hasEntry: boolean): void {
    source.addVariableStatement({
        declarationKind: VariableDeclarationKind.Const,
        isExported: true,
        declarations: [{
            name: "chatInput",
            type: "import('commandkit').ChatInputCommand",
            initializer: (writer) => {
                writer.writeLine("async (__yk_ctx) => {");
                writer.indent(() => {
                    if (hasEntry) {
                        writer.writeLine("if (__yk_entry) {");
                        writer.indent(() => {
                            writer.writeLine("const __yk_result: unknown = await __yk_entry(__yk_ctx);");
                            writer.writeLine("if (__yk_result === false) return;");
                        });
                        writer.writeLine("}");
                    }

                    writer.writeLine("const __yk_sub = __yk_ctx.interaction.options.getSubcommand(false);");
                    writer.writeLine("const __yk_group = __yk_ctx.interaction.options.getSubcommandGroup(false);");

                    for (const subcommand of subcommands) {
                        const condition = subcommand.group
                            ? `__yk_group === ${JSON.stringify(subcommand.group)} && __yk_sub === ${JSON.stringify(subcommand.name)}`
                            : `__yk_group === null && __yk_sub === ${JSON.stringify(subcommand.name)}`;

                        writer.writeLine(`if (${condition}) return ${subcommand.internalName}(__yk_ctx);`);
                    }
                });
                writer.write("}");
            },
        }],
    });
}

function emitRuntimeWarning(source: SourceFile): void {
    source.addStatements(`
if (!(globalThis as any)[Symbol.for("yangonkit.runtime.installed")]) {
    console.warn("[yangonkit] Subcommand routing is not enabled. Use yangonKit() from yangonkit in commandkit.config.ts.");
}
`);
}

function emitAutocomplete(source: SourceFile, autocompletes: AutocompleteEntry[]): void {
    source.addVariableStatement({
        declarationKind: VariableDeclarationKind.Const,
        isExported: true,
        declarations: [{
            name: "autocomplete",
            type: "import('commandkit').AutocompleteCommand",
            initializer: (writer) => {
                const usesSubcommand = autocompletes.some((entry) => entry.sub !== undefined);
                const usesGroup = autocompletes.some((entry) => entry.group !== undefined);

                writer.writeLine("async (__yk_ctx) => {");
                writer.indent(() => {
                    if (usesSubcommand) {
                        writer.writeLine("const __yk_sub = __yk_ctx.interaction.options.getSubcommand(false);");
                    }
                    if (usesGroup) {
                        writer.writeLine("const __yk_group = __yk_ctx.interaction.options.getSubcommandGroup(false);");
                    }
                    writer.writeLine("const __yk_focused = __yk_ctx.interaction.options.getFocused(true).name;");

                    for (const autocomplete of autocompletes) {
                        const checks: string[] = [];

                        if (autocomplete.group !== undefined) {
                            checks.push(`__yk_group === ${JSON.stringify(autocomplete.group)}`);
                        }

                        if (autocomplete.sub !== undefined) {
                            checks.push(`__yk_sub === ${JSON.stringify(autocomplete.sub)}`);
                        }

                        checks.push(`__yk_focused === ${JSON.stringify(autocomplete.optionName)}`);

                        writer.writeLine(`if (${checks.join(" && ")}) {`);
                        writer.indent(() => {
                            writer.writeLine(
                                `const __yk_choices = await ${autocomplete.handlerName}(__yk_ctx);`,
                            );
                            writer.writeLine(
                                "if (Array.isArray(__yk_choices) && !__yk_ctx.interaction.responded) {",
                            );
                            writer.indent(() => {
                                writer.writeLine(
                                    "await __yk_ctx.interaction.respond(__yk_choices);",
                                );
                            });
                            writer.writeLine("}");
                            writer.writeLine("return __yk_choices;");
                        });
                        writer.writeLine("}");
                    }
                });
                writer.write("}");
            },
        }],
    });
}

function ensureOptionTypeImport(source: SourceFile): string {
    for (const declaration of source.getImportDeclarations()) {
        if (declaration.getModuleSpecifierValue() !== "discord.js") continue;
        if (declaration.isTypeOnly()) continue;

        const namespace = declaration.getNamespaceImport();
        if (namespace) {
            return `${namespace.getText()}.ApplicationCommandOptionType`;
        }

        const named = declaration
            .getNamedImports()
            .find((entry) => entry.getName() === "ApplicationCommandOptionType" && !entry.isTypeOnly());

        if (named) {
            return named.getAliasNode()?.getText() ?? named.getName();
        }
    }

    source.addImportDeclaration({
        moduleSpecifier: "discord.js",
        namedImports: [{
            name: "ApplicationCommandOptionType",
        }],
    });

    return "ApplicationCommandOptionType";
}

function collectBindingNames(node: Node): string[] {
    if (node.isKind(SyntaxKind.Identifier)) {
        return [node.getText()];
    }

    return node.getDescendantsOfKind(SyntaxKind.Identifier).map((identifier) => identifier.getText());
}

function escapeRegExp(value: string): string {
    return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function collectParamCalls(handler: FunctionDeclaration): CallExpression[] {
    return handler
        .getDescendantsOfKind(SyntaxKind.CallExpression)
        .filter(
            (call) =>
                call.getExpression().isKind(SyntaxKind.Identifier) &&
                call.getExpression().getText() === "$param",
        );
}

function containsParamMacro(handler: FunctionDeclaration): boolean {
    return handler
        .getDescendantsOfKind(SyntaxKind.CallExpression)
        .some(
            (call) =>
                call.getExpression().isKind(SyntaxKind.Identifier) &&
                call.getExpression().getText() === "$param",
        );
}

function getOptionName(declaration: VariableDeclaration): string {
    const nameNode = declaration.getNameNode();

    if (!nameNode.isKind(SyntaxKind.Identifier)) {
        throw new Error("$param() must be assigned to a simple variable name.");
    }

    return nameNode.getText();
}

function isInsideAutocomplete(node: Node): boolean {
    let current: Node | undefined = node.getParent();

    while (current) {
        if (current.isKind(SyntaxKind.PropertyAssignment) && current.getName() === "autocomplete") {
            return true;
        }

        if (current.isKind(SyntaxKind.FunctionDeclaration)) {
            return false;
        }

        current = current.getParent();
    }

    return false;
}

function describeHandler(handler: FunctionDeclaration): string {
    return handler.getName() ? `Handler "${handler.getName()}"` : "Handler";
}

function assertDiscordName(name: string, context: string): void {
    if (!NAME_PATTERN.test(name) || name !== name.toLowerCase()) {
        const hint = name !== name.toLowerCase()
            ? " Enable `convertToSnake` or rename it to lowercase."
            : "";

        throw new Error(
            `${context}: "${name}" is not a valid Discord name. ` +
            `Use 1-32 lowercase letters, numbers, hyphens, or underscores.${hint}`,
        );
    }
}

function assertDescription(description: string, context: string): void {
    if (!description.trim()) {
        throw new Error(`${context}: description cannot be empty.`);
    }

    if (description.length > 100) {
        throw new Error(`${context}: description cannot be longer than 100 characters.`);
    }
}
