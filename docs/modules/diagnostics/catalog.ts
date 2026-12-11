import { readdirSync, readFileSync } from "node:fs"
import { join, relative } from "node:path"

import ts from "typescript"

export interface DiagnosticCode {
  code: string
  pkg: string
  file: string
  line: number
  why: string | null
  fix: string | null
  group: string | null
  docsBase: string | null
  docs: string | null
  sites: DiagnosticSite[]
}

export interface DiagnosticSite {
  file: string
  line: number
  message: string | null
}

export interface DiagnosticCatalog {
  file: string
  codes: DiagnosticCode[]
}

const catalogCalls = new Set(["defineErrors", "defineDiagnostics", "defineProdDiagnostics"])
const codePattern = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/
const declaresCatalog = /define(?:Errors|Diagnostics|ProdDiagnostics)\(/
const mayHoldDiagnostics = /define(?:Errors|Diagnostics|ProdDiagnostics)\(|[.["'][A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+["\]]?\s*\(/

export function readDiagnosticCodes(root: string): DiagnosticCode[] {
  const { sources, catalogs } = readCatalogs(root)
  const codes = new Map<string, DiagnosticCode>()
  for (const catalog of catalogs) {
    for (const code of catalog.codes) {
      const existing = codes.get(code.code)
      if (existing) {
        const [owner, other] = owns(code) && !owns(existing) ? [code, existing] : [existing, code]
        codes.set(code.code, { ...owner, why: owner.why ?? other.why, fix: owner.fix ?? other.fix, group: owner.group ?? other.group, docsBase: owner.docsBase ?? other.docsBase })
        continue
      }
      codes.set(code.code, code)
    }
  }
  for (const { file, source } of sources) {
    visit(source, (node) => {
      if (!ts.isCallExpression(node)) return
      const callee = node.expression
      const name = ts.isPropertyAccessExpression(callee)
        ? callee.name.text
        : ts.isElementAccessExpression(callee) && ts.isStringLiteralLike(callee.argumentExpression) ? callee.argumentExpression.text : null
      const code = name ? codes.get(name) : undefined
      if (!code) return
      const [argument] = node.arguments
      code.sites.push({ file: relative(root, file), line: lineOf(source, node), message: argument && ts.isObjectLiteralExpression(argument) ? messageOf(argument) : null })
    })
  }
  return [...codes.values()].sort((left, right) => left.code.localeCompare(right.code))
}

export function readDiagnosticCatalogs(root: string): DiagnosticCatalog[] {
  return readCatalogs(root).catalogs
}

function readCatalogs(root: string): { sources: { file: string, source: ts.SourceFile }[], catalogs: DiagnosticCatalog[] } {
  const texts = packageSources(root)
    .map(file => ({ file, text: readFileSync(file, "utf8") }))
    .filter(({ text }) => mayHoldDiagnostics.test(text))
  const packages = new Set(texts.filter(({ text }) => declaresCatalog.test(text)).map(({ file }) => relative(join(root, "packages"), file).split(/[\\/]/)[0]!))
  const sources = texts.map(({ file, text }) => ({ file, source: ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true) }))
  return { sources, catalogs: sources.flatMap(({ file, source }) => fileCatalogs(root, file, source, packages)) }
}

function owns(code: DiagnosticCode): boolean {
  return code.file.startsWith(`packages/${code.pkg}/`)
}

function ownerPackage(code: string, packages: ReadonlySet<string>): string | null {
  if (!/_[A-Z]\d{4}$/.test(code)) return null
  const parts = code.toLowerCase().split("_").slice(0, -1)
  for (let length = parts.length; length > 0; length--) {
    const name = parts.slice(0, length).join("-")
    if (packages.has(name)) return name
  }
  return null
}

function diagnosticText(value: ts.Expression | null) {
  if (value && ts.isObjectLiteralExpression(value)) {
    return {
      why: textOf(value, "why"),
      fix: textOf(value, "fix"),
      docs: stringValue(value.properties.find(property => propertyName(property) === "docs")),
    }
  }
  if (!value || !ts.isCallExpression(value) || !ts.isIdentifier(value.expression)) return { why: null, fix: null, docs: null }
  const parameters = helperParameters(value.expression)
  const args = value.arguments
  function argument(key: string) {
    const arg = args[parameters?.indexOf(key) ?? -1]
    return arg && (ts.isStringLiteralLike(arg) || ts.isTemplateExpression(arg)) ? templateText(arg) : null
  }
  return { why: argument("why"), fix: argument("fix"), docs: null }
}

function helperParameters(name: ts.Identifier): string[] | null {
  for (let scope = name.parent; scope; scope = scope.parent) {
    if (!ts.isSourceFile(scope) && !ts.isBlock(scope)) continue
    for (const statement of scope.statements) {
      if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier) && statement.moduleSpecifier.text === "@vite-hub/internal/diagnostics") {
        const imports = statement.importClause?.namedBindings
        if (imports && ts.isNamedImports(imports) && imports.elements.some(entry => entry.name.text === name.text && (entry.propertyName ?? entry.name).text === "withFix")) return ["fix"]
      }
      if (ts.isFunctionDeclaration(statement) && statement.name?.text === name.text) return statement.parameters.map(parameter => parameter.name.getText())
      if (!ts.isVariableStatement(statement)) continue
      const initializer = statement.declarationList.declarations.find(candidate => ts.isIdentifier(candidate.name) && candidate.name.text === name.text)?.initializer
      if (initializer && (ts.isArrowFunction(initializer) || ts.isFunctionExpression(initializer))) return initializer.parameters.map(parameter => parameter.name.getText())
    }
  }
  return null
}

