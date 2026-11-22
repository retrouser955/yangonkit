import type {
    CallExpression,
    FunctionDeclaration,
    LabeledStatement,
    Node,
    SourceFile,
    Statement,
} from "ts-morph";
import { SyntaxKind } from "ts-morph";

export type MacroName = "SlashCommand" | "SubCommand" | "SubCommandGroup";

export interface ExtraProperty {
    name: string;
    text: string;
}

export interface RootMacro {
    label: LabeledStatement;
    call: CallExpression;
    handler?: FunctionDeclaration;
    description: string;
    extras: ExtraProperty[];
}

export interface SubMacro {
    label: LabeledStatement;
    call: CallExpression;
    handler: FunctionDeclaration;
    description: string;
    group?: string;
    extras: ExtraProperty[];
}

export interface GroupMacro {
    label: LabeledStatement;
    call: CallExpression;
    name: string;
    description: string;
    extras: ExtraProperty[];
}

export interface CommandFileIR {
    root: RootMacro;
    subcommands: SubMacro[];
    groups: GroupMacro[];
}

const SUPPORTED_MACROS: MacroName[] = ["SlashCommand", "SubCommand", "SubCommandGroup"];

const ROOT_EXCLUDED = new Set(["name", "description", "options", "type"]);
const SUB_EXCLUDED = new Set(["name", "description", "options", "type", "group"]);
const GROUP_EXCLUDED = new Set(["name", "description", "options", "type"]);

/**
 * Reads the macro labels from a command file and pairs them with their handlers.
 * Returns undefined when the file does not contain any YangonKit macro.
 */
export function analyzeCommandFile(source: SourceFile): CommandFileIR | undefined {
    const statements = source.getStatements();
    const labels: Array<{ label: LabeledStatement; call: CallExpression; macro: string; index: number }> = [];

    for (let index = 0; index < statements.length; index++) {
        const statement = statements[index];
        if (!statement.isKind(SyntaxKind.LabeledStatement)) continue;
        if (statement.getLabel().getText() !== "$") continue;

        const call = statement.getDescendantsOfKind(SyntaxKind.CallExpression)[0];
        if (!call) continue;

        labels.push({
            label: statement,
            call,
            macro: call.getExpression().getText(),
            index,
        });
    }

    if (!labels.length) return undefined;

    const known = labels.filter((label) => SUPPORTED_MACROS.includes(label.macro as MacroName));
    // not a command file we can process. just leave it be.
    if (!known.length) return undefined;

    const unknown = labels.find((label) => !SUPPORTED_MACROS.includes(label.macro as MacroName));
    if (unknown) {
        throw new Error(
            `Unknown macro "${unknown.macro}" at line ${unknown.label.getStartLineNumber()}. ` +
            `Supported macros: ${SUPPORTED_MACROS.join(", ")}.`,
        );
    }

    const rootLabels = labels.filter((label) => label.macro === "SlashCommand");
    if (!rootLabels.length) {
        throw new Error("Missing $: SlashCommand(). A command file must contain exactly one $: SlashCommand().");
    }
    if (rootLabels.length > 1) {
        throw new Error("Multiple $: SlashCommand() macros found. Only one is allowed per file.");
    }

    const rootLabel = rootLabels[0];

    const subcommands: SubMacro[] = [];
    for (const label of labels.filter((entry) => entry.macro === "SubCommand")) {
        const handler = findFollowingHandler(statements, label.index, label.label, false);
        subcommands.push({
            label: label.label,
            call: label.call,
            handler: handler as FunctionDeclaration,
            description: readStringArgument(label.call, 0, "$: SubCommand() description"),
            group: readGroup(label.call),
            extras: readExtras(label.call, 1, SUB_EXCLUDED, "$: SubCommand()"),
        });
    }

    const groups: GroupMacro[] = [];
    for (const label of labels.filter((entry) => entry.macro === "SubCommandGroup")) {
        const following = statements[label.index + 1];
        if (following?.isKind(SyntaxKind.FunctionDeclaration)) {
            throw new Error(
                `$: SubCommandGroup() at line ${label.label.getStartLineNumber()} does not accept a handler. ` +
                "Move the function under a $: SubCommand().",
            );
        }

        groups.push({
            label: label.label,
            call: label.call,
            name: readStringArgument(label.call, 0, "$: SubCommandGroup() name"),
            description: readStringArgument(label.call, 1, "$: SubCommandGroup() description"),
            extras: readExtras(label.call, 2, GROUP_EXCLUDED, "$: SubCommandGroup()"),
        });
    }

    return {
        root: {
            label: rootLabel.label,
            call: rootLabel.call,
            handler: findFollowingHandler(statements, rootLabel.index, rootLabel.label, true),
            description: readStringArgument(rootLabel.call, 0, "$: SlashCommand() description"),
            extras: readExtras(rootLabel.call, 1, ROOT_EXCLUDED, "$: SlashCommand()"),
        },
        subcommands,
        groups,
    };
}

