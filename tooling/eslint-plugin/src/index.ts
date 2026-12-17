import type { TSESTree } from "@typescript-eslint/utils"
import type { ESLint, Rule, Scope } from "eslint"
// Types only, on purpose: this plugin never imports a runtime value from `typescript` (ADR-0003;
// TS 7 has no classic compiler API). One value import makes `tsdown` bundle the whole compiler
// into `dist` — `typescript` is a devDependency here — which only `pnpm run pack:check` caught.
import type { Node as TSNode, Program, TypeChecker, TypeReference } from "typescript"

// The AST traversal below intentionally sits at the boundary between ESLint's and
// TypeScript's node universes: the casts are each guarded by structural checks, and the
// eslint/ts enums are compared by literal value. File-scoped oxlint disables cover those
// inherent patterns (ADR-0003).
// oxlint-disable typescript/no-unsafe-type-assertion, typescript/no-unsafe-enum-comparison, typescript/no-unsafe-enum-assignment, typescript/consistent-type-imports -- guarded AST-universe casts in a lint-rule implementation

const RESULT_TYPE_NAMES = new Set(["Result", "AsyncResult", "Ok", "Err"])

type Services = {
  checker: TypeChecker
  toTSNode: (n: TSESTree.Node) => TSNode
}

/** The rule's type services, or `undefined` when the parser supplies no program: without
 * `parserOptions` typescript-eslint sets `program` to `null`, and the type-aware rules
 * (`must-use-result`, `no-instanceof-tagged-error`) must then report nothing instead of
 * crashing. A scope-based rule (`no-try-around-redirect`) never consults this. */
function services(context: Rule.RuleContext): Services | undefined {
  const parserServices = context.sourceCode.parserServices
  if (parserServices === undefined || parserServices.program == null) return undefined
  const program: Program = parserServices.program
  return {
    checker: program.getTypeChecker(),
    toTSNode: (n) => parserServices.esTreeNodeToTSNodeMap.get(n)
  }
}

type TSType = ReturnType<TypeChecker["getTypeAtLocation"]>

/** The members of a union type, or the type itself. */
const unionParts = (type: TSType): ReadonlyArray<TSType> => (type.isUnion() ? type.types : [type])

/** True when `type` is (a union containing) a type whose symbol/alias name is in `names`. */
function namedIn(type: TSType, names: ReadonlySet<string>): boolean {
  return unionParts(type).some((part) => {
    const name = part.aliasSymbol?.name ?? part.symbol?.name
    return name !== undefined && names.has(name)
  })
}

/** True when the node's type is (a union containing) `Result` or `AsyncResult`, or a promise or
 * other thenable of one (#105): `Promise<Result<…>>` spelled without the `AsyncResult` alias, an
 * `async` function's return, `PromiseLike<Result<…>>`. A `Promise<number>` is not matched; floating
 * non-Result promises are `no-floating-promises`' job. */
function isResultType(context: Rule.RuleContext, node: TSESTree.Node): boolean {
  const svc = services(context)
  if (svc === undefined) return false
  const type = svc.checker.getTypeAtLocation(svc.toTSNode(node))
  if (namedIn(type, RESULT_TYPE_NAMES)) return true
  return unionParts(type).some((part) => {
    if (part.getProperty("then") === undefined) return false
    const awaited = svc.checker.getAwaitedType(part)
    return awaited !== undefined && awaited !== part && namedIn(awaited, RESULT_TYPE_NAMES)
  })
}

/** How many "is-a" hops the `ErrorFactory` walk may take: union/intersection members, a type
 * alias's declared type, an interface base type, a declared-type fallback for the checker's
 * base-less instantiation views, a type parameter's constraint. The final `ErrorFactory`
 * inspection itself needs depth ≥ 1, so the usable budget is 4 interface-`extends` hops above
 * the factory; plain alias chains resolve to the underlying instantiation and cost no depth,
 * while a constraint reached through an interface costs two (view + declared type). The bound
 * exists because recursive type aliases and mutually recursive interfaces are legal TypeScript
 * and generic instantiations can nest — real factories sit one or two hops deep, so 5 is
 * generous headroom without unbounded cost on a rule that runs repo-wide (#124). */
