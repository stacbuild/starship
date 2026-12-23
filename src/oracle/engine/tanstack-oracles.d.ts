declare module "@tanstack/oracles/oracle-gaps/args.mjs" {
  export type GapOptions = {
    readonly pkg: string;
    readonly out: string;
    readonly envPrefix: string;
    readonly daemon: boolean;
    readonly noStore: boolean;
    readonly ordinary: boolean;
    readonly noMutants: boolean;
    readonly contexts: number;
    readonly sources: ReadonlyArray<string> | undefined;
    readonly seed: string | undefined;
    readonly diffBase: { readonly rev: string } | undefined;
    readonly only: ReadonlySet<string> | undefined;
    readonly gapsOf: { readonly dir: string; readonly count: number } | undefined;
    readonly sample: number | undefined;
    readonly auditReuse: number | undefined;
    readonly testTimeout: number;
    readonly hangLimit: number;
    readonly pool: string;
    readonly mutants: string | undefined;
    readonly config: string | undefined;
    readonly tsconfig: string | undefined;
  };
  export function parseArgs(
    argv: ReadonlyArray<string>,
    cwd: string,
  ): (GapOptions & { readonly stop?: never }) | { readonly stop: true; readonly pkg: string };
}

declare module "@tanstack/oracles/oracle-gaps/typescript" {
  export type DeclaredSymbol = { readonly flags: number; readonly escapedName: string };
  export type SymbolTable = ReadonlyMap<string, DeclaredSymbol>;
  export type SyntaxNode = {
    readonly pos: number;
    readonly end: number;
    readonly parent: SyntaxNode | undefined;
    readonly symbol?: DeclaredSymbol;
  };
  export type Identifier = SyntaxNode & { readonly escapedText: string };
  export type SourceFile = SyntaxNode & {
    readonly fileName: string;
    readonly text: string;
    readonly locals?: SymbolTable;
    readonly externalModuleIndicator?: SyntaxNode | true;
    readonly commonJsModuleIndicator?: SyntaxNode | true;
  };
  export type CompilerOptions = {
    readonly configFilePath?: string;
    readonly allowJs?: boolean;
    readonly noEmit?: boolean;
    readonly noLib?: boolean;
    readonly noResolve?: boolean;
  };
  export type NameResolver = (
    location: SyntaxNode,
    name: string,
    meaning: number,
    notFound: undefined,
    isUse: boolean,
  ) => DeclaredSymbol | undefined;
  export type Compiler = {
    readonly DiagnosticCategory: { readonly Error: number };
    readonly ScriptTarget: { readonly ESNext: number };
    readonly createSourceFile: (
      name: string,
      text: string,
      target: number,
      setParentNodes: boolean,
    ) => SourceFile;
  };
  type NodeConstructor = new () => SyntaxNode;
  export type ObjectAllocator = {
    readonly getNodeConstructor: () => NodeConstructor;
    readonly getTokenConstructor: () => NodeConstructor;
    readonly getIdentifierConstructor: () => NodeConstructor;
    getPrivateIdentifierConstructor: () => NodeConstructor;
    readonly getSourceFileConstructor: () => NodeConstructor;
  };
  export type SubsetCompiler = Compiler & {
    readonly objectAllocator: ObjectAllocator;
    readonly idText: (identifier: SyntaxNode) => string;
    readonly getSourceFileOfNode: (node: SyntaxNode) => SourceFile;
    readonly getTokenPosOfNode: (
      node: SyntaxNode,
      file?: SyntaxNode,
      withComments?: boolean,
    ) => number;
    readonly getLineAndCharacterOfPosition: (
      file: SyntaxNode,
      position: number,
    ) => { readonly line: number; readonly character: number };
    readonly SymbolFlags: {
      readonly Alias: number;
      readonly ExportValue: number;
      readonly Property: number;
      readonly Value: number;
    };
    readonly bindSourceFile: (file: SourceFile, options: CompilerOptions) => void;
    readonly createNameResolver: (host: {
      readonly compilerOptions: CompilerOptions;
      readonly requireSymbol: undefined;
      readonly argumentsSymbol: DeclaredSymbol;
      readonly globals: SymbolTable;
      readonly getSymbolOfDeclaration: (node: SyntaxNode) => DeclaredSymbol | undefined;
      readonly error: () => undefined;
      readonly lookup: (
        symbols: SymbolTable,
        name: string,
        meaning: number,
      ) => DeclaredSymbol | undefined;
    }) => NameResolver;
  };
  export type CompilerHost = { jsDocParsingMode?: number };
  export type FullCompiler = Compiler & {
    readonly JSDocParsingMode: { readonly ParseForTypeInfo: number };
    readonly createCompilerHost: (options: CompilerOptions) => CompilerHost;
    readonly createProgram: (
      roots: ReadonlyArray<string>,
      options: CompilerOptions,
      host: CompilerHost,
    ) => {
      readonly getTypeChecker: () => object;
      readonly getSourceFile: (name: string) => SourceFile | undefined;
    };
  };
}

