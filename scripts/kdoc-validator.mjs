// KDoc V1 shared validator (TS side of P0-T005).
// Layer 1: structure via the formal schema.json compiled with Ajv (2020-12, strict).
// Layer 2: document-local duplicate block IDs, only after the structure passes.
// It never decides business validity: referenced entities, approval state and
// permissions stay with later domain services.
// The Go validator lives in github.com/jacktea/kdoc/kdoc and implements the
// same layers and message templates.
import { Buffer } from "node:buffer";
import { readFileSync } from "node:fs";
import { Ajv2020 } from "ajv/dist/2020.js";
import { compileKDoc, schemaPath } from "./kdoc-contract.mjs";

export const VERDICT_VALID = "valid";
export const VERDICT_INVALID = "invalid";

export const MAX_STRUCTURAL_NESTING_DEPTH = 3;

export const STRUCTURAL_CONTAINERS = new Set([
  "details",
  "tabs",
  "callout",
  "steps",
  "table",
  "blockquote",
  "columns",
]);

/**
 * Called after structural validation. Pointers identify the first mark in an
 * occurrence or the exact later mark that violates the occurrence contract.
 * @param {unknown} document
 */
export function inspectDocumentLinks(document) {
  /** @type {Map<string, {occurrenceId: string, documentId: string, blockId?: string, sourceBlockId: string, pointer: string}>} */
  const occurrences = new Map();
  /** @type {Issue[]} */
  const issues = [];

  /** @param {any} node @param {string} path */
  function walk(node, path) {
    /** @type {{occurrenceId: string, documentId: string, blockId?: string, sourceBlockId: string, pointer: string} | undefined} */
    let previous;
    node.content?.forEach(
      (/** @type {any} */ child, /** @type {number} */ childIndex) => {
        const childPath = path + "/content/" + childIndex;
        const marks = child.marks ?? [];
        const index = marks.findIndex(
          (/** @type {any} */ mark) => mark.type === "documentLink",
        );
        const attrs = marks[index]?.attrs;
        if (node.id && attrs) {
          const pointer = childPath + "/marks/" + index;
          const { occurrenceId, documentId, blockId } = attrs;
          const seen = occurrences.get(occurrenceId);
          if (
            marks.some(
              (/** @type {any} */ mark, /** @type {number} */ i) =>
                mark.type === "link" ||
                (mark.type === "documentLink" && i !== index),
            )
          ) {
            issues.push({
              path: pointer,
              code: "document_link_overlap",
              message: "text cannot carry overlapping links",
            });
          }
          if (!seen) {
            occurrences.set(occurrenceId, {
              ...attrs,
              sourceBlockId: node.id,
              pointer,
            });
          } else if (
            previous !== seen ||
            seen.documentId !== documentId ||
            seen.blockId !== blockId
          ) {
            issues.push({
              path: pointer + "/attrs/occurrenceId",
              code: "document_link_occurrence",
              message:
                "document link ID must identify one contiguous range with one target",
            });
          }
          previous = occurrences.get(occurrenceId);
        } else {
          previous = undefined;
        }
        walk(child, childPath);
      },
    );
  }

  walk(/** @type {any} */ (document), "");
  return { occurrences, issues };
}

/**
 * Inspect structural container nesting constraints on a structurally valid KDoc document.
 * @param {unknown} document
 * @returns {Issue[]}
 */