const FACTORY_WALK_DEPTH = 5

/** True when `type` — through unions and intersections, a type alias, interface base types
 * (recovered from the declared type when the checker hands back a base-less view), or a type
 * parameter's constraint, at most `FACTORY_WALK_DEPTH` hops — contains a type whose symbol is
 * named `ErrorFactory`. Matching is by declared name, so a user type literally named
 * `ErrorFactory` counts too (same family as `must-use-result`'s name matching). Property types
 * are not walked ("has-a" is not "is-a"), and symbol-less types (`any`, `unknown`) do not match. */
function containsErrorFactory(checker: TypeChecker, type: TSType, depth: number): boolean {
  if (depth === 0) return false
  if (type.symbol?.name === "ErrorFactory") return true
  if (type.isUnion() || type.isIntersection()) {
    return type.types.some((part) => containsErrorFactory(checker, part, depth - 1))
  }
  // `type AppFactory = ErrorFactory<…>`: the alias name would shadow the underlying symbol
  // (`aliasSymbol` is set even when the target type's own symbol carries the name), so unwrap
  // to the alias's declared type. A generic alias (`type FactoryOf<P> = ErrorFactory<'App', P>`)
  // reaches only this branch — its symbol is the alias, not the interface. An indexed-access
  // type spelled on a value (`type M = E2['NotFound']` without `typeof`) is NOT resolved: TS
  // rejects the value-as-type spelling (2749) into an `any` whose aliasSymbol is the
  // indexed-into object and whose own symbol is undefined, so neither the name match nor the
  // declared-type fallback below sees the factory. A well-formed indexed access
  // (`Obj['NotFound']` on a type, `typeof E2['NotFound']`) resolves to the factory
  // instantiation and is matched by name.
  if (type.aliasSymbol !== undefined) {
    if (containsErrorFactory(checker, checker.getDeclaredTypeOfSymbol(type.aliasSymbol), depth - 1)) return true
  }
  // `interface AppFactory extends ErrorFactory<…>`: walk the base types; `getBaseTypes` returns
  // undefined for types that are not classes or interfaces.
  const bases = type.getBaseTypes() ?? []
  if (bases.some((base) => containsErrorFactory(checker, base, depth - 1))) return true
  // TS 6.0.3 view quirk: the apparent type of a type parameter constrained to an interface —
  // and an interface part of an intersection constraint — is an instantiation reference whose
  // `getBaseTypes()` is empty; the extends clause lives only on the interface's declared type
  // (`getDeclaredTypeOfSymbol` keeps it). Walk that declared type so `T extends Fc` (interface
  // extending the factory), two-level chains, and `T extends Fc & { extra: number }` resolve.
  // Symbol-less types (`any`, `unknown`, anonymous objects, indexed access on a value) are
  // skipped, and for a type parameter `getDeclaredTypeOfSymbol` returns the type parameter
  // itself, so the `declared !== type` guard leaves those to the constraint branch below
  // without a redundant walk. Depth decreases on every hop, so the budget above still
  // terminates circular shapes. (The absence of a negative `isTypeParameter()` guard here is
  // deliberate: TS 7 narrows a `this is` guard's false branch — through aliased boolean
  // conditions too — to `never` for the all-optional TypeParameter interface, and property
  // access on `never` fails to compile.)
  if (bases.length === 0 && type.symbol !== undefined) {
    const declared = checker.getDeclaredTypeOfSymbol(type.symbol)
    if (declared !== type && containsErrorFactory(checker, declared, depth - 1)) return true
  }
  // `function g<T extends ErrorFactory<…>>(f: T)`: a type parameter's apparent type is its
  // constraint — for an interface constraint, the base-less instantiation view that the
  // declared-type fallback above recovers (`checker.getConstraintOfTypeParameter` is not in
  // the public API); the depth bound also terminates circular constraints (`T extends T`,
  // mutually constrained `T`/`U`).
  if (type.isTypeParameter()) {
    const constraint = checker.getApparentType(type)
    if (constraint !== type && containsErrorFactory(checker, constraint, depth - 1)) return true
  }
  return false
}

