// Fixed actual starting HEAD. Never adapt predecessor audit assertions.
import assert from "node:assert/strict";
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
const baseline = "79871977db5b4468a3a373d929ca218bc312d458";
const cwd = process.cwd();
const git = (...args) => execFileSync("git", args, {cwd,encoding:"utf8"}).trim();
const read = (f) => fs.readFileSync(f,"utf8");
const original = (f) => git("show",baseline+":"+f);
assert.equal(git("branch","--show-current"),"codex/phase-1-knowledge-core");
assert.equal(git("merge-base",baseline,"HEAD"),baseline);
for (const ref of ["main","origin/main","codex/p0-t001-workspace"])
  assert.equal(git("rev-parse",ref),"ccd4c73cfead70bde532e6acd03796dc5267a6e3");
const before=JSON.parse(original("docs/issues/registry.json"));
const after=JSON.parse(read("docs/issues/registry.json"));
for (const key of ["epics","gates","statuses","scope","state_source","schema_version"])
  assert.deepEqual(after[key],before[key]);
const issue=after.issues.find(i=>i.id==="P1-T006");
assert(["In Progress","Review","Done"].includes(issue.status));
assert.equal(issue.review,issue.status==="Done"?"self_review_passed":issue.status==="Review"?"self_review_pending":"not_started");
assert.equal(after.issues.length,before.issues.length);
for(const old of before.issues) assert.deepEqual(after.issues.find(i=>i.id===old.id),old.id===issue.id?{...old,owner:"Codex (GPT-6)",status:issue.status,review:issue.review}:old);
for(const id of ["P1-T005","P1-T010"])assert.equal(after.issues.find(i=>i.id===id).status,"Done");
assert.equal(after.gates.find(g=>g.id==="P0-EXIT").status,"Done");
const allowed=new Set([
 "README.md","STATUS.md","api/PROTOCOL.md","api/README.md","api/fixtures/cases.json","api/fixtures/protocol.json","api/openapi.yaml",
 "backend/internal/codegenspike/replay.gen.go","backend/internal/core/core.go","backend/internal/core/projects.go","backend/internal/core/projects_http.go","backend/internal/core/working_copies.go","backend/internal/core/revisions.go","backend/internal/coreapi/api.gen.go",
 "backend/internal/server/permissions_integration_test.go","backend/internal/server/working_copies_integration_test.go","backend/internal/server/revisions_integration_test.go",
 "backend/migrations/README.md","backend/migrations/manifest.json","backend/migrations/0012_revision_editorial.sql",
 "docs/adr/README.md","docs/adr/ADR-016-exact-revision-review.md","docs/issues/phase-1/P1-T006.md","docs/issues/phase-1/README.md","docs/issues/registry.json",
 "docs/issues/evidence/P1-T006.md","docs/issues/evidence/P1-T006-commands.json","docs/issues/evidence/P1-T006-audit.mjs","docs/issues/handoffs/P1-T007-next-session.md",
 "packages/core-client/src/schema.gen.ts","scripts/api-protocol.mjs","scripts/api-protocol.test.mjs","scripts/core-integration.mjs","scripts/db-constraints.mjs","scripts/db-migrate.test.mjs","scripts/db-smoke.mjs","scripts/openapi-contract.mjs","scripts/openapi-contract.test.mjs","tools/codegen/README.md","tools/codegen/manifest.json"
]);
const changed=new Set([...git("diff","--name-only",baseline).split("\n"),...git("ls-files","--others","--exclude-standard").split("\n")].filter(Boolean));
for(const file of changed)assert(allowed.has(file),"Unowned file: "+file);
let protectedFiles=0;
for(const line of git("ls-tree","-r","--format=%(objectname) %(path)",baseline).split("\n")){
 const hash=line.slice(0,40),file=line.slice(41);if(allowed.has(file))continue;
 const bytes=fs.readFileSync(file);assert.equal(createHash("sha1").update("blob "+bytes.length+"\0").update(bytes).digest("hex"),hash,"Historical bytes changed: "+file);protectedFiles++;
}
const oldManifest=JSON.parse(original("backend/migrations/manifest.json"));
assert.deepEqual(JSON.parse(read("backend/migrations/manifest.json")),{...oldManifest,files:[...oldManifest.files,"0012_revision_editorial.sql"]});
const cases=JSON.parse(read("api/fixtures/cases.json")),oldCases=JSON.parse(original("api/fixtures/cases.json"));
const protocol=JSON.parse(read("api/fixtures/protocol.json")),oldProtocol=JSON.parse(original("api/fixtures/protocol.json"));
for(const [now,old] of [[cases.entries,oldCases.entries],[protocol.entries,oldProtocol.entries],[protocol.sequences,oldProtocol.sequences]])
 for(const entry of old)assert.deepEqual(now.find(e=>e.id===entry.id),entry,"Historical fixture changed: "+entry.id);
assert.equal(cases.entries.length,111);assert.equal(protocol.entries.length,264);assert.equal(protocol.sequences.length,28);
// Existing seven suites retain every historical scenario; only the three
// obsolete allowed-501 expectations change to their actual business result.
assert.equal(read("backend/internal/server/permissions_integration_test.go").trim(),original("backend/internal/server/permissions_integration_test.go").replace(
 '\t\twant(request("POST", "/documents/pd/revisions?locale=en", "pr", `{}`, `"old"`, 0), 501, "")',
 '\t\t// Revision implementation now resolves the exact Locale: this seed has none.\n\t\twant(request("POST", "/documents/pd/revisions?locale=en", "pr", `{}`, `"old"`, 0), 404, "NOT_FOUND")'));
assert.equal(read("backend/internal/server/working_copies_integration_test.go").trim(),original("backend/internal/server/working_copies_integration_test.go")
 .replace('"GET", "/documents/"+id+"/revisions?locale=en", "we", "", nil), 501, "")','"GET", "/documents/"+id+"/revisions?locale=en", "we", "", nil), 200, "")')
 .replace('map[string]string{"Idempotency-Key": "working-revision-key-01"}), 501, "")','map[string]string{"Idempotency-Key": "working-revision-key-01"}), 409, "DOCUMENT_CONFLICT")'));
if(issue.status!=="In Progress"){
 const commands=JSON.parse(read("docs/issues/evidence/P1-T006-commands.json"));assert.equal(commands.baseline,baseline);
 for(const command of ["pnpm toolchain:check","pnpm lint","pnpm test","pnpm build","pnpm validate-contracts","pnpm codegen:check","pnpm core:integration","PGDATABASE=docfabric_migration_smoke pnpm db:smoke","pnpm db:constraints","pnpm server:smoke","pnpm worker:smoke"])
 assert(commands.commands.some(c=>c.command===command && c.exitCode===0),command);
}
git("diff","--check",baseline);
console.log(JSON.stringify({cwd,baseline,status:issue.status,review:issue.review,changedFiles:changed.size,protectedFiles,otherIssuesUnchanged:after.issues.length-1,gatesUnchanged:after.gates.length,oldCasesPreserved:oldCases.entries.length,oldProtocolEntriesPreserved:oldProtocol.entries.length,oldSequencesPreserved:oldProtocol.sequences.length,historicalMigrationsPreserved:oldManifest.files.length}));
