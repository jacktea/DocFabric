import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildDisambiguatedLabels,
  formatTruncatedId,
  shortIdentifierHint,
} from "../components/patterns/patternHelpers.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const adminSrcRoot = path.resolve(__dirname, "..");

function readAdminSrc(relPath: string): string {
  return fs.readFileSync(path.join(adminSrcRoot, relPath), "utf8");
}

test("P2-T068 formatTruncatedId: keeps short IDs intact and truncates long IDs/SHA-256 cleanly", () => {
  assert.equal(formatTruncatedId("query-org"), "query-org");
  assert.equal(formatTruncatedId("tm_01j9x7k3m8q2w4p9"), "tm_01j9x7k3m8q2w4p9");
  const longId = "pub_m5GFhjjcVPBSWw1234567890abcdef1234567890123";
  assert.equal(formatTruncatedId(longId), "pub_m5GFhj…890123");
  assert.equal(formatTruncatedId(longId, false), longId);
  assert.equal(formatTruncatedId(longId, { head: 6, tail: 4 }), "pub_m5…0123");

  const sha =
    "9f82e76f46da0b62b1df97496a1aa741f68bc9bd7d57c82863e4500901edc633";
  assert.equal(formatTruncatedId(sha), "9f82e76f46…edc633");
});

test("P2-T068 buildDisambiguatedLabels: shows plain names unless duplicate labels exist", () => {
  const unique = buildDisambiguatedLabels([
    { id: "usr_aaaa1111bbbb2222", label: "张三" },
    { id: "usr_cccc3333dddd4444", label: "李四" },
  ]);
  assert.equal(unique.get("usr_aaaa1111bbbb2222"), "张三");
  assert.equal(unique.get("usr_cccc3333dddd4444"), "李四");

  const dupWithoutEmail = buildDisambiguatedLabels([
    { id: "usr_aaaa1111bbbb2222", label: "王五" },
    { id: "usr_cccc3333dddd4444", label: "王五" },
    { id: "usr_eeee5555ffff6666", label: "赵六" },
  ]);
  assert.equal(dupWithoutEmail.get("usr_aaaa1111bbbb2222"), "王五（bb2222）");
  assert.equal(dupWithoutEmail.get("usr_cccc3333dddd4444"), "王五（dd4444）");
  assert.equal(dupWithoutEmail.get("usr_eeee5555ffff6666"), "赵六");

  const dupWithEmail = buildDisambiguatedLabels([
    {
      id: "usr_aaaa1111bbbb2222",
      label: "王五",
      secondary: "wang.a@example.com",
    },
    {
      id: "usr_cccc3333dddd4444",
      label: "王五",
      secondary: "wang.b@example.com",
    },
  ]);
  assert.equal(
    dupWithEmail.get("usr_aaaa1111bbbb2222"),
    "王五（wang.a@example.com）",
  );
  assert.equal(
    dupWithEmail.get("usr_cccc3333dddd4444"),
    "王五（wang.b@example.com）",
  );
  assert.equal(shortIdentifierHint("tm_abcdef123456"), "123456");
});

test("P2-T068 CopyableId: satisfies @docfabric/ui boundary, Tooltip, clipboard fallback, and accessible live region", () => {
  const copyableSrc = readAdminSrc("components/patterns/CopyableId.tsx");
  assert.match(copyableSrc, /from "@docfabric\/ui"/);
  assert.doesNotMatch(copyableSrc, /from "@radix-ui|from "radix-ui/);
  assert.match(copyableSrc, /TooltipProvider/);
  assert.match(copyableSrc, /TooltipContent/);
  assert.match(copyableSrc, /navigator\.clipboard\.writeText/);
  assert.match(copyableSrc, /role="status"/);
  assert.match(copyableSrc, /aria-live="polite"/);
  assert.match(copyableSrc, /data-copyable-id-value=\{value\}/);
});

test("P2-T068 denoising invariants: removes raw list/select IDs and manual 45-char permission inputs", () => {
  const patternsIdx = readAdminSrc("components/patterns/index.ts");
  assert.match(patternsIdx, /CopyableId/);

  const teamsSrc = readAdminSrc("components/teams/TeamsHub.tsx");
  assert.doesNotMatch(teamsSrc, />\s*\{team\.teamId\}\s*</);
  assert.doesNotMatch(teamsSrc, />\s*\{member\.userId\}\s*</);
  assert.match(teamsSrc, /<CopyableId\b/);

  const permsSrc = readAdminSrc(
    "components/members/MembersPermissionsView.tsx",
  );
  assert.doesNotMatch(permsSrc, /placeholder="输入空间 ID"/);
  assert.doesNotMatch(permsSrc, /placeholder="输入文档 ID"/);
  assert.doesNotMatch(permsSrc, /（\$\{member\.userId\} ·/);
  assert.doesNotMatch(permsSrc, /（\{team\.teamId\}）/);
  assert.match(permsSrc, /<Combobox\b/);
  assert.match(permsSrc, /<CopyableId\b/);

  const structureSrc = readAdminSrc(
    "components/spaces/SpaceContentStructureTab.tsx",
  );
  assert.doesNotMatch(structureSrc, /ID: \{selectedDoc\.id\}/);
  assert.doesNotMatch(structureSrc, /ID: \{selectedCol\.id\}/);

  const snippetSrc = readAdminSrc(
    "components/snippets/SnippetManagementView.tsx",
  );
  assert.doesNotMatch(snippetSrc, /\{snippet\.snippetId\}<\/p>/);

  const docRefSrc = readAdminSrc(
    "components/editor/DocumentReferencePicker.tsx",
  );
  assert.doesNotMatch(
    docRefSrc,
    /editorialLabel\[variant\.editorialState\]\} ·\s*\{\s*" "\s*\}\s*\{item\.documentId\}/,
  );

  const crossSiteSrc = readAdminSrc(
    "components/editor/CrossSiteDocumentTargetPicker.tsx",
  );
  assert.doesNotMatch(
    crossSiteSrc,
    /\{item\.spaceName\} · \{item\.documentId\}/,
  );

  const docEditorSrc = readAdminSrc("components/editor/DocumentEditor.tsx");
  assert.doesNotMatch(
    docEditorSrc,
    /\{member\.displayName\}（\{member\.userId\}）/,
  );

  const apiDetailSrc = readAdminSrc(
    "components/api/ApiDefinitionDetailView.tsx",
  );
  assert.doesNotMatch(apiDetailSrc, /（\$\{member\.userId\}）/);
  assert.doesNotMatch(apiDetailSrc, /（\$\{team\.teamId\}）/);

  const identitySrc = readAdminSrc(
    "components/identity/IdentityIntegration.tsx",
  );
  assert.doesNotMatch(identitySrc, />\s*\{account\.userId\}\s*</);

  const projectSettingsSrc = readAdminSrc(
    "components/settings/ProjectSettingsView.tsx",
  );
  assert.match(projectSettingsSrc, /resolvedOrgName/);
  assert.match(projectSettingsSrc, /<CopyableId\b/);

  const orgSettingsSrc = readAdminSrc(
    "components/organizations/OrganizationSettings.tsx",
  );
  assert.match(orgSettingsSrc, /<CopyableId\b/);

  const versionMgmtSrc = readAdminSrc(
    "components/versions/VersionManagementView.tsx",
  );
  assert.match(versionMgmtSrc, /<CopyableId\b/);

  const assetMgmtSrc = readAdminSrc(
    "components/assets/AssetManagementView.tsx",
  );
  assert.match(assetMgmtSrc, /<CopyableId\b/);
});