/** True when the node's type contains an `ErrorFactory` through any "is-a" relationship. */
function isErrorFactoryType(context: Rule.RuleContext, node: TSESTree.Node): boolean {
  const svc = services(context)
  if (svc === undefined) return false
  return containsErrorFactory(svc.checker, svc.checker.getTypeAtLocation(svc.toTSNode(node)), FACTORY_WALK_DEPTH)
}

// ---------------------------------------------------------------------------
// must-use-result
// ---------------------------------------------------------------------------

const RESULT_PRODUCING_SHAPES = new Set<string>([
  "CallExpression",
  "AwaitExpression",
  "ConditionalExpression",
  "ChainExpression",
  "LogicalExpression"
])

const mustUseResult: Rule.RuleModule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Flags discarded Result/AsyncResult expressions, including un-awaited promises of a Result — TypeScript does not force consumption",
      recommended: false
    },
    schema: [],
    messages: {
      mustUse:
        "A Result was discarded. Handle both branches (match/matchTag), unwrap explicitly (unwrapOr), or return it."
    }
  },
  create(context) {
    return {
      ExpressionStatement(node): void {
        const expr = node.expression
        // Restrict to expression shapes that plausibly produce a Result; skips directives,
        // assignments (their expression type is the assigned value) and `void` (explicit
        // discard). `svc?.save()` is a ChainExpression and `flag && save()` a
        // LogicalExpression; both are typed as a union that still contains the Result.
        if (!RESULT_PRODUCING_SHAPES.has(expr.type)) return
        if (isResultType(context, expr as TSESTree.Node)) {
          context.report({ node, messageId: "mustUse" })
        }
      }
    }
  }
}

// ---------------------------------------------------------------------------
// no-try-around-redirect
// ---------------------------------------------------------------------------

/** Calls that throw a Next.js control-flow sentinel, by module and exported name. The suite's
 * loader helpers call `notFound()`/`forbidden()`/`redirect()` for a matching tag (report §5.1). */
const SENTINELS: ImportTable = new Map([
  ["next/navigation", new Set(["redirect", "permanentRedirect", "notFound", "forbidden", "unauthorized"])],
  ["@friday-friday/next", new Set(["orNotFound", "orForbidden", "orRedirect"])]
])

/** Calls that rethrow a sentinel they are handed: Next's documented remedy and the suite's
 * cause-chain-walking wrapper around it. */
const REMEDIES: ImportTable = new Map([
  ["next/navigation", new Set(["unstable_rethrow"])],
  ["@friday-friday/next", new Set(["nextRethrow"])]
])

type ImportTable = ReadonlyMap<string, ReadonlySet<string>>

const FUNCTION_TYPES = new Set<string>(["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"])
const EXIT_TYPES = new Set<string>(["ReturnStatement", "ThrowStatement", "BreakStatement", "ContinueStatement"])

/** Resolves `id` through the scope chain to the binding it refers to. */
function resolve(context: Rule.RuleContext, id: TSESTree.Identifier): Scope.Variable | undefined {
  for (let scope: Scope.Scope | null = context.sourceCode.getScope(id); scope !== null; scope = scope.upper) {
    const variable = scope.set.get(id.name)
    if (variable !== undefined) return variable
  }
  return undefined
}

/** The import a callee refers to: `name()` / `alias()` for a named import, `ns.name()` for a
 * namespace import. `undefined` for anything that is not a module import (locals, params, globals). */