export function nestingIssues(document) {
  /** @type {Issue[]} */
  const issues = [];

  /**
   * @param {unknown} raw
   * @param {string} path
   * @param {boolean} inTable
   * @param {boolean} inTabs
   * @param {boolean} inColumns
   * @param {number} depth
   */
  function walk(raw, path, inTable, inTabs, inColumns, depth) {
    if (raw === null || typeof raw !== "object") return;
    const node = /** @type {{type?: string, content?: unknown[]}} */ (raw);
    const type = typeof node.type === "string" ? node.type : "";
    const nextDepth = STRUCTURAL_CONTAINERS.has(type) ? depth + 1 : depth;

    if (type === "table" && inTable) {
      issues.push({
        path,
        code: "nested_table",
        message: "tables cannot be nested inside another table",
      });
    }
    if (type === "tabs" && inTabs) {
      issues.push({
        path,
        code: "nested_tabs",
        message: "tabs cannot be nested inside another tabs block",
      });
    }
    if (type === "columns" && inColumns) {
      issues.push({
        path,
        code: "nested_columns",
        message: "columns cannot be nested inside another columns block",
      });
    }
    if (type === "columns" && inTable) {
      issues.push({
        path,
        code: "columns_in_table",
        message: "columns cannot be nested inside a table",
      });
    }
    if (
      STRUCTURAL_CONTAINERS.has(type) &&
      nextDepth > MAX_STRUCTURAL_NESTING_DEPTH
    ) {
      issues.push({
        path,
        code: "max_nesting_depth",
        message: `structural containers cannot be nested deeper than ${MAX_STRUCTURAL_NESTING_DEPTH} levels`,
      });
    }

    if (!Array.isArray(node.content)) return;
    const nextInTable = inTable || type === "table";
    const nextInTabs = inTabs || type === "tabs";
    const nextInColumns = inColumns || type === "columns";
    for (let index = 0; index < node.content.length; index += 1) {
      walk(
        node.content[index],
        `${path}/content/${index}`,
        nextInTable,
        nextInTabs,
        nextInColumns,
        nextDepth,
      );
    }
  }

  walk(document, "", false, false, false, 0);
  return issues;
}

/** @typedef {{path: string, code: string, message: string}} Issue */

/**
 * @param {string} pointer
 * @returns {(issue: Issue) => Issue}
 */
const prefixPath = (pointer) => (issue) => ({
  ...issue,
  path: pointer + issue.path,
});

/**
 * @param {any} value
 * @param {string} pointer
 * @returns {any}
 */
function pointerGet(value, pointer) {
  if (pointer === "") return value;
  const tokens = pointer
    .split("/")
    .slice(1)
    .map((token) => token.replace(/~1/g, "/").replace(/~0/g, "~"));
  let current = value;
  for (const token of tokens) {
    if (current === null || typeof current !== "object") return undefined;
    current = current[token];
  }
  return current;
}

/** @param {string} token */
const escapeToken = (token) => token.replace(/~/g, "~0").replace(/\//g, "~1");

/** @param {string} a @param {string} b */
const compareUtf8 = (a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b));

/**
 * JSON Pointer order: digit-only segments first, by integer value, then raw
 * token bytes for ties; other segments by UTF-8 bytes; shorter prefix first.
 * Compare digits as strings to avoid precision loss and integer overflow.
 * Must stay identical to comparePaths in pkg/kdoc.
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
export function comparePaths(a, b) {
  /** @type {(pointer: string) => string[]} */
  const split = (pointer) =>
    pointer === "" ? [] : pointer.slice(1).split("/");
  const left = split(a);
  const right = split(b);
  for (let i = 0; i < Math.min(left.length, right.length); i += 1) {
    const x = left[i];
    const y = right[i];
    const xNumeric = /^\d+$/.test(x);
    const yNumeric = /^\d+$/.test(y);
    if (xNumeric !== yNumeric) return xNumeric ? -1 : 1;
    let order = 0;
    if (xNumeric && yNumeric) {
      const px = x.replace(/^0+/, "");
      const py = y.replace(/^0+/, "");
      order = px.length - py.length || compareUtf8(px, py);
    }
    if (order === 0) order = compareUtf8(x, y);
    if (order !== 0) return order;
  }
  return left.length - right.length;
}

/**
 * @param {Issue[]} issues
 * @returns {Issue[]}
 */
export function sortIssues(issues) {
  return issues.sort(
    (a, b) =>
      comparePaths(a.path, b.path) ||
      compareUtf8(a.code, b.code) ||
      compareUtf8(a.message, b.message),
  );
}

/**
 * Ajv error -> normalized issue. The message templates must stay identical to
 * the Go implementation; unhandled keywords fail closed instead of guessing.
 * @param {any} error
 * @returns {Issue}
 */
