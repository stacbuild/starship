import { String } from "effect";
import subset from "starship-engine:typescript-subset";
import type { SyntaxNode, SubsetCompiler } from "@tanstack/oracles/oracle-gaps/typescript";

const addNodeMethods = (typescript: SubsetCompiler): SubsetCompiler => {
  const { objectAllocator, getSourceFileOfNode, getTokenPosOfNode } = typescript;
  const PrivateIdentifier = class extends objectAllocator.getPrivateIdentifierConstructor() {};
  objectAllocator.getPrivateIdentifierConstructor = () => PrivateIdentifier;
  const methods = {
    getSourceFile(this: SyntaxNode) {
      return getSourceFileOfNode(this);
    },
    getStart(this: SyntaxNode, file?: SyntaxNode, withComments?: boolean) {
      return getTokenPosOfNode(this, file, withComments);
    },
    getEnd(this: SyntaxNode) {
      return this.end;
    },
    getText(this: SyntaxNode, file = getSourceFileOfNode(this)) {
      return String.slice(getTokenPosOfNode(this, file), this.end)(file.text);
    },
    getFullText(this: SyntaxNode, file = getSourceFileOfNode(this)) {
      return String.slice(this.pos, this.end)(file.text);
    },
  };
  for (const constructor of [
    objectAllocator.getNodeConstructor(),
    objectAllocator.getTokenConstructor(),
    objectAllocator.getIdentifierConstructor(),
    objectAllocator.getPrivateIdentifierConstructor(),
    objectAllocator.getSourceFileConstructor(),
  ]) {
    Object.assign(constructor.prototype, methods);
  }
  for (const constructor of [
    objectAllocator.getIdentifierConstructor(),
    objectAllocator.getPrivateIdentifierConstructor(),
  ]) {
    Object.defineProperty(constructor.prototype, "text", {
      configurable: true,
      get(this: SyntaxNode) {
        return typescript.idText(this);
      },
    });
  }
  Object.assign(objectAllocator.getSourceFileConstructor().prototype, {
    getLineAndCharacterOfPosition(this: SyntaxNode, position: number) {
      return typescript.getLineAndCharacterOfPosition(this, position);
    },
  });
  return typescript;
};

export const typescript = addNodeMethods(subset);
