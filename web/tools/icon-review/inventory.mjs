import { writeFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const directory = dirname(fileURLToPath(import.meta.url));
const web = resolve(directory, "../..");
const root = resolve(web, "..");
const config = ts.getParsedCommandLineOfConfigFile(resolve(web, "tsconfig.json"), {}, ts.sys);
const program = ts.createProgram(config.fileNames, config.options);
const checker = program.getTypeChecker();
const sprite = program.getSourceFile(resolve(web, "src/ui/kit/icons.ts"));
const registry = sprite.statements
  .filter(ts.isVariableStatement)
  .flatMap(statement => [...statement.declarationList.declarations])
  .find(declaration => declaration.name.getText(sprite) === "paths").initializer.expression;
const names = new Set(registry.properties.map(property => property.name.text));
const uses = [];

for (const source of program.getSourceFiles()) {
  if (!source.fileName.startsWith(resolve(web, "src") + "/") || /\/(gen|demo)\//.test(source.fileName)) continue;
  if (source === sprite) continue;
  const visit = node => {
    if (ts.isStringLiteral(node) && names.has(node.text) && isIconLiteral(node, source)) {
      const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
      const lines = source.text.split("\n");
      const snippet = lines.slice(Math.max(0, line - 2), line + 2)
        .map(text => text.trim()).join("\n");
      uses.push({ name: node.text, file: relative(root, source.fileName), line: line + 1, snippet });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
}

function isIconLiteral(node, source) {
  let expression = node;
  while (ts.isAsExpression(expression.parent) || ts.isConditionalExpression(expression.parent)) {
    expression = expression.parent;
  }
  if (ts.isPropertyAssignment(expression.parent) && /^(icon|hero)$/.test(expression.parent.name.getText(source))) {
    return true;
  }
  const type = checker.getContextualType(expression);
  if (type?.aliasSymbol?.name === "IconName") return true;
  if (type?.isUnion() && type.types.every(t => !t.isStringLiteral() || names.has(t.value)) &&
      type.types.filter(t => t.isStringLiteral()).length >= names.size - 1) return true;
  if (!ts.isAsExpression(node.parent)) return false;
  return node.parent.type.getText(source) === "IconName";
}

uses.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.name.localeCompare(b.name));
writeFileSync(resolve(directory, "inventory.json"), `[\n  ${uses.map(use => JSON.stringify(use)).join(",\n  ")}\n]\n`);
console.log(`${uses.length} shared icon references across ${new Set(uses.map(use => use.file)).size} source files`);