function toIssue(error) {
  const params = error.params ?? {};
  /** @type {(path: string, message: string) => Issue} */
  const issue = (path, message) => ({
    path,
    code: "schema",
    message,
  });
  switch (error.keyword) {
    case "required":
      return issue(
        error.instancePath,
        `must have required property '${params.missingProperty}'`,
      );
    case "additionalProperties":
      return issue(
        `${error.instancePath}/${escapeToken(params.additionalProperty)}`,
        "unexpected property",
      );
    case "type":
      return issue(error.instancePath, `must be ${params.type}`);
    case "const":
      return issue(error.instancePath, "must be equal to constant");
    case "enum":
      return issue(error.instancePath, "must be one of the allowed values");
    case "pattern":
      return issue(
        error.instancePath,
        `must match pattern '${params.pattern}'`,
      );
    case "minimum":
      return issue(error.instancePath, `must be >= ${params.limit}`);
    case "maximum":
      return issue(error.instancePath, `must be <= ${params.limit}`);
    case "minItems":
      return issue(
        error.instancePath,
        `must have at least ${params.limit} items`,
      );
    case "maxItems":
      return issue(
        error.instancePath,
        `must have at most ${params.limit} items`,
      );
    case "minLength":
      return issue(
        error.instancePath,
        `must have at least ${params.limit} characters`,
      );
    case "maxLength":
      return issue(
        error.instancePath,
        `must have at most ${params.limit} characters`,
      );
    default:
      throw new Error(
        `Unhandled Ajv keyword '${error.keyword}' at '${error.instancePath}'`,
      );
  }
}

/**
 * Resolve "#/$defs/name" fragment refs against the root schema.
 * @param {any} schema
 * @param {string} ref
 * @returns {any}
 */
function resolveRef(schema, ref) {
  if (!ref.startsWith("#/")) throw new Error(`Unsupported $ref '${ref}'`);
  let current = schema;
  for (const token of ref
    .slice(2)
    .split("/")
    .map((t) => t.replace(/~1/g, "/").replace(/~0/g, "~"))) {
    current = current?.[token];
  }
  if (current === undefined) throw new Error(`Unresolvable $ref '${ref}'`);
  return current;
}

/**
 * @param {any} root
 * @param {any} branch
 * @returns {any}
 */
const resolveBranch = (root, branch) =>
  branch?.$ref ? resolveRef(root, branch.$ref) : branch;

/**
 * @param {any} resolvedBranch
 * @returns {string | null}
 */
const branchDiscriminator = (resolvedBranch) => {
  const properties = resolvedBranch?.properties ?? {};
  if (properties.type?.const !== undefined) return "type";
  if (properties.provider?.const !== undefined) return "provider";
  return null;
};

/**
 * @param {any} resolvedBranch
 * @param {string} key
 * @returns {any}
 */
const branchConst = (resolvedBranch, key) =>
  resolvedBranch?.properties?.[key]?.const;

/**
 * Recursively flatten pure `oneOf` wrapper branches (for example root
 * `content.items = oneOf[$defs/section, $defs/block]`) while guarding against
 * cyclic `$ref` chains. Must stay identical to flattenOneOfBranches in
 * pkg/kdoc/kdoc.go.
 * @param {any} root
 * @param {any[]} branches
 * @param {Set<string>} [seenRefs]
 * @returns {any[]}
 */
function flattenOneOfBranches(root, branches, seenRefs = new Set()) {
  /** @type {any[]} */
  const flat = [];
  for (const branch of branches) {
    let resolved = branch;
    let nextSeen = seenRefs;
    if (branch?.$ref) {
      if (seenRefs.has(branch.$ref)) continue;
      nextSeen = new Set(seenRefs);
      nextSeen.add(branch.$ref);
      resolved = resolveRef(root, branch.$ref);
    }
    if (
      resolved !== null &&
      typeof resolved === "object" &&
      Array.isArray(resolved.oneOf) &&
      Object.keys(resolved).length === 1
    ) {
      flat.push(...flattenOneOfBranches(root, resolved.oneOf, nextSeen));
    } else {
      flat.push(branch);
    }
  }
  return flat;
}

/**
 * All oneOf branches in schema.json discriminate on a const under "type" or
 * "provider"; return that key when every branch carries a unique value for it.
 * @param {any} root
 * @param {any[]} branches
 * @returns {string | null}
 */