function packageSources(root: string): string[] {
  const packages = join(root, "packages")
  return readdirSync(packages, { withFileTypes: true })
    .filter(entry => entry.isDirectory())
    .flatMap((entry) => {
      const src = join(packages, entry.name, "src")
      try {
        return readdirSync(src, { recursive: true, withFileTypes: true })
          .filter(file => file.isFile() && /\.(?:ts|mts)$/.test(file.name) && !file.name.endsWith(".d.ts") && !/\.(?:test|spec)\./.test(file.name))
          .map(file => join(file.parentPath, file.name))
      }
      catch {
        return []
      }
    })
    .sort()
}

function fileCatalogs(root: string, file: string, source: ts.SourceFile, packages: ReadonlySet<string>): DiagnosticCatalog[] {
  const catalogs: DiagnosticCatalog[] = []
  const declaring = relative(join(root, "packages"), file).split(/[\\/]/)[0]!
  visit(source, (node) => {
    if (!ts.isCallExpression(node) || !ts.isIdentifier(node.expression) || !catalogCalls.has(node.expression.text)) return
    for (let parent = node.parent; parent; parent = parent.parent) {
      if (ts.isFunctionDeclaration(parent) && parent.name && catalogCalls.has(parent.name.text)) return
    }
    const options = resolveValue(node.arguments[0])
    if (!options || !ts.isObjectLiteralExpression(options)) throw new Error(`Cannot read diagnostic options in ${relative(root, file)}:${lineOf(source, node)}. Use a same-file object literal.`)
    const docsBase = stringValue(options.properties.find(property => ["docs", "docsBase"].includes(propertyName(property) ?? "")))
    const codesProperty = options.properties.find(property => propertyName(property) === "codes")
    const codes = resolveValue(propertyValue(codesProperty))
    if (!codes || !ts.isObjectLiteralExpression(codes)) throw new Error(`Cannot read diagnostic codes in ${relative(root, file)}:${lineOf(source, node)}. Use a same-file object literal.`)
    const found: DiagnosticCode[] = []
    let group: string | null = null
    for (const property of codes.properties) {
      const code = propertyName(property)
      if (!code || !codePattern.test(code) || !ts.isPropertyAssignment(property)) continue
      group = commentGroup(source, property) ?? group
      found.push({
        code,
        pkg: ownerPackage(code, packages) ?? declaring,
        file: relative(root, file),
        line: lineOf(source, property),
        ...diagnosticText(resolveValue(property.initializer)),
        group,
        docsBase,
        sites: [],
      })
    }
    catalogs.push({ file: relative(root, file), codes: found })
  })
  return catalogs
}