function findFollowingHandler(
    statements: Statement[],
    labelIndex: number,
    label: LabeledStatement,
    optional: boolean,
): FunctionDeclaration | undefined {
    const following = statements[labelIndex + 1];
    const location = `line ${label.getStartLineNumber()}`;

    if (!following) {
        if (optional) return undefined;
        throw new Error(`The macro at ${location} must be followed by a function declaration.`);
    }

    if (following.isKind(SyntaxKind.FunctionDeclaration)) {
        return following;
    }

    if (following.isKind(SyntaxKind.LabeledStatement) && following.getLabel().getText() === "$") {
        if (optional) return undefined;
        throw new Error(`The macro at ${location} must be followed by a function declaration.`);
    }

    throw new Error(
        `The macro at ${location} must be immediately followed by a function declaration. ` +
        "Remove any statements between the macro and its handler.",
    );
}

function readGroup(call: CallExpression): string | undefined {
    const argument = call.getArguments()[1];
    if (!argument) return undefined;

    const object = argument.asKind(SyntaxKind.ObjectLiteralExpression);
    if (!object) {
        throw new Error("$: SubCommand(): the options argument must be an object literal.");
    }

    const property = object.getProperty("group");
    if (!property) return undefined;

    if (!property.isKind(SyntaxKind.PropertyAssignment)) {
        throw new Error(`$: SubCommand(): "group" must be a string property.`);
    }

    return readLiteralString(property.getInitializer(), `$: SubCommand(): "group"`);
}

function readExtras(
    call: CallExpression,
    argumentIndex: number,
    excluded: Set<string>,
    context: string,
): ExtraProperty[] {
    const argument = call.getArguments()[argumentIndex];
    if (!argument) return [];

    const object = argument.asKind(SyntaxKind.ObjectLiteralExpression);
    if (!object) {
        throw new Error(`${context}: the options argument must be an object literal.`);
    }

    const extras: ExtraProperty[] = [];

    for (const property of object.getProperties()) {
        if (
            !property.isKind(SyntaxKind.PropertyAssignment) &&
            !property.isKind(SyntaxKind.ShorthandPropertyAssignment)
        ) {
            throw new Error(`${context}: spread/method properties are not supported in the options argument.`);
        }

        const name = property.getName();
        if (excluded.has(name)) continue;

        extras.push({
            name,
            text: property.getText(),
        });
    }

    return extras;
}

function readStringArgument(call: CallExpression, index: number, context: string): string {
    return readLiteralString(call.getArguments()[index], context);
}

function readLiteralString(node: Node | undefined, context: string): string {
    if (!node) {
        throw new Error(`${context} is required.`);
    }

    const literal =
        node.asKind(SyntaxKind.StringLiteral) ??
        node.asKind(SyntaxKind.NoSubstitutionTemplateLiteral);

    const value = literal?.getLiteralValue();

    if (typeof value !== "string") {
        throw new Error(`${context} must be a string literal.`);
    }

    return value;
}
