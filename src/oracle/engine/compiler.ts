import type {
  CompilerOptions,
  DeclaredSymbol,
  Identifier,
  SourceFile,
  SymbolTable,
} from "@tanstack/oracles/oracle-gaps/typescript";
import type { InstrumentingCompiler } from "@tanstack/oracles/oracle-gaps/schemata.mjs";
import { typescript } from "./syntax-nodes.ts";

const { Alias, ExportValue, Property, Value } = typescript.SymbolFlags;

const globalsOf = (file: SourceFile): SymbolTable =>
  file.externalModuleIndicator === undefined && file.commonJsModuleIndicator === undefined
    ? (file.locals ?? new Map())
    : new Map();

const resolverOf = (
  file: SourceFile,
  options: CompilerOptions,
): ((identifier: Identifier) => DeclaredSymbol | undefined) => {
  if (file.locals === undefined) {
    typescript.bindSourceFile(file, options);
  }
  const resolve = typescript.createNameResolver({
    compilerOptions: options,
    requireSymbol: undefined,
    argumentsSymbol: { flags: Property, escapedName: "arguments" },
    globals: globalsOf(file),
    getSymbolOfDeclaration: (node) => node.symbol,
    error: () => undefined,
    lookup: (symbols, name, meaning) => {
      const symbol = meaning === 0 ? undefined : symbols.get(name);
      return symbol !== undefined && (symbol.flags & (meaning | Alias)) !== 0 ? symbol : undefined;
    },
  });
  return (identifier) =>
    resolve(identifier, identifier.escapedText, Value | ExportValue, undefined, true);
};

export const instrumentingCompiler: InstrumentingCompiler = {
  ...typescript,
  createProgram: ([name = ""], options, host) => {
    const file = host.getSourceFile(name);
    const getSymbolAtLocation = file === undefined ? () => undefined : resolverOf(file, options);
    return { getTypeChecker: () => ({ getSymbolAtLocation }) };
  },
};