function importedCallee(
  context: Rule.RuleContext,
  callee: TSESTree.Node
): { source: string; name: string } | undefined {
  const binding = (id: TSESTree.Identifier): { decl: TSESTree.ImportDeclaration; spec: TSESTree.Node } | undefined => {
    const def = resolve(context, id)?.defs[0]
    if (def?.type !== "ImportBinding") return undefined
    return { decl: def.parent as unknown as TSESTree.ImportDeclaration, spec: def.node as unknown as TSESTree.Node }
  }
  if (callee.type === "Identifier") {
    const b = binding(callee)
    if (b === undefined || b.spec.type !== "ImportSpecifier") return undefined
    const imported = b.spec.imported
    return { source: b.decl.source.value, name: imported.type === "Identifier" ? imported.name : imported.value }
  }
  if (
    callee.type === "MemberExpression" && !callee.computed && callee.object.type === "Identifier" &&
    callee.property.type === "Identifier"
  ) {
    const b = binding(callee.object)
    if (b === undefined || b.spec.type !== "ImportNamespaceSpecifier") return undefined
    return { source: b.decl.source.value, name: callee.property.name }
  }
  return undefined
}

function calls(context: Rule.RuleContext, node: TSESTree.Node, table: ImportTable): string | undefined {
  if (node.type !== "CallExpression") return undefined
  const target = importedCallee(context, node.callee)
  return target !== undefined && table.get(target.source)?.has(target.name) === true ? target.name : undefined
}

/** Visits `node`'s descendants (never `parent` back-references), stopping where `enter` returns false. */
function walk(node: TSESTree.Node, enter: (n: TSESTree.Node) => boolean): void {
  if (!enter(node)) return
  for (const key of Object.keys(node)) {
    if (key === "parent") continue
    const value = (node as unknown as Record<string, unknown>)[key]
    for (const child of Array.isArray(value) ? value : [value]) {
      if (child !== null && typeof child === "object" && "type" in child) walk(child as TSESTree.Node, enter)
    }
  }
}

/** True when `stmt` can leave the catch block before a later statement runs (exits inside
 * nested functions don't count). Statements that throw through a call are not modelled. */
function canExit(stmt: TSESTree.Statement): boolean {
  let found = false
  walk(stmt, (n) => {
    if (EXIT_TYPES.has(n.type)) found = true
    return !found && !FUNCTION_TYPES.has(n.type)
  })
  return found
}

/**
 * True when the catch clause re-raises whatever it caught on every path: some top-level
 * statement is `throw e` or a remedy call on `e` (alias- and namespace-aware), and no earlier
 * statement can leave the block. ADR-0003: the remedy runs first, `throw e` is the escape hatch.
 */
function catchRethrows(context: Rule.RuleContext, handler: TSESTree.CatchClause): boolean {
  const param = handler.param
  if (param?.type !== "Identifier") return false
  const isParam = (n: TSESTree.Node | undefined): boolean => n?.type === "Identifier" && n.name === param.name
  for (const stmt of handler.body.body) {
    if (stmt.type === "ThrowStatement" && isParam(stmt.argument)) return true
    if (
      stmt.type === "ExpressionStatement" && calls(context, stmt.expression, REMEDIES) !== undefined &&
      stmt.expression.type === "CallExpression" && isParam(stmt.expression.arguments[0])
    ) return true
    if (canExit(stmt)) return false
  }
  return false
}

/**
 * Sentinel calls that run synchronously inside `block`: function bodies are skipped (they run
 * later, outside the try), and a nested try that swallows is left to its own report, while one
 * whose catch rethrows passes its block's sentinels through to the enclosing try.
 */
