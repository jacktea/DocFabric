// Fixed actual starting HEAD. Never adapt predecessor audit assertions.
import assert from "node:assert/strict";
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
const baseline = "c797e4c0b4809bd57286e4018199b605e3d01d21";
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
const issue=after.issues.find(i=>i.id==="P1-T007");
assert(["In Progress","Review","Done"].includes(issue.status));
assert.equal(issue.review,issue.status==="Done"?"self_review_passed":issue.status==="Review"?"self_review_pending":"not_started");
assert.equal(after.issues.length,before.issues.length);
for(const old of before.issues) assert.deepEqual(after.issues.find(i=>i.id===old.id),old.id===issue.id?{...old,owner:"ZCode (GLM-5.3)",status:issue.status,review:issue.review}:old);
for(const id of ["P1-T001","P1-T010","P1-T006"])assert.equal(after.issues.find(i=>i.id===id).status,"Done");
assert.equal(after.gates.find(g=>g.id==="P0-EXIT").status,"Done");
const allowed=new Set([
 ".env.example",".gitignore","README.md","STATUS.md","api/PROTOCOL.md","api/README.md","api/fixtures/cases.json","api/fixtures/protocol.json","api/openapi.yaml",
 "backend/README.md","backend/internal/codegenspike/replay.gen.go","backend/internal/codegenspike/replay.go",
 "backend/internal/core/assets.go","backend/internal/core/core.go","backend/internal/core/projects.go","backend/internal/core/projects_http.go","backend/internal/coreapi/api.gen.go",
 "backend/internal/server/assets_integration_test.go","backend/internal/server/config.go","backend/internal/server/config_test.go","backend/internal/server/health.go","backend/internal/server/server.go","backend/internal/server/server_test.go",
 "backend/internal/storage/client.go","backend/internal/storage/client_test.go","backend/internal/storage/config.go",
 "backend/migrations/0013_asset_versions.sql","backend/migrations/README.md","backend/migrations/manifest.json","deploy/README.md",
 "docs/adr/README.md","docs/adr/ADR-017-asset-versions.md","docs/issues/phase-1/P1-T007.md","docs/issues/phase-1/README.md","docs/issues/registry.json",
 "docs/issues/evidence/P1-T007.md","docs/issues/evidence/P1-T007-commands.json","docs/issues/evidence/P1-T007-audit.mjs","docs/issues/handoffs/P1-T008-next-session.md",
 "packages/core-client/src/schema.gen.ts","scripts/api-protocol.mjs","scripts/api-protocol.test.mjs","scripts/core-integration.mjs","scripts/db-constraints.mjs","scripts/db-migrate.test.mjs","scripts/db-smoke.mjs","scripts/object-storage.mjs","scripts/openapi-contract.mjs","scripts/openapi-contract.test.mjs","scripts/server-smoke.mjs","tools/codegen/README.md","tools/codegen/manifest.json"
]);
const changed=new Set([...git("diff","--name-only",baseline).split("\n"),...git("ls-files","--others","--exclude-standard").split("\n")].filter(Boolean));
for(const file of changed)assert(allowed.has(file),"Unowned file: "+file);
let protectedFiles=0;
for(const line of git("ls-tree","-r","--format=%(objectname) %(path)",baseline).split("\n")){
 const hash=line.slice(0,40),file=line.slice(41);if(allowed.has(file))continue;
 const bytes=fs.readFileSync(file);assert.equal(createHash("sha1").update("blob "+bytes.length+"\0").update(bytes).digest("hex"),hash,"Historical bytes changed: "+file);protectedFiles++;
}
const oldManifest=JSON.parse(original("backend/migrations/manifest.json"));
assert.deepEqual(JSON.parse(read("backend/migrations/manifest.json")),{...oldManifest,files:[...oldManifest.files,"0013_asset_versions.sql"]});
const cases=JSON.parse(read("api/fixtures/cases.json")),oldCases=JSON.parse(original("api/fixtures/cases.json"));
const protocol=JSON.parse(read("api/fixtures/protocol.json")),oldProtocol=JSON.parse(original("api/fixtures/protocol.json"));
for(const [now,old] of [[cases.entries,oldCases.entries],[protocol.entries,oldProtocol.entries],[protocol.sequences,oldProtocol.sequences]])
 for(const entry of old)assert.deepEqual(now.find(e=>e.id===entry.id),entry,"Historical fixture changed: "+entry.id);
