# AGENTS.md

Guidance for AI agents and contributors working in this repository.

## What this project is

**YangonKit** is a source-to-source compiler plugin for [CommandKit](https://commandkit.js.org)
(`commandkit`), the Discord.js framework. It introduces a Svelte-runes-like DSL for defining
slash commands, subcommands and subcommand groups in one file:

```ts
$: SlashCommand("Say something")
export default function say({ interaction }: ChatInputCommandContext) {}

$: SubCommand("Say it quietly")
export function quiet({ interaction }: ChatInputCommandContext) {
    const message = $param(ApplicationCommandOptionType.String, {
        description: "What would you like to say?",
        required: true
    });
    interaction.reply(message);
}
```

At compile time, YangonKit rewrites the file into a plain CommandKit command module that
exports `command` and a `chatInput` dispatcher (plus `autocomplete` when needed). A small
**runtime plugin** also registers the `say.quiet` route aliases CommandKit needs to dispatch
those interactions.

This is a library published to npm — not an application. There is no bot code, server, or CLI
here. Version 2.0.0 is the current major.

## Stack and tooling

| Concern | Choice |
| --- | --- |
| Language | TypeScript (strict), ESM + CJS output |
| AST manipulation | `ts-morph` (runtime dependency, imported lazily) |
| Host framework | `commandkit` and `discord.js` (dev dependencies + peer dependencies) |
| Build | `tsup` → `dist/index.js` (CJS), `dist/index.mjs` (ESM), `dist/index.d.ts` |
| Tests | `vitest` |
| Package manager | Yarn 4 (`yarn@4.6.0`, `nodeLinker: node-modules`) |

Node 24 and Yarn 4 are what the repo is currently developed against.

## Commands

```bash
yarn install          # install (node_modules linker, no PnP)
yarn build            # tsup: bundle + emit d.ts into dist/
yarn test             # vitest in watch mode
yarn vitest run       # single test run (use this in CI/agent loops)
yarn vitest run tests/compiler.test.ts -t "group"
npx tsc --noEmit      # type-check only (no script defined)
```

There is **no** lint, formatting, or typecheck script in `package.json`. Do not claim a lint
pass exists; if you need one, run `tsc --noEmit` and `vitest run`.

`dist/` is gitignored and generated. Never hand-edit or commit it; run `yarn build` instead.

## Source map

```
src/
├── index.ts                              # public entry: exports + yangonKit() factory tuple
├── Constants.ts                          # OPTION_TYPES_MAP, PING_CMD_TEMPLATE
├── types.d.ts                            # ambient globals: $param(), SlashCommand(),
│                                         #   SubCommand(), SubCommandGroup()
├── Classes/
│   ├── index.ts                          # re-export barrel
│   ├── YangonKit.ts                      # CompilerPlugin: activate/deactivate/transform
│   ├── YangonKitRuntime.ts               # RuntimePlugin: subcommand route aliases
│   ├── Generators/
│   │   ├── index.ts
│   │   ├── Analyzer.ts                   # label parsing → CommandFileIR
│   │   └── SlashCommandGenerator.ts      # IR → rewritten module
│   └── Utils/
│       └── index.ts                      # generateCurrentUnix(), camelToSnake()
└── tests/
    ├── compiler.test.ts                  # transform() snapshots + validation errors
    └── runtime.test.ts                   # route alias collection + factory tuple
```

- `src/index.ts` exposes `yangonKit(options?)`, which returns
  `[new YangonKitRuntime({}), new YangonKit(options)]`. `defineConfig` flattens plugin arrays
  with `.flat(Infinity)`, so `plugins: [yangonKit()]` works in dev, build, and runtime.
- `src/types.d.ts` is the *only* place the globals `$param`, `SlashCommand`, `SubCommand` and
  `SubCommandGroup` are declared — consumers get them by importing the package.
- `src/Classes/YangonKit.ts` is the compiler integration surface (`CompilerPlugin` subclass).
  It also registers the `command` scaffold template that `commandkit create command` uses.
  ts-morph is imported dynamically inside `transform()` so importing the package for the
  runtime plugin does not pull in the compiler dependency graph.
- `src/Classes/YangonKitRuntime.ts` is the runtime half. It adds route aliases after every
  command load (including HMR reloads). It uses `commandkit.commandHandler.runtimeRouteIndex`,
  which is private in CommandKit's types but present at runtime; feature-detect it and never
  crash if it is missing.

## How `transform()` works

1. **File filter** — `id` is split on `path.sep` and the file must have a `commands` path
   segment, otherwise the transform returns `undefined` untouched. Always build ids with
   `path.join` in tests (not hard-coded `/`).
2. **Lazy load + in-memory analysis** — `ts-morph` is imported dynamically, then a fresh
   `Project` with `useInMemoryFileSystem: true` and `skipAddingFilesFromTsConfig: true`
   parses the code.
3. **Label discovery** — every top-level `$:` label is collected. A file with no known macro
   is a no-op; a file that mixes known and unknown macros throws.
4. **One root** — exactly one `$: SlashCommand()` is required; more than one throws.
5. **Handler pairing** — the statement *immediately* after a label is its handler:
   - `$: SlashCommand()` consumes the next statement only if it is a `FunctionDeclaration`
     (the entry). A following `$:` label means "no entry".
   - `$: SubCommand()` must be followed by a function declaration.
   - `$: SubCommandGroup()` must not be followed by a function.
   - Any other intervening statement is an error.
6. **Layout validation** — a file with subcommands or groups must be a flat
   `src/app/commands/<command>.ts`; `[command]/`, `{group}/` and `*.subcommand.ts` throw.
7. **IR → module** — `processCommandFile()` derives names, validates Discord constraints,
   rewrites handlers in place, and appends the generated exports.

### Names

- Root command name: the entry function name, otherwise the file basename. Function-derived
  names honor `convertToSnake`; file-derived names are used verbatim.
- Subcommand name: the handler function name (honors `convertToSnake`).
- Group name: the explicit first argument of `$: SubCommandGroup()` (not converted).
- `$param` option name: the variable name of `const x = $param(...)` (honors
  `convertToSnake`).
- All names are validated as 1-32 lowercase letters/numbers/hyphens/underscores.

### Generated shape

- Handlers are renamed to index-based internal names (`__yk_entry`, `__yk_sub_0`, …) and lose
  `export`/`default` so a subcommand named `message` or `autocomplete` cannot collide with
  CommandKit's reserved export keys.
- Each handler gets a typed context parameter and, if the original parameter is referenced in
  the body, a `const { interaction } = …` destructure. Empty handlers intentionally skip the
  destructure to avoid unused locals.
- `$param` objects are hoisted to module-scope `const __yk_opt_<handler>_<option>` variables;
  the call is replaced with the matching `options.getX("name", true)` (required) or
  `options.getX("name") ?? undefined` (optional). The `required` handling is what makes the
  DSL's `undefined`-based return types line up with discord.js.
- The exported `command` object nests subcommand options under
  `ApplicationCommandOptionType.Subcommand` and, when groups exist, under
  `.SubcommandGroup`. `ensureOptionTypeImport()` reuses an existing named/namespace import or
  adds one from `discord.js`.
- `chatInput` runs the entry first; an entry return value of `false` stops dispatch. It then
  compares `getSubcommand(false)` and `getSubcommandGroup(false)`.
- `autocomplete` dispatches on `(group, subcommand, getFocused(true).name)`. There is no
  temp-name parsing anymore; do not reintroduce the old `slice(4, -2)` logic.
- All labels are removed at the end; imports, JSX and unrelated top-level code are preserved.

### Validation rules

- No `$param` in the entry when subcommands exist.
- `$param` cannot declare `Subcommand`/`SubcommandGroup`; `OPTION_TYPES_MAP` intentionally
  excludes them and the generator throws a directed error.
- If any `$: SubCommandGroup()` exists, every `$: SubCommand()` must specify `group`, and each
  group needs at least one subcommand. Groups cannot nest.
- Duplicate subcommand names are allowed across groups but not within one group.
- Descriptions must be string literals (or no-substitution template literals) and 1-100 chars.
- `$param` must be a variable initializer with a simple identifier name.
- Subcommand signatures may accept at most one parameter.

## Runtime routing

CommandKit builds a route key (`say.quiet`, `say.notifications.enable`) and looks it up in a
per-module index. A flat command file is only indexed under `say`, so the runtime plugin walks
`command.options` after load and adds the missing routes pointing at the same `LoadedCommand`.
This preserves middleware, permissions and analytics because execution still goes through
`prepareCommandRun` / `runCommand`.

Consequences:

- Middleware, metadata and permissions are per file, not per subcommand.
- `ctx.commandName` is the root name; use `interaction.options.getSubcommand()` for the leaf.
- The alias pass is idempotent (`index.has`) and runs again on reload.
- A future CommandKit version may change `runtimeRouteIndex`; the guard logs an error and
  disables routing rather than throwing.

## Invariants to preserve when editing

- `OPTION_TYPES_MAP` keys must stay aligned with the supported
  `ApplicationCommandOptionType` values and `CommandInteractionOptionResolver` getters.
  `Subcommand`/`SubcommandGroup` are deliberately absent.
- Any change to the runtime signature of `$param`/`SlashCommand`/`SubCommand`/
  `SubCommandGroup` must be mirrored in `src/types.d.ts`. The conditional `required` return
  type is the type-safety story advertised in the README.
- The plugin names (`com.retrouser955.commadkit.yangonkit`,
  `com.retrouser955.commadkit.yangonkit.runtime`) and the `yangonKit()` factory tuple are
  public API.
- `yangonkit` must be usable as a runtime dependency: keep `ts-morph` out of the static
  import graph of `src/index.ts`.
- The scaffold template writes to `src/app/commands/<name>.ts` relative to `process.cwd()`
  and uses `args.splice(0, 1)` for the name, so the rest of the args form the description.
- Preserve TSX/JSX in untouched code. Tests cover a JSX command fixture; `ts-morph` parses
  these as JSX in `.tsx` files, and the transform must not reformat them.
- `PING_CMD_TEMPLATE` in `src/Constants.ts` is unused but exported; leave its export intact.

## Style conventions

- 4-space indentation in TypeScript sources; `tsconfig.json` uses 4 spaces too.
  `.editorconfig` only pins 2 spaces for `js/json/yml` — don't reformat existing TS to 2.
- LF line endings, final newline, UTF-8 (`.editorconfig`, `.gitattributes`).
- Semicolons are used; imports are grouped with external packages first, then local modules.
- Prefer small, pure helpers in `Classes/Utils` (see `camelToSnake`) over inline logic.
- Barrels (`index.ts` re-exports) are the established pattern — add new modules through them.
- Keep code style close to the surrounding file: the codebase is not uniformly formatted
  (single vs. double quotes appear in different files), so match the file you are editing.

## Tests

`tests/compiler.test.ts` calls `YangonKit.transform()` directly with inline code fixtures;
`tests/runtime.test.ts` exercises the alias collector and factory with fake command objects.
There is no fixture directory and no build step. Notes:

- `activate()` needs a `CompilerPluginRuntime`; the tests pass a minimal mock
  (`{ registerTemplate() {} }`) with `@ts-expect-error`. Reuse that pattern.
- Fixtures must use `id: path.join("commands", "<file>.ts")`, otherwise the transform
  short-circuits and returns `undefined`. Hierarchical-path rejection tests use
  `path.join("commands", "[name]", "command.ts")`.
- The file uses top-level `await`; vitest handles this because the suite is ESM-transformed.
- Assertions are substring checks on the generated code (`toContain`). Add both the
  transformation case and the emitted-code expectations; when fixing a bug, prefer a new case
  over editing an existing one.
- For generated code, also sanity-check that it type-checks: write it to a temporary file
  under `src/`, run `npx tsc --noEmit`, then delete the file. The `required`/optional getter
  output and the autocomplete handler types have needed this in the past.
- Anything touching the `commandkit` template callback (`activate`) requires a
  `process.cwd()`-relative directory that exists; avoid writing real files in tests.

## Commits and releases

Commit messages follow Conventional Commits (`feat:`, `fix:`, `chore:`) with `!` for breaking
changes (see `feat!: camel to snake conversion`). Versioning and publishing are done manually
by the maintainer via npm; do not bump `version` or publish unless asked. The current major
is 2.0.0 (tuple factory, runtime routing, `$param` no longer accepts subcommand types).

## Documentation

`README.md` is the user-facing spec for the DSL (install, configuration, `$: SlashCommand`,
`$param`, `$: SubCommand`, `$: SubCommandGroup`, autocomplete, option types, layout,
limitations, v2 migration). If you change icon syntax, generated output contract, or
limitations, update the README in the same change.