function sentinelCalls(context: Rule.RuleContext, block: TSESTree.Node): Array<{ node: TSESTree.Node; name: string }> {
  const found: Array<{ node: TSESTree.Node; name: string }> = []
  walk(block, (n) => {
    if (FUNCTION_TYPES.has(n.type)) return false
    if (n.type === "TryStatement" && n.handler !== null && n !== block) {
      if (catchRethrows(context, n.handler)) found.push(...sentinelCalls(context, n.block))
      found.push(...sentinelCalls(context, n.handler.body))
      if (n.finalizer !== null) found.push(...sentinelCalls(context, n.finalizer))
      return false
    }
    const name = calls(context, n, SENTINELS)
    if (name !== undefined) found.push({ node: n, name })
    return true
  })
  return found
}

const noTryAroundRedirect: Rule.RuleModule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "redirect()/notFound()/forbidden()/unauthorized() (and the suite's orNotFound/orForbidden/orRedirect) inside a `try` whose catch swallows — they throw Next.js control-flow sentinels",
      recommended: false
    },
    schema: [],
    messages: {
      noTryAround:
        "'{{name}}()' throws a Next.js control-flow sentinel that this catch swallows. Call it outside the try, or start the catch with unstable_rethrow(e) / nextRethrow(e) (or throw e)."
    }
  },
  create(context) {
    return {
      // Only the try block is guarded by its own catch: the finalizer and the catch body are
      // not, and a try without a catch swallows nothing (report §5.1, ADR-0003).
      TryStatement(node): void {
        const t = node as unknown as TSESTree.TryStatement
        if (t.handler === null || catchRethrows(context, t.handler)) return
        for (const call of sentinelCalls(context, t.block)) {
          context.report({
            node: call.node as unknown as Rule.Node,
            messageId: "noTryAround",
            data: { name: call.name }
          })
        }
      }
    }
  }
}

// ---------------------------------------------------------------------------
// no-instanceof-tagged-error
// ---------------------------------------------------------------------------

const noInstanceofTaggedError: Rule.RuleModule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "`instanceof` fails across duplicate module copies — tagged errors are plain data; use the factory's structural `.is()` guard. The right-hand side is flagged when its type contains an `ErrorFactory` (matched by declared name) as a union or intersection member, through a type alias, as an interface base type — at most 4 interface-`extends` hops — or as a type parameter's constraint (directly, through an interface that extends it, through a type alias, or as a union or intersection member); not matched: a structurally identical but differently named object type, a real `Error` class, an `any`/`unknown` right-hand side, and an indexed-access type (alias or direct annotation) spelled on a value — a type error that resolves to `any`; the well-formed `Obj['NotFound']` / `typeof E2['NotFound']` spellings resolve to the factory and are matched",
      recommended: false
    },
    schema: [],
    messages: {
      noInstanceof:
        "Tagged errors are plain data — `instanceof` fails across duplicate module copies. Use the factory's structural `.is()` guard instead."
    }
  },
  create(context) {
    return {
      BinaryExpression(node): void {
        if (node.operator !== "instanceof") return
        // The right-hand side's type decides, not its syntax (#124): identifier, member (dot,
        // computed, optional-chained, namespace-imported) or alias — spelling is irrelevant;
        // `containsErrorFactory` flags a type that contains an `ErrorFactory` through a union
        // or intersection member, a type alias, an interface base type, or a type parameter's
        // constraint (directly, through an interface that extends the factory, through a type
        // alias, as a union or intersection member). Known limits, each pinned by a test: an
        // indexed-access type (alias `type M = E2['NotFound']` or direct annotation
        // `declare const F: E2['NotFound']`) is not resolved — TS rejects the value-as-type
        // spelling (2749) into an `any` aliased to the indexed-into object, while the
        // well-formed `Obj['NotFound']` / `typeof E2['NotFound']` spellings resolve to the
        // factory and are matched — and a structurally identical but differently named object
        // type is not a factory. Also not matched: a real `Error` class (bare or behind a
        // member), an `any`/`unknown` right-hand side, and "has-a" holders (an object with a
        // factory property is not itself a factory). Matching is by declared name, so a user
        // type literally named `ErrorFactory` counts.
        if (isErrorFactoryType(context, node.right as unknown as TSESTree.Node)) {
          context.report({ node, messageId: "noInstanceof" })
        }
      }
    }
  }
}