assert.equal(cases.entries.length,135);assert.equal(protocol.entries.length,323);assert.equal(protocol.sequences.length,32);
// Historical fixture text is appended to, never rewritten: every old array
// body survives verbatim (cases: one array; protocol: entries then sequences).
{
 const old=original("api/fixtures/cases.json"),now=read("api/fixtures/cases.json");const cut=old.lastIndexOf("\n  ]");assert(cut>0&&now.startsWith(old.slice(0,cut)),"Historical fixture text rewritten: cases");
 const oldP=original("api/fixtures/protocol.json"),nowP=read("api/fixtures/protocol.json");const marker="\n  ],\n  \"sequences\": [";
 const split=oldP.indexOf(marker);assert(split>0&&nowP.startsWith(oldP.slice(0,split)),"Historical protocol entries rewritten");
 const oldSequences=oldP.slice(split+marker.length,oldP.lastIndexOf("\n  ]"));assert(nowP.includes(oldSequences),"Historical protocol sequences rewritten");
}
// The object store client is dependency-free (no Go/npm dependency change) and
// the disposable store is the Compose-pinned RustFS digest, read, not duplicated.
for(const file of ["backend/go.mod","backend/go.sum","pnpm-lock.yaml","package.json","tools/codegen/go.mod","tools/codegen/go.sum"])assert(!changed.has(file),"dependency change: "+file);
const compose=read("deploy/compose.yaml");
assert.match(read("scripts/object-storage.mjs"),/deploy\/compose\.yaml/);
assert.match(compose,/rustfs\/rustfs@sha256:9ca9559533b537d10482fe923288b676ad08f92a7069d9a17327fbae3cab688b/);
assert.match(read(".gitignore"),/^!backend\/internal\/storage\/$/m);
const openapi=read("api/openapi.yaml");
for(const op of ["listAssets","createAsset","getAsset","updateAsset","listAssetVersions","replaceAsset","getAssetVersion","getAssetVersionContent"])assert(openapi.includes("operationId: "+op),op);
assert.match(openapi,/version: 0\.10\.0/);assert.match(openapi,/STORAGE_UNAVAILABLE/);
for(const [file,needle] of [["backend/internal/storage/client.go","AWS4-HMAC-SHA256"],["backend/internal/core/assets.go","STORAGE_UNAVAILABLE"],["backend/migrations/0013_asset_versions.sql","asset_versions_monotonic_insert"]])assert(read(file).includes(needle),file);
// No credential literal from the disposable stores or the development stack
// enters evidence or code: only the published development placeholders exist
// in the documented sample files.
for(const file of ["docs/issues/evidence/P1-T007.md","docs/issues/evidence/P1-T007-commands.json","backend/internal/storage/client.go","backend/internal/core/assets.go","scripts/object-storage.mjs"])
 if(fs.existsSync(file))assert(!/docfabric-rustfs-dev/.test(read(file)),"development secret leaked into "+file);
if(issue.status!=="In Progress"){
 const commands=JSON.parse(read("docs/issues/evidence/P1-T007-commands.json"));assert.equal(commands.baseline,baseline);
 for(const command of ["pnpm toolchain:check","pnpm lint","pnpm test","pnpm build","pnpm validate-contracts","pnpm codegen:check","pnpm core:integration","PGDATABASE=docfabric_migration_smoke pnpm db:smoke","pnpm db:constraints","pnpm server:smoke","pnpm worker:smoke"])
 assert(commands.commands.some(c=>c.command===command && c.exitCode===0),command);
}
git("diff","--check",baseline);
console.log(JSON.stringify({cwd,baseline,status:issue.status,review:issue.review,changedFiles:changed.size,protectedFiles,otherIssuesUnchanged:after.issues.length-1,gatesUnchanged:after.gates.length,oldCasesPreserved:oldCases.entries.length,oldProtocolEntriesPreserved:oldProtocol.entries.length,oldSequencesPreserved:oldProtocol.sequences.length,historicalMigrationsPreserved:oldManifest.files.length}));