function discriminatorKey(root, branches) {
  const flat = flattenOneOfBranches(root, branches);
  /** @type {string | null} */
  let key = null;
  const seen = new Set();
  for (const branch of flat) {
    const resolved = resolveBranch(root, branch);
    const branchKey = branchDiscriminator(resolved);
    if (!branchKey || (key !== null && key !== branchKey)) return null;
    const constant = branchConst(resolved, branchKey);
    if (seen.has(constant)) return null;
    seen.add(constant);
    key = branchKey;
  }
  return key;
}

/**
 * Ajv reports schemaPath relative to the compiled schema root (which changes
 * inside $refs), so oneOf sites are located by walking the schema along the
 * instance path and the data in parallel instead. Fragment refs always
 * resolve against the root schema.
 * @param {any} root
 * @param {any} start
 * @param {any} data
 * @param {string} instancePath
 * @returns {any[]}
 */
function resolveOneOf(root, start, data, instancePath) {
  let current = start.$ref ? resolveRef(root, start.$ref) : start;
  let value = data;
  const tokens =
    instancePath === ""
      ? []
      : instancePath
          .slice(1)
          .split("/")
          .map((t) => t.replace(/~1/g, "/").replace(/~0/g, "~"));
  /**
   * @param {any} schema
   * @param {any} node
   * @returns {any}
   */
  const descendOneOf = (schema, node) => {
    const flat = flattenOneOfBranches(root, schema.oneOf);
    const key = discriminatorKey(root, flat);
    if (node === null || typeof node !== "object" || !key) return undefined;
    const wanted = node[key];
    for (const branch of flat) {
      const resolved = resolveBranch(root, branch);
      if (branchConst(resolved, key) === wanted) return branch;
    }
    return undefined;
  };
  for (const rawToken of tokens) {
    current = current.$ref ? resolveRef(root, current.$ref) : current;
    if (Array.isArray(current.oneOf)) {
      const branch = descendOneOf(current, value);
      if (branch === undefined)
        throw new Error(
          `Cannot descend oneOf at '${instancePath}' without a matching branch`,
        );
      current = branch;
    }
    const token = rawToken;
    const numeric = /^\d+$/.test(token);
    if (numeric && current.items !== undefined) {
      current = current.items;
      value = value?.[token];
    } else if (!numeric && current.properties?.[token] !== undefined) {
      current = current.properties[token];
      value = value?.[token];
    } else {
      throw new Error(
        `Cannot walk schema token '${token}' of '${instancePath}'`,
      );
    }
  }
  current = current.$ref ? resolveRef(root, current.$ref) : current;
  if (!Array.isArray(current.oneOf))
    throw new Error(`No oneOf at instance path '${instancePath}'`);
  return current.oneOf;
}

/**
 * Create a validator bound to the formal KDoc schema.
 * @param {any} [schema]
 */