function resolveValue(value: ts.Expression | undefined, seen = new Set<ts.Expression>()): ts.Expression | null {
  if (!value || seen.has(value)) return null
  seen.add(value)
  if (ts.isParenthesizedExpression(value) || ts.isAsExpression(value) || ts.isSatisfiesExpression(value) || ts.isTypeAssertionExpression(value) || ts.isNonNullExpression(value)) return resolveValue(value.expression, seen)
  if (!ts.isIdentifier(value)) return value
  for (let scope = value.parent; scope; scope = scope.parent) {
    if (!ts.isSourceFile(scope) && !ts.isBlock(scope)) continue
    for (const statement of scope.statements) {
      if (!ts.isVariableStatement(statement)) continue
      const declaration = statement.declarationList.declarations.find(candidate => ts.isIdentifier(candidate.name) && candidate.name.text === value.text)
      if (declaration) return resolveValue(declaration.initializer, seen)
    }
  }
  return null
}

function propertyValue(property: ts.ObjectLiteralElementLike | undefined): ts.Expression | undefined {
  if (property && ts.isPropertyAssignment(property)) return property.initializer
  if (property && ts.isShorthandPropertyAssignment(property)) return property.name
  return undefined
}

function commentGroup(source: ts.SourceFile, node: ts.Node): string | null {
  const ranges = ts.getLeadingCommentRanges(source.text, node.pos) ?? []
  const comment = ranges.map(range => source.text.slice(range.pos, range.end)).filter(text => text.startsWith("//")).at(0)
  if (!comment) return null
  const sentence = comment.replace(/^\/\/\s*/, "").split(/\.(?:\s|$)/)[0]!.trim()
  return /^[A-Z][\w -]{2,40}$/.test(sentence) && /errors?$|diagnostics?$/i.test(sentence) ? sentence : null
}

function textOf(definition: ts.ObjectLiteralExpression, key: "why" | "fix"): string | null {
  const property = definition.properties.find(candidate => propertyName(candidate) === key)
  if (!property || !ts.isPropertyAssignment(property)) return null
  const strings: string[] = []
  visit(property.initializer, (node) => {
    if (ts.isStringLiteralLike(node) || ts.isTemplateExpression(node)) strings.push(templateText(node))
  })
  const best = strings.filter(text => text.trim().length > 0).sort((left, right) => placeholders(right) - placeholders(left) || right.length - left.length)[0]
  return best ?? null
}

function placeholders(text: string): number {
  return text.match(/<[^>]+>/g)?.length ?? 0
}

function messageOf(argument: ts.ObjectLiteralExpression): string | null {
  const property = argument.properties.find(candidate => propertyName(candidate) === "message")
  if (!property || !ts.isPropertyAssignment(property)) return null
  const value = property.initializer
  return ts.isStringLiteralLike(value) || ts.isTemplateExpression(value) ? templateText(value) : null
}

function templateText(node: ts.StringLiteralLike | ts.TemplateExpression): string {
  if (!ts.isTemplateExpression(node)) return node.text
  return node.head.text + node.templateSpans.map(span => `<${placeholderName(span.expression)}>${span.literal.text}`).join("")
}

function placeholderName(expression: ts.Expression): string {
  if (ts.isIdentifier(expression)) return expression.text
  if (ts.isPropertyAccessExpression(expression)) return expression.name.text
  if (ts.isCallExpression(expression) && expression.arguments.length === 1) return placeholderName(expression.arguments[0]!)
  if (ts.isParenthesizedExpression(expression) || ts.isAsExpression(expression) || ts.isNonNullExpression(expression)) return placeholderName(expression.expression)
  return "value"
}

function stringValue(property: ts.ObjectLiteralElementLike | undefined): string | null {
  const value = resolveValue(propertyValue(property))
  return value && ts.isStringLiteralLike(value) ? value.text : null
}

function propertyName(property: ts.ObjectLiteralElementLike): string | null {
  const name = property.name
  if (!name) return null
  if (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) return name.text
  return null
}

function lineOf(source: ts.SourceFile, node: ts.Node): number {
  return source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1
}

function visit(node: ts.Node, callback: (node: ts.Node) => void): void {
  callback(node)
  ts.forEachChild(node, child => visit(child, callback))
}