// ---------------------------------------------------------------------------
// no-inferred-required-error-props
// ---------------------------------------------------------------------------

/** The one import this rule watches: core's factory builder. */
const TAGGED_ERROR_IMPORTS: ImportTable = new Map([["@friday-friday/core", new Set(["taggedError"])]])

/** The props of the factory type `node` builds, `[]` when there are none (or the type is not
 * an `ErrorFactory`). TS cannot reject `taggedError(<fixed tag>)()` at the call, so core's
 * fixed-tag overload swaps an omitted or empty `P` for the tag's REQUIRED props in the result
 * (ADR-0005: `ValidationFailure`'s `issues`). This rule only reaches builds without type
 * arguments, where that props type is either `{}` (nothing to demand) or the swapped mapped
 * type, whose keys are all required — so every property of the second type argument counts
 * (#123). */
function requiredProps(context: Rule.RuleContext, node: TSESTree.Node): ReadonlyArray<string> {
  const svc = services(context)
  if (svc === undefined) return []
  const { checker } = svc
  const type = checker.getTypeAtLocation(svc.toTSNode(node))
  const name = type.aliasSymbol?.name ?? type.symbol?.name
  if (name !== "ErrorFactory") return []
  const args = checker.getTypeArguments(type as TypeReference)
  const props = args.length >= 2 ? checker.getPropertiesOfType(args[1]!) : []
  return props.map((p) => p.name)
}

const noInferredRequiredErrorProps: Rule.RuleModule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "A `taggedError(<tag>)()` built with NO props type is only sound for a fixed tag that requires none — TypeScript cannot reject the call (a default-less `P` falls back to its constraint), so this flags builds whose inferred props still carry a required prop (ADR-0005, #123)",
      recommended: false
    },
    schema: [],
    messages: {
      noInferred:
        "This factory was built with no props type, and the inferred props still require {{props}} (ADR-0005). Write the props type explicitly: taggedError(\"<tag>\")<{ ... }>()."
    }
  },
  create(context) {
    return {
      CallExpression(node): void {
        // Only the outer call of `taggedError(<tag>)()`. An explicit props type (`<P>`) is the
        // fix, so its presence makes the call valid whatever the tag requires. TSESTree v8 drops
        // `typeArguments`, so the check reads it off the TypeScript node.
        const callee = node.callee
        if (callee.type !== "CallExpression") return
        const svc = services(context)
        if (svc === undefined) return
        const tsNode = svc.toTSNode(node as unknown as TSESTree.Node)
        if ("typeArguments" in tsNode && tsNode.typeArguments !== undefined) return
        if (calls(context, callee as unknown as TSESTree.Node, TAGGED_ERROR_IMPORTS) === undefined) return
        const required = requiredProps(context, node as unknown as TSESTree.Node)
        if (required.length > 0) {
          context.report({ node, messageId: "noInferred", data: { props: required.join(", ") } })
        }
      }
    }
  }
}

const rules: Record<string, Rule.RuleModule> = {
  "must-use-result": mustUseResult,
  "no-try-around-redirect": noTryAroundRedirect,
  "no-instanceof-tagged-error": noInstanceofTaggedError,
  "no-inferred-required-error-props": noInferredRequiredErrorProps
}

const plugin: ESLint.Plugin = {
  meta: { name: "@friday-friday/eslint-plugin", version: "0.0.0" },
  rules
}

/**
 * The ESLint plugin: `meta` (`@friday-friday/eslint-plugin`) and its four rules —
 * `must-use-result`, `no-try-around-redirect`, `no-instanceof-tagged-error`,
 * `no-inferred-required-error-props` (ADR-0003). Every rule is `recommended: false`: there is no
 * preset, so enable them by name (`"@friday-friday/must-use-result": "error"`). The type-aware
 * rules need typescript-eslint's parser with type information; the README shows the config.
 */
export default plugin