export function createKDocValidator(
  schema = JSON.parse(readFileSync(schemaPath, "utf8")),
) {
  const validateRoot = compileKDoc(schema);
  const branchAjv = new Ajv2020({
    strict: true,
    allErrors: true,
    ownProperties: true,
  });
  /** @type {WeakMap<any[], any[]>} */
  const branchCache = new WeakMap();
  /** @type {WeakMap<any[], any[]>} */
  const flatBranchCache = new WeakMap();

  /**
   * @param {any} root
   * @param {any[]} branches
   * @returns {any[]}
   */
  function getFlatBranches(root, branches) {
    let cached = flatBranchCache.get(branches);
    if (!cached) {
      cached = flattenOneOfBranches(root, branches);
      flatBranchCache.set(branches, cached);
    }
    return cached;
  }

  /**
   * Branch validators share $defs so fragment refs keep resolving; caching by
   * oneOf identity keeps repeated failures cheap and deterministic.
   * @param {any[]} branches
   * @param {number} index
   * @returns {any}
   */
  function branchValidator(branches, index) {
    let compiled = branchCache.get(branches);
    if (!compiled) {
      compiled = [];
      branchCache.set(branches, compiled);
    }
    if (!compiled[index]) {
      compiled[index] = branchAjv.compile({
        $defs: schema.$defs,
        ...branches[index],
      });
    }
    return compiled[index];
  }

  /**
   * oneOf noise reduction: replace branch spam with the discriminated
   * branch's own errors, or a single located message for unknown nodes.
   * @param {any} error
   * @param {any} data
   * @param {any} root
   * @param {any} schemaAtPoint
   * @returns {Issue[]}
   */
  function filterOneOf(error, data, root, schemaAtPoint) {
    const subtree = pointerGet(data, error.instancePath);
    const rawBranches = resolveOneOf(
      root,
      schemaAtPoint,
      data,
      error.instancePath,
    );
    const branches = getFlatBranches(root, rawBranches);
    const outcomes = branches.map((branch, index) => {
      const validate = branchValidator(branches, index);
      const ok = validate(subtree);
      // Snapshot: the compiled fn mutates its errors array on the next call.
      return {
        ok,
        errors: /** @type {any[]} */ (validate.errors ?? []).slice(),
        branch,
      };
    });
    const passed = outcomes.filter((outcome) => outcome.ok);
    if (passed.length === 1)
      return normalizeErrors(
        passed[0].errors,
        subtree,
        root,
        passed[0].branch,
      ).map(prefixPath(error.instancePath));
    if (passed.length > 1)
      return [
        {
          path: error.instancePath,
          code: "schema",
          message: "must match exactly one allowed schema",
        },
      ];
    // Nothing passed: a node whose discriminator matches exactly one branch
    // keeps that branch's precise errors; a type outside the whitelist or an
    // undecidable value collapses to one located message.
    const key = discriminatorKey(root, branches);
    const discriminator =
      key && subtree !== null && typeof subtree === "object"
        ? subtree[key]
        : undefined;
    const matched =
      key && discriminator !== undefined
        ? outcomes.filter(
            (outcome) =>
              branchConst(resolveBranch(root, outcome.branch), key) ===
              discriminator,
          )
        : [];
    if (matched.length === 1)
      return normalizeErrors(
        matched[0].errors,
        subtree,
        root,
        matched[0].branch,
      ).map(prefixPath(error.instancePath));
    if (matched.length === 0 && typeof discriminator === "string")
      return [
        {
          path: error.instancePath,
          code: "schema",
          message: `no allowed node schema matches ${key} '${discriminator}'`,
        },
      ];
    return [
      {
        path: error.instancePath,
        code: "schema",
        message: "must match one allowed node schema",
      },
    ];
  }

  /**
   * @param {any[]} rawErrors
   * @param {any} data
   * @param {any} root
   * @param {any} schemaAtPoint
   * @returns {Issue[]}
   */
  function normalizeErrors(rawErrors, data, root, schemaAtPoint) {
    /** @type {string[]} */
    const oneOfPaths = [];
    for (const error of rawErrors)
      if (error.keyword === "oneOf") oneOfPaths.push(error.instancePath);
    const underAny = (/** @type {string} */ path) =>
      oneOfPaths.some((one) => path === one || path.startsWith(`${one}/`));
    const strictlyUnderAny = (/** @type {string} */ path) =>
      oneOfPaths.some((one) => path.startsWith(`${one}/`));
    /** @type {Issue[]} */
    const issues = [];
    const seenOneOfPaths = new Set();
    for (const error of rawErrors) {
      if (error.keyword === "oneOf") {
        // With allErrors, branches that never matched still report their own
        // nested oneOf failures (including at the same instancePath for nested
        // wrappers like oneOf[section, block]); only evaluate the outer site once.
        if (
          strictlyUnderAny(error.instancePath) ||
          seenOneOfPaths.has(error.instancePath)
        )
          continue;
        seenOneOfPaths.add(error.instancePath);
        issues.push(...filterOneOf(error, data, root, schemaAtPoint));
      } else if (!underAny(error.instancePath)) issues.push(toIssue(error));
    }
    return issues;
  }

  /**
   * Whole-tree duplicate block IDs. Only called after the structure passes.
   * Mirrors duplicateBlockIds in kdoc-contract.mjs but records exact paths.
   * @param {any} document
   * @returns {Issue[]}
   */
  function duplicateIssues(document) {
    /** @type {Map<string, string>} */
    const seen = new Map();
    /** @type {Issue[]} */
    const issues = [];
    const visit = (/** @type {any} */ node, /** @type {string} */ path) => {
      if (node === null || typeof node !== "object") return;
      if (typeof node.id === "string") {
        if (seen.has(node.id))
          issues.push({
            path,
            code: "duplicate_block_id",
            message: `duplicate block id '${node.id}'`,
          });
        else seen.set(node.id, path);
      }
      if (Array.isArray(node.content))
        node.content.forEach(
          (/** @type {any} */ child, /** @type {number} */ index) =>
            visit(child, `${path}/content/${index}`),
        );
    };
    visit(document, "");
    return issues;
  }

  /**
   * P3-T032: a documentRef block always identifies the target block it
   * excerpts. The schema keeps blockId optional for stored bodies; writes must
   * carry a non-empty blockId through this semantic layer.
   * @param {any} document
   * @returns {Issue[]}
   */
  function documentRefIssues(document) {
    /** @type {Issue[]} */
    const issues = [];
    const visit = (/** @type {any} */ node, /** @type {string} */ path) => {
      if (node === null || typeof node !== "object") return;
      if (node.type === "documentRef") {
        const blockId = node.attrs?.blockId;
        if (typeof blockId !== "string" || blockId === "")
          issues.push({
            path: `${path}/attrs/blockId`,
            code: "document_ref_block_id_required",
            message: "documentRef must carry a non-empty blockId",
          });
      }
      if (Array.isArray(node.content))
        node.content.forEach(
          (/** @type {any} */ child, /** @type {number} */ index) =>
            visit(child, `${path}/content/${index}`),
        );
    };
    visit(document, "");
    return issues;
  }

  /**
   * Structural-only validation for immutable stored content: authoring
   * semantics such as the documentRef blockId requirement apply to new writes,
   * not to history that predates them.
   * @param {any} document
   * @returns {{verdict: string, issues: Issue[]}}
   */
  function validateStructure(document) {
    const ok = validateRoot(document);
    const rawErrors = /** @type {any[]} */ (validateRoot.errors ?? []).slice();
    if (!ok) {
      return {
        verdict: VERDICT_INVALID,
        issues: sortIssues(
          normalizeErrors(rawErrors, document, schema, schema),
        ),
      };
    }
    return { verdict: VERDICT_VALID, issues: [] };
  }

  /**
   * Integrity-only validation for stored content: structural shape, duplicate
   * block identities and document link occurrence consistency. Write-only
   * semantics that postdate stored history (for example documentRef blockId)
   * are excluded.
   * @param {any} document
   * @returns {{verdict: string, issues: Issue[]}}
   */
  function validateIntegrity(document) {
    const structural = validateStructure(document);
    if (structural.verdict !== VERDICT_VALID) return structural;
    const semantic = [
      ...duplicateIssues(document),
      ...inspectDocumentLinks(document).issues,
    ];
    if (semantic.length)
      return { verdict: VERDICT_INVALID, issues: sortIssues(semantic) };
    return { verdict: VERDICT_VALID, issues: [] };
  }

  /**
   * @param {any} document
   * @returns {{verdict: string, issues: Issue[]}}
   */
  function validate(document) {
    const ok = validateRoot(document);
    const rawErrors = /** @type {any[]} */ (validateRoot.errors ?? []).slice();
    if (!ok) {
      return {
        verdict: VERDICT_INVALID,
        issues: sortIssues(
          normalizeErrors(rawErrors, document, schema, schema),
        ),
      };
    }
    const semantic = [
      ...duplicateIssues(document),
      ...inspectDocumentLinks(document).issues,
      ...documentRefIssues(document),
      ...nestingIssues(document),
    ];
    if (semantic.length)
      return { verdict: VERDICT_INVALID, issues: sortIssues(semantic) };
    return { verdict: VERDICT_VALID, issues: [] };
  }

  return { validate, validateStructure, validateIntegrity };
}
