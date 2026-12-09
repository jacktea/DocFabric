import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const adminSrcRoot = path.resolve(__dirname, "..");

const P2_T058_MIGRATED_FILES = [
  "components/identity/ApiTokensView.tsx",
  "components/identity/IdentityIntegration.tsx",
  "components/members/MembersPermissionsView.tsx",
  "components/organizations/OrganizationMembersView.tsx",
  "components/teams/TeamsHub.tsx",
];

function readAdminSrc(relPath: string): string {
  return fs.readFileSync(path.join(adminSrcRoot, relPath), "utf8");
}

test("P2-T058: all migrated identity/org/team/member views eliminate legacy UI shims, window.confirm, and hardcoded palette classes", () => {
  const legacyShimPattern =
    /from\s+["'][^"']*(?:common\/(?:Select|OverlayDialog|DatePicker|Icon|ConsoleLayout|ListStates|dialogA11y)|theme\/(?:ThemeProvider|consoleThemes))/;
  const legacyCssPattern =
    /\b(?:console-panel|console-button|console-input|console-nav-item|console-sidebar|console-count|console-muted|console-management-header|console-page-title|console-section-title|console-management-table|bg-slate-|text-slate-|border-slate-|bg-brand-|text-brand-|border-brand-|bg-rose-|text-rose-|bg-emerald-|text-emerald-|bg-amber-|text-amber-|bg-violet-|indigo-\d+)\b/;

  for (const relPath of P2_T058_MIGRATED_FILES) {
    const src = readAdminSrc(relPath);
    assert.doesNotMatch(
      src,
      legacyShimPattern,
      `${relPath} must not import legacy UI/theme compatibility shims`,
    );
    assert.doesNotMatch(
      src,
      legacyCssPattern,
      `${relPath} must use @docfabric/ui semantic tokens instead of legacy console/slate/brand/rose/emerald/amber/indigo classes`,
    );
    assert.doesNotMatch(
      src,
      /\bwindow\.confirm\b/,
      `${relPath} must use ConfirmAction (AlertDialog) rather than window.confirm`,
    );
  }
});

test("P2-T058: one-time secrets and OIDC client secrets are never persisted or echoed back", () => {
  const tokensSrc = readAdminSrc("components/identity/ApiTokensView.tsx");
  assert.match(tokensSrc, /rawToken/);
  assert.match(tokensSrc, /原始令牌只显示一次/);
  assert.doesNotMatch(
    tokensSrc,
    /localStorage|sessionStorage/i,
    "ApiTokensView must never persist raw tokens in Web Storage",
  );
  assert.match(
    tokensSrc,
    /setRawToken\(null\)/,
    "ApiTokensView must clear rawToken on org switch/401/404/dismiss",
  );

  const identitySrc = readAdminSrc(
    "components/identity/IdentityIntegration.tsx",
  );
  assert.doesNotMatch(
    identitySrc,
    /provider\.value\.clientSecret/,
    "IdentityIntegration must never read back clientSecret",
  );
  assert.match(identitySrc, /type="password"/);
  assert.match(identitySrc, /hasClientSecret/);
  assert.doesNotMatch(
    identitySrc,
    /localStorage|sessionStorage/i,
    "IdentityIntegration must never persist OIDC secrets in Web Storage",
  );

  const membersSrc = readAdminSrc(
    "components/organizations/OrganizationMembersView.tsx",
  );
  assert.match(membersSrc, /临时密码只显示一次/);
  assert.doesNotMatch(
    membersSrc,
    /localStorage|sessionStorage/i,
    "OrganizationMembersView must never persist temporary passwords in Web Storage",
  );
});

test("P2-T058: views clear private state on 401/404 and guard async responses with sequence refs", () => {
  for (const relPath of P2_T058_MIGRATED_FILES) {
    const src = readAdminSrc(relPath);
    assert.match(
      src,
      /loadSeqRef/,
      `${relPath} must guard async loading with loadSeqRef against stale cross-org/project responses`,
    );
  }

  const permsSrc = readAdminSrc(
    "components/members/MembersPermissionsView.tsx",
  );
  assert.match(permsSrc, /EMPTY_SELECT_SENTINEL/);
  assert.match(permsSrc, /RadioGroup/);
  assert.match(permsSrc, /viewTabs=\{/);
  assert.match(permsSrc, /LAST_ADMINISTRATOR/);
});
