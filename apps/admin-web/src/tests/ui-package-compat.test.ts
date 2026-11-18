import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const adminRoot = path.resolve(__dirname, "../..");
const repoRoot = path.resolve(adminRoot, "../..");
const uiRoot = path.join(repoRoot, "packages/ui");

test("components.json aligns shared @docfabric/ui and apps/admin-web config (Radix, Lucide, rsc=false)", () => {
  const adminCfg = JSON.parse(
    fs.readFileSync(path.join(adminRoot, "components.json"), "utf8"),
  );
  const uiCfg = JSON.parse(
    fs.readFileSync(path.join(uiRoot, "components.json"), "utf8"),
  );

  for (const cfg of [adminCfg, uiCfg]) {
    assert.equal(cfg.style, "new-york");
    assert.equal(cfg.rsc, false);
    assert.equal(cfg.tsx, true);
    assert.equal(cfg.iconLibrary, "lucide");
    assert.equal(cfg.tailwind.cssVariables, true);
  }
  assert.equal(adminCfg.aliases.ui, "@docfabric/ui/components");
  assert.equal(adminCfg.aliases.utils, "@docfabric/ui/lib/utils");
  assert.equal(adminCfg.tailwind.css, "src/index.css");
  assert.equal(uiCfg.tailwind.css, "src/styles/tokens.css");
});

test("retired common shims and theme wrappers are deleted and admin-web consumes @docfabric/ui with zero direct Radix imports", () => {
  const retiredShims = [
    "src/components/common/Select.tsx",
    "src/components/common/OverlayDialog.tsx",
    "src/components/common/DatePicker.tsx",
    "src/components/common/datePickerModel.ts",
    "src/components/common/Icon.tsx",
    "src/components/common/ConsoleLayout.tsx",
    "src/components/common/ListStates.tsx",
    "src/components/common/dialogA11y.ts",
    "src/theme/consoleThemes.ts",
    "src/theme/ThemeProvider.tsx",
  ];

  for (const rel of retiredShims) {
    assert.equal(
      fs.existsSync(path.join(adminRoot, rel)),
      false,
      `${rel} must be deleted after P2-T066 shim retirement`,
    );
  }

  const iconSrc = fs.readFileSync(
    path.join(uiRoot, "src/components/icon.tsx"),
    "utf8",
  );
  assert.doesNotMatch(
    iconSrc,
    /material-symbols/,
    "packages/ui/src/components/icon.tsx must map all icons to lucide-react without material-symbols fallback",
  );
});

test("package boundaries prevent duplicate React instances and reverse/business dependencies in @docfabric/ui", () => {
  const adminPkg = JSON.parse(
    fs.readFileSync(path.join(adminRoot, "package.json"), "utf8"),
  );
  const uiPkg = JSON.parse(
    fs.readFileSync(path.join(uiRoot, "package.json"), "utf8"),
  );

  assert.equal(adminPkg.dependencies["@docfabric/ui"], "workspace:*");
  assert.equal(adminPkg.dependencies["@radix-ui/react-select"], undefined);
  assert.equal(adminPkg.dependencies["@radix-ui/react-popover"], undefined);
  assert.equal(adminPkg.dependencies["radix-ui"], undefined);

  assert.ok(uiPkg.peerDependencies.react);
  assert.ok(uiPkg.peerDependencies["react-dom"]);
  assert.equal(uiPkg.dependencies.react, undefined);
  assert.equal(uiPkg.dependencies["react-dom"], undefined);
  for (const dep of Object.keys(uiPkg.dependencies)) {
    assert.ok(
      !dep.startsWith("@docfabric/"),
      `@docfabric/ui must not depend on ${dep}`,
    );
  }
});