declare module "@tanstack/oracles/oracle-gaps/owners.mjs" {
  import type { Compiler, SourceFile } from "@tanstack/oracles/oracle-gaps/typescript";
  export type Program = {
    readonly getTypeChecker: () => object | undefined;
    readonly getSourceFile: (name: string) => SourceFile | undefined;
  };
  export type OwnedUnit = {
    readonly name: string;
    readonly owners: ReadonlySet<string>;
    readonly listed: ReadonlySet<string>;
  };
  export type OwnershipSnapshot = {
    readonly sources: ReadonlyArray<readonly [source: string, ...answers: ReadonlyArray<object>]>;
    readonly owning: ReadonlyArray<string>;
  };
  export type Ownership = {
    readonly at: (source: string, position: number) => OwnedUnit;
    readonly ownsFunction: (file: string) => boolean;
  };
  export function splitEntry(entry: string): readonly [source: string, name: string | undefined];
  export function ownership(
    ts: Compiler,
    program: Program,
    pkg: string,
    declarations: ReadonlyMap<string, ReadonlyArray<string>>,
  ): Ownership & {
    readonly snapshot: (
      sources: ReadonlyArray<string>,
      files: ReadonlyArray<string>,
    ) => OwnershipSnapshot;
  };
  export function ownershipView(snapshot: OwnershipSnapshot): Ownership;
}

declare module "@tanstack/oracles/oracle-gaps/schemata.mjs" {
  import type {
    Compiler,
    CompilerOptions,
    DeclaredSymbol,
    Identifier,
    SourceFile,
  } from "@tanstack/oracles/oracle-gaps/typescript";
  export type Mutant = {
    readonly id: string;
    readonly number: number;
    readonly schema?: boolean;
    readonly source: string;
    readonly position: number;
    readonly operator: string;
    readonly probeGuard?: boolean;
    readonly key?: string;
    readonly function?: string;
    readonly anchor?: string;
  };
  export type InstrumentingCompiler = Compiler & {
    readonly createProgram: (
      names: ReadonlyArray<string>,
      options: CompilerOptions,
      host: { readonly getSourceFile: (name: string) => SourceFile | undefined },
    ) => {
      readonly getTypeChecker: () => {
        readonly getSymbolAtLocation: (identifier: Identifier) => DeclaredSymbol | undefined;
      };
    };
  };
  export function instrument(
    ts: InstrumentingCompiler,
    path: string,
    text: string,
    source: string,
    offset: number,
  ): { readonly code: string; readonly mutants: ReadonlyArray<Mutant> };
}

declare module "@tanstack/oracles/oracle-gaps/analysis.mjs" {
  import type { Ownership } from "@tanstack/oracles/oracle-gaps/owners.mjs";
  import type { Mutant } from "@tanstack/oracles/oracle-gaps/schemata.mjs";
  import type { Compiler, CompilerOptions } from "@tanstack/oracles/oracle-gaps/typescript";
  export type Declarations = ReadonlyMap<string, ReadonlyArray<string>>;
  export function compilerOptions(ts: Compiler): CompilerOptions;
  export function declarationsIn(
    ts: Compiler,
    pkg: string,
    given: ReadonlyArray<string> | undefined,
    testFiles: ReadonlyArray<string>,
  ): { readonly sources: ReadonlyArray<string>; readonly declarations: Declarations };
  export function nameMutants(
    pkg: string,
    sources: ReadonlyArray<string>,
    declarations: Declarations,
    mutants: ReadonlyArray<Mutant>,
    owned: Ownership,
  ): void;
}

declare module "@tanstack/oracles/oracle-gaps/authored.mjs" {
  export type AuthoredMutant = {
    readonly id: string;
    readonly source: string;
    readonly find: string;
    readonly replace: string;
    readonly intent: string;
    readonly author: string;
  };
  export type AppliedMutant = {
    readonly text: string;
    readonly line: number;
    readonly position: number;
  };
  export function loadAuthored(directory: string): ReadonlyArray<AuthoredMutant>;
  export function applyAuthored(text: string, mutant: AuthoredMutant): AppliedMutant | undefined;
}

declare module "@tanstack/oracles/oracle-gaps/ending.mjs" {
  export class Refusal extends Error {
    constructor(cause: string, fix: string);
    readonly fix: string;
  }
  export function endRun(
    error: unknown,
    out: string | undefined,
  ): { readonly exitCode: number; readonly stderr: string; readonly done: string };
}

declare module "@tanstack/oracles/oracle-gaps/typecheck.mjs" {
  import type { Compiler, CompilerOptions } from "@tanstack/oracles/oracle-gaps/typescript";
  export type Diagnostic = {
    readonly category: number;
    readonly code: number;
    readonly start: number;
    readonly messageText: string;
  };
  export type CheckedFile = {
    readonly getLineAndCharacterOfPosition: (position: number) => {
      readonly line: number;
      readonly character: number;
    };
  };
  export type CheckingCompiler = Compiler & {
    readonly createCompilerHost: (options: CompilerOptions) => undefined;
    readonly createProgram: (request: { readonly options: CompilerOptions }) => {
      readonly getSourceFile: (name: string) => CheckedFile | undefined;
      readonly getSyntacticDiagnostics: (file: CheckedFile) => ReadonlyArray<Diagnostic>;
      readonly getSemanticDiagnostics: (file: CheckedFile) => ReadonlyArray<Diagnostic>;
    };
  };
  export type TypecheckReport = {
    readonly found: boolean;
    readonly config: string;
    readonly checked: ReadonlyArray<string>;
    readonly uncovered: ReadonlyArray<string>;
    readonly skipped: ReadonlyArray<object>;
    readonly diagnostics: ReadonlyArray<object>;
    readonly notes: ReadonlyArray<string>;
  };
  export function typecheckOracleFiles(
    ts: CheckingCompiler,
    pkg: string,
    oracleFiles: ReadonlyArray<string>,
    options: { readonly config: string | undefined },
  ): TypecheckReport;
}
