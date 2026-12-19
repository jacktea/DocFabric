import "./setup-dom.ts";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as React from "react";
import { act } from "react";
import {
  Alert,
  AlertAction,
  AlertDescription,
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
  AlertTitle,
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
  Checkbox,
  Combobox,
  ConsoleIcon,
  DatePicker,
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  ErrorBoundary,
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  Input,
  Label,
  Pagination,
  PaginationContent,
  PaginationItem,
  PaginationLink,
  PaginationNext,
  PaginationPrevious,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Progress,
  RadioGroup,
  RadioGroupItem,
  ScrollArea,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Separator,
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
  Skeleton,
  Switch,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Textarea,
  ThemeProvider,
  Toaster,
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
  filterComboboxOptions,
  formatIsoDate,
  getTodayIsoDate,
  isIsoDateWithinBounds,
  moveComboboxHighlightIndex,
  parseIsoDate,
  resolveCalendarYearBounds,
} from "../dist/index.js";
import { mountInDom } from "./dom-harness.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(__dirname, "..");

test("UPSTREAM-PROVENANCE records registry URL, CLI version, SHA-256, MIT license, and customizations for all shadcn components", () => {
  const provenance = JSON.parse(
    fs.readFileSync(path.join(pkgRoot, "UPSTREAM-PROVENANCE.json"), "utf8"),
  );
  assert.equal(provenance.cliVersion, "shadcn@4.23.0");
  assert.equal(provenance.license, "MIT");
  assert.ok(provenance.upstreamRepoCommit);
  assert.equal(provenance.items.length, 28);

  for (const item of provenance.items) {
    assert.match(
      item.registryUrl,
      /^https:\/\/ui\.shadcn\.com\/r\/styles\/new-york-v4\/.+\.json$/,
    );
    assert.match(item.registryItemSha256, /^[a-f0-9]{64}$/);
    assert.match(item.upstreamSourceSha256, /^[a-f0-9]{64}$/);
    assert.ok(item.fetchedAt);
    assert.equal(item.license, "MIT");
    assert.ok(item.localCustomizations);
    assert.ok(
      fs.existsSync(path.join(pkgRoot, item.targetFile)),
      `Missing target file ${item.targetFile}`,
    );
  }
  assert.ok(
    provenance.localImplementations.some(
      (entry: { name: string }) => entry.name === "combobox",
    ),
  );
  assert.ok(
    provenance.localImplementations.some(
      (entry: { name: string }) => entry.name === "date-picker",
    ),
  );
});

test("Button handles variants, loading/disabled guards, asChild, and ref forwarding", async () => {
  let clicks = 0;
  const buttonRef = React.createRef<HTMLButtonElement>();

  const dom = await mountInDom(
    React.createElement(
      "div",
      null,
      React.createElement(
        Button,
        {
          ref: buttonRef,
          variant: "destructive",
          size: "sm",
          onClick: () => {
            clicks += 1;
          },
        },
        "删除",
      ),
      React.createElement(
        Button,
        {
          loading: true,
          loadingText: "提交中…",
          "data-testid": "loading-btn",
          onClick: () => {
            clicks += 10;
          },
        },
        "提交",
      ),
      React.createElement(
        Button,
        { asChild: true, variant: "outline" },
        React.createElement("a", { href: "#target" }, "链接按钮"),
      ),
    ),
  );
  try {
    assert.ok(buttonRef.current instanceof dom.window.HTMLButtonElement);
    assert.equal(
      buttonRef.current?.getAttribute("data-variant"),
      "destructive",
    );
    assert.equal(buttonRef.current?.getAttribute("data-size"), "sm");

    await act(async () => {
      buttonRef.current?.click();
    });
    assert.equal(clicks, 1);

    const loadingBtn = dom.document.querySelector(
      '[data-testid="loading-btn"]',
    ) as HTMLButtonElement;
    assert.equal(loadingBtn.disabled, true);
    assert.equal(loadingBtn.getAttribute("aria-busy"), "true");
    assert.equal(loadingBtn.textContent, "提交中…");
    await act(async () => {
      loadingBtn.click();
    });
    assert.equal(clicks, 1);

    const anchor = dom.document.querySelector('a[href="#target"]');
    assert.ok(anchor);
    assert.equal(anchor?.textContent, "链接按钮");
  } finally {
    await dom.cleanup();
  }
});

test("Form controls (Input/Textarea/Label/Field/Checkbox/RadioGroup/Switch) support ARIA and native FormData submission", async () => {
  let submittedEntries: Record<string, FormDataEntryValue> = {};
  const inputRef = React.createRef<HTMLInputElement>();

  function TestForm() {
    const [checked, setChecked] = React.useState<boolean | "indeterminate">(
      "indeterminate",
    );
    const [switched, setSwitched] = React.useState(false);
    const [visibility, setVisibility] = React.useState("public");
    return React.createElement(
      "form",
      {
        onSubmit: (event: React.FormEvent<HTMLFormElement>) => {
          event.preventDefault();
          submittedEntries = Object.fromEntries(
            new dom.window.FormData(
              event.currentTarget as unknown as HTMLFormElement,
            ).entries(),
          ) as Record<string, FormDataEntryValue>;
        },
      },
      React.createElement(
        FieldGroup,
        null,
        React.createElement(
          Field,
          { "data-invalid": "true" },
          React.createElement(FieldLabel, { htmlFor: "site-name" }, "站点名称"),
          React.createElement(Input, {
            id: "site-name",
            name: "siteName",
            ref: inputRef,
            defaultValue: "Help Center",
            "aria-invalid": true,
            "aria-describedby": "site-name-err",
          }),
          React.createElement(FieldDescription, null, "站点公开名称"),
          React.createElement(
            FieldError,
            { id: "site-name-err" },
            "名称已存在",
          ),
        ),
        React.createElement(
          Field,
          null,
          React.createElement(Label, { htmlFor: "site-desc" }, "简介"),
          React.createElement(Textarea, {
            id: "site-desc",
            name: "siteDesc",
            defaultValue: "DocFabric 帮助中心",
          }),
        ),
        React.createElement(Checkbox, {
          "data-testid": "cb",
          name: "agree",
          value: "yes",
          checked,
          onCheckedChange: (v) => setChecked(v),
          "aria-label": "同意条款",
        }),
        React.createElement(Switch, {
          "data-testid": "sw",
          name: "autoActivate",
          value: "on",
          checked: switched,
          onCheckedChange: setSwitched,
          "aria-label": "自动激活",
        }),
        React.createElement(
          RadioGroup,
          {
            name: "visibility",
            value: visibility,
            onValueChange: setVisibility,
          },
          React.createElement(RadioGroupItem, {
            "data-testid": "rg-pub",
            value: "public",
            "aria-label": "公开",
          }),
          React.createElement(RadioGroupItem, {
            "data-testid": "rg-res",
            value: "restricted",
            "aria-label": "受限",
          }),
        ),
        React.createElement(
          Button,
          { type: "submit", "data-testid": "submit" },
          "提交",
        ),
      ),
    );
  }

  const dom = await mountInDom(React.createElement(TestForm));
  try {
    assert.ok(inputRef.current instanceof dom.window.HTMLInputElement);
    const errEl = dom.document.getElementById("site-name-err");
    assert.equal(errEl?.getAttribute("role"), "alert");
    assert.equal(errEl?.getAttribute("aria-live"), "polite");

    const cb = dom.document.querySelector('[data-testid="cb"]') as HTMLElement;
    assert.equal(cb.getAttribute("data-state"), "indeterminate");
    await act(async () => {
      cb.click();
    });
    assert.equal(cb.getAttribute("data-state"), "checked");

    const sw = dom.document.querySelector('[data-testid="sw"]') as HTMLElement;
    assert.equal(sw.getAttribute("data-state"), "unchecked");
    await act(async () => {
      sw.click();
    });
    assert.equal(sw.getAttribute("data-state"), "checked");

    const rgRes = dom.document.querySelector(
      '[data-testid="rg-res"]',
    ) as HTMLElement;
    await act(async () => {
      rgRes.click();
    });
    assert.equal(rgRes.getAttribute("data-state"), "checked");

    const form = dom.document.querySelector("form") as HTMLFormElement;
    await act(async () => {
      form.dispatchEvent(
        new dom.window.Event("submit", {
          bubbles: true,
          cancelable: true,
        }) as unknown as Event,
      );
    });
    assert.equal(submittedEntries.siteName, "Help Center");
    assert.equal(submittedEntries.siteDesc, "DocFabric 帮助中心");
    assert.equal(submittedEntries.visibility, "restricted");
  } finally {
    await dom.cleanup();
  }
});

test("Combobox filters options, skips disabled items on keyboard navigation, selects, and clears", async () => {
  const options = [
    { value: "zh-CN", label: "简体中文", keywords: ["chinese"] },
    { value: "en-US", label: "English", disabled: true },
    { value: "ja-JP", label: "日本語", keywords: ["japanese"] },
  ];

  assert.equal(filterComboboxOptions(options, "chinese").length, 1);
  assert.equal(moveComboboxHighlightIndex(options, -1, 1), 0);
  assert.equal(moveComboboxHighlightIndex(options, 0, 1), 2); // skips disabled index 1

  let selected = "";
  function ComboHarness() {
    const [val, setVal] = React.useState("");
    return React.createElement(Combobox, {
      options,
      name: "locale",
      value: val,
      onValueChange: (next) => {
        selected = next;
        setVal(next);
      },
      allowClear: true,
      "aria-label": "语言",
    });
  }

  const dom = await mountInDom(React.createElement(ComboHarness));
  try {
    const trigger = dom.document.querySelector(
      '[role="combobox"]',
    ) as HTMLButtonElement;
    assert.equal(trigger.getAttribute("aria-expanded"), "false");

    await act(async () => {
      trigger.click();
    });
    assert.equal(trigger.getAttribute("aria-expanded"), "true");

    const listbox = dom.document.querySelector('[role="listbox"]');
    assert.ok(listbox);
    const items = dom.document.querySelectorAll('[role="option"]');
    assert.equal(items.length, 3);
    assert.equal(items[1].getAttribute("aria-disabled"), "true");

    await act(async () => {
      (items[2] as HTMLButtonElement).click();
    });
    assert.equal(selected, "ja-JP");
    assert.equal(trigger.getAttribute("aria-expanded"), "false");

    const clearBtn = dom.document.querySelector(
      '[data-slot="combobox-clear"]',
    ) as HTMLButtonElement;
    assert.ok(clearBtn);
    await act(async () => {
      clearBtn.click();
    });
    assert.equal(selected, "");
  } finally {
    await dom.cleanup();
  }
});

test("DatePicker parses/formats ISO dates, respects bounds, selects Today, and clears via button or Delete key", async () => {
  const parsed = parseIsoDate("2026-11-17");
  assert.ok(parsed);
  assert.equal(formatIsoDate(parsed), "2026-11-17");
  assert.equal(parseIsoDate("2026-02-30"), undefined);
  assert.equal(
    isIsoDateWithinBounds("2026-11-17", "2026-11-01", "2026-11-30"),
    true,
  );
  assert.equal(
    isIsoDateWithinBounds("2026-10-31", "2026-11-01", "2026-11-30"),
    false,
  );
  const bounds = resolveCalendarYearBounds({
    todayDate: new Date(2026, 10, 17),
  });
  assert.equal(bounds.startMonth.getFullYear(), 2016);

  const expectedToday = getTodayIsoDate(true);
  let latestDate = "2026-11-10";

  function DateHarness() {
    const [val, setVal] = React.useState("2026-11-10");
    return React.createElement(DatePicker, {
      value: val,
      useUtcToday: true,
      allowClear: true,
      "aria-label": "复审日期",
      onChange: (next) => {
        latestDate = next;
        setVal(next);
      },
    });
  }

  const dom = await mountInDom(React.createElement(DateHarness));
  try {
    const trigger = dom.document.querySelector(
      '[data-slot="date-picker-trigger"]',
    ) as HTMLButtonElement;
    assert.match(trigger.textContent ?? "", /2026-11-10/);

    await act(async () => {
      trigger.click();
    });
    const monthEl = dom.document.querySelector(
      '[data-slot="date-picker-content"] .rdp-month',
    );
    assert.ok(monthEl?.className.includes("relative"));
    const prevBtn = dom.document.querySelector(
      '[data-slot="date-picker-content"] .rdp-button_previous',
    );
    const nextBtn = dom.document.querySelector(
      '[data-slot="date-picker-content"] .rdp-button_next',
    );
    assert.ok(prevBtn?.className.includes("absolute"));
    assert.ok(prevBtn?.className.includes("left-0"));
    assert.ok(nextBtn?.className.includes("absolute"));
    assert.ok(nextBtn?.className.includes("right-0"));

    const outsideDayBtn = dom.document.querySelector(
      '[data-slot="date-picker-content"] .rdp-outside button[data-outside="true"]',
    );
    assert.ok(outsideDayBtn?.className.includes("text-muted-foreground"));
    assert.ok(outsideDayBtn?.className.includes("opacity-50"));

    const monthOptions = Array.from(
      dom.document.querySelectorAll(
        '[data-slot="date-picker-content"] select.rdp-months_dropdown option',
      ),
    ).map((opt) => opt.textContent?.trim());
    assert.ok(monthOptions.includes("11月"));

    const buttons = Array.from(
      dom.document.querySelectorAll('[data-slot="date-picker-content"] button'),
    ) as HTMLButtonElement[];
    const todayBtn = buttons.find((b) => b.textContent?.trim() === "今天");
    assert.ok(todayBtn);
    await act(async () => {
      todayBtn?.click();
    });
    assert.equal(latestDate, expectedToday);

    // Clear via Delete key on trigger
    await act(async () => {
      trigger.dispatchEvent(
        new dom.window.KeyboardEvent("keydown", {
          key: "Delete",
          bubbles: true,
          cancelable: true,
        }) as unknown as KeyboardEvent,
      );
    });
    assert.equal(latestDate, "");
  } finally {
    await dom.cleanup();
  }
});

test("Dialog, AlertDialog, Sheet, Popover, Select, DropdownMenu, Tabs, Tooltip, Table, Pagination, Alert, Badge, Progress, Skeleton, ScrollArea, Card, Separator, Toaster, and ConsoleIcon render and interact cleanly", async () => {
  function FullSurface() {
    const [dialogOpen, setDialogOpen] = React.useState(false);
    const [alertOpen, setAlertOpen] = React.useState(false);
    const [sheetOpen, setSheetOpen] = React.useState(false);
    const [selectedVal, setSelectedVal] = React.useState("a");

    return React.createElement(
      ThemeProvider,
      null,
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(
          Card,
          null,
          React.createElement(
            CardHeader,
            null,
            React.createElement(CardTitle, null, "卡片标题"),
            React.createElement(CardDescription, null, "描述"),
          ),
          React.createElement(
            CardContent,
            null,
            React.createElement(Badge, { variant: "success" }, "已批准"),
            React.createElement(Badge, { variant: "warning" }, "待审核"),
            React.createElement(Badge, { variant: "info" }, "草稿"),
            React.createElement(
              Alert,
              { variant: "warning" },
              React.createElement(AlertTitle, null, "告警"),
              React.createElement(AlertDescription, null, "存在告警"),
              React.createElement(
                AlertAction,
                null,
                React.createElement(Button, { size: "xs" }, "处理"),
              ),
            ),
            React.createElement(Progress, { value: 150, "aria-label": "进度" }),
            React.createElement(Progress, {
              indeterminate: true,
              "aria-label": "准备中进度",
              "data-testid": "progress-indeterminate",
            }),
            React.createElement(Skeleton, { className: "h-4 w-20" }),
            React.createElement(Separator, null),
            React.createElement(ConsoleIcon, { name: "article", size: 16 }),
            React.createElement(
              ScrollArea,
              { className: "h-20" },
              React.createElement("div", null, "滚动内容"),
            ),
            React.createElement(
              Tabs,
              { defaultValue: "t1" },
              React.createElement(
                TabsList,
                null,
                React.createElement(
                  TabsTrigger,
                  { value: "t1", "data-testid": "tab1" },
                  "标签一",
                ),
                React.createElement(
                  TabsTrigger,
                  { value: "t2", "data-testid": "tab2" },
                  "标签二",
                ),
              ),
              React.createElement(TabsContent, { value: "t1" }, "内容一"),
              React.createElement(TabsContent, { value: "t2" }, "内容二"),
            ),
            React.createElement(
              Table,
              null,
              React.createElement(
                TableHeader,
                null,
                React.createElement(
                  TableRow,
                  null,
                  React.createElement(TableHead, null, "列"),
                ),
              ),
              React.createElement(
                TableBody,
                null,
                React.createElement(
                  TableRow,
                  null,
                  React.createElement(TableCell, null, "单元格"),
                ),
              ),
            ),
            React.createElement(
              Pagination,
              null,
              React.createElement(
                PaginationContent,
                null,
                React.createElement(
                  PaginationItem,
                  null,
                  React.createElement(PaginationPrevious, {
                    href: "#p",
                    disabled: true,
                  }),
                ),
                React.createElement(
                  PaginationItem,
                  null,
                  React.createElement(
                    PaginationLink,
                    { href: "#1", isActive: true },
                    "1",
                  ),
                ),
                React.createElement(
                  PaginationItem,
                  null,
                  React.createElement(PaginationNext, { href: "#n" }),
                ),
              ),
            ),
            React.createElement(
              Select,
              { value: selectedVal, onValueChange: setSelectedVal },
              React.createElement(
                SelectTrigger,
                { "aria-label": "选择器" },
                React.createElement(SelectValue, null),
              ),
              React.createElement(
                SelectContent,
                null,
                React.createElement(SelectItem, { value: "a" }, "选项 A"),
                React.createElement(SelectItem, { value: "b" }, "选项 B"),
              ),
            ),
            React.createElement(
              Dialog,
              { open: dialogOpen, onOpenChange: setDialogOpen },
              React.createElement(
                DialogTrigger,
                { asChild: true },
                React.createElement(
                  Button,
                  { "data-testid": "open-dlg" },
                  "弹窗",
                ),
              ),
              React.createElement(
                DialogContent,
                { layout: "panel", size: "sm" },
                React.createElement(
                  DialogHeader,
                  null,
                  React.createElement(DialogTitle, null, "对话标题"),
                  React.createElement(DialogDescription, null, "对话内容"),
                ),
                React.createElement(DialogBody, null, "正文区"),
                React.createElement(
                  DialogFooter,
                  null,
                  React.createElement(Button, { variant: "outline" }, "取消"),
                ),
              ),
            ),
            React.createElement(
              AlertDialog,
              { open: alertOpen, onOpenChange: setAlertOpen },
              React.createElement(
                AlertDialogTrigger,
                { asChild: true },
                React.createElement(
                  Button,
                  { "data-testid": "open-alert" },
                  "确认框",
                ),
              ),
              React.createElement(
                AlertDialogContent,
                null,
                React.createElement(
                  AlertDialogHeader,
                  null,
                  React.createElement(AlertDialogTitle, null, "确认标题"),
                  React.createElement(AlertDialogDescription, null, "确认说明"),
                ),
                React.createElement(
                  AlertDialogFooter,
                  null,
                  React.createElement(AlertDialogCancel, null, "取消"),
                  React.createElement(AlertDialogAction, null, "确定"),
                ),
              ),
            ),
            React.createElement(
              Sheet,
              { open: sheetOpen, onOpenChange: setSheetOpen },
              React.createElement(
                SheetTrigger,
                { asChild: true },
                React.createElement(
                  Button,
                  { "data-testid": "open-sheet" },
                  "抽屉",
                ),
              ),
              React.createElement(
                SheetContent,
                null,
                React.createElement(
                  SheetHeader,
                  null,
                  React.createElement(SheetTitle, null, "抽屉标题"),
                  React.createElement(SheetDescription, null, "抽屉描述"),
                ),
              ),
            ),
            React.createElement(
              Popover,
              null,
              React.createElement(
                PopoverTrigger,
                { asChild: true },
                React.createElement(Button, null, "气泡"),
              ),
              React.createElement(PopoverContent, null, "气泡内容"),
            ),
            React.createElement(
              DropdownMenu,
              null,
              React.createElement(
                DropdownMenuTrigger,
                { asChild: true },
                React.createElement(Button, null, "菜单"),
              ),
              React.createElement(
                DropdownMenuContent,
                null,
                React.createElement(DropdownMenuItem, null, "菜单项"),
              ),
            ),
            React.createElement(
              Tooltip,
              null,
              React.createElement(
                TooltipTrigger,
                { asChild: true },
                React.createElement(Button, null, "提示"),
              ),
              React.createElement(TooltipContent, null, "提示文本"),
            ),
          ),
          React.createElement(CardFooter, null, "页脚"),
        ),
        React.createElement(Toaster, null),
      ),
    );
  }

  const dom = await mountInDom(React.createElement(FullSurface));
  try {
    // Open Dialog portal in document.body
    await act(async () => {
      (
        dom.document.querySelector(
          '[data-testid="open-dlg"]',
        ) as HTMLButtonElement
      ).click();
    });
    const dialogNode = dom.document.querySelector('[role="dialog"]');
    assert.ok(dialogNode);
    assert.equal(dialogNode.getAttribute("data-layout"), "panel");
    assert.equal(dialogNode.getAttribute("data-size"), "sm");
    assert.ok(dom.document.querySelector('[data-slot="dialog-body"]'));
    assert.ok(dom.document.querySelector('[data-slot="dialog-footer"]'));

    // Open AlertDialog portal
    await act(async () => {
      (
        dom.document.querySelector(
          '[data-testid="open-alert"]',
        ) as HTMLButtonElement
      ).click();
    });
    assert.ok(dom.document.querySelector('[role="alertdialog"]'));

    // Open Sheet portal
    await act(async () => {
      (
        dom.document.querySelector(
          '[data-testid="open-sheet"]',
        ) as HTMLButtonElement
      ).click();
    });
    assert.ok(dom.document.querySelector('[data-slot="sheet-content"]'));

    // Clamped Progress bar
    const indicator = dom.document.querySelector(
      '[data-slot="progress-indicator"]',
    ) as HTMLElement;
    assert.equal(indicator.style.transform, "translateX(-0%)");

    const indeterminateRoot = dom.document.querySelector(
      '[data-testid="progress-indeterminate"]',
    ) as HTMLElement;
    assert.equal(indeterminateRoot.getAttribute("data-indeterminate"), "true");
    assert.equal(indeterminateRoot.getAttribute("aria-valuenow"), null);
    assert.ok(
      indeterminateRoot
        .querySelector('[data-slot="progress-indicator"]')
        ?.className.includes("animate-progress-indeterminate"),
    );

    // Decorative ConsoleIcon hidden from screen readers
    const svgIcon = dom.document.querySelector("svg[aria-hidden='true']");
    assert.ok(svgIcon);
  } finally {
    await dom.cleanup();
  }
});

test("ConsoleIcon maps complete admin icon names to Lucide SVGs with HelpCircleIcon fallback", async () => {
  const names = [
    "arrow_downward",
    "arrow_upward",
    "block",
    "content_copy",
    "copy",
    "event_busy",
    "event_repeat",
    "home",
    "key",
    "link_off",
    "person_search",
    "redo",
    "undo",
  ] as const;

  const dom = await mountInDom(
    React.createElement(
      "div",
      null,
      ...names.map((name) =>
        React.createElement(ConsoleIcon, { key: name, name, size: 16 }),
      ),
      React.createElement(ConsoleIcon, {
        name: "unknown_custom_icon_name",
        size: 16,
      }),
    ),
  );
  try {
    assert.equal(dom.document.querySelectorAll("svg").length, names.length + 1);
    assert.equal(
      dom.document.querySelectorAll(".material-symbols-outlined").length,
      0,
    );
    const fallback = dom.document.querySelector(
      '[data-unmapped-icon="unknown_custom_icon_name"]',
    );
    assert.ok(fallback);
    assert.equal(fallback.tagName.toLowerCase(), "svg");
  } finally {
    await dom.cleanup();
  }
});

test("DialogContent size='full' removes sm:max-w-md clamp for fullscreen unpositioned overlays", async () => {
  const dom = await mountInDom(
    React.createElement(
      Dialog,
      { open: true },
      React.createElement(
        DialogContent,
        {
          unpositioned: true,
          size: "full",
          showCloseButton: false,
          className: "h-screen w-screen max-w-none",
          "aria-label": "全屏预览",
        },
        React.createElement(DialogTitle, null, "全屏预览"),
      ),
    ),
  );
  try {
    const dialogNode = dom.document.querySelector('[role="dialog"]');
    assert.ok(dialogNode);
    assert.equal(dialogNode.getAttribute("data-size"), "full");
    const tokens = (dialogNode.getAttribute("class") ?? "").split(/\s+/);
    assert.equal(tokens.includes("sm:max-w-md"), false);
    assert.equal(tokens.includes("sm:max-w-none"), true);
    assert.equal(tokens.includes("max-w-none"), true);
  } finally {
    await dom.cleanup();
  }
});

test("ErrorBoundary contains render errors, re-captures after a resetKeys change, and recovers through reset()", async () => {
  const consoleError = console.error;
  const reported: string[] = [];
  console.error = (...args: unknown[]) => {
    reported.push(args.map(String).join(" "));
  };
  let shouldThrow = true;
  const captured: unknown[] = [];
  const Bomb = (): React.ReactElement => {
    if (shouldThrow) {
      throw new Error("demo services requested before loadDemoServices()");
    }
    return React.createElement("p", null, "recovered content");
  };
  const tree = (resetKeys: readonly unknown[]) =>
    React.createElement(ErrorBoundary, {
      fallback: (error: unknown, reset: () => void) =>
        React.createElement(
          "div",
          { role: "alert" },
          React.createElement(
            "span",
            null,
            `页面渲染出错：${(error as Error).message}`,
          ),
          React.createElement(
            "button",
            { type: "button", onClick: reset },
            "重新加载",
          ),
        ),
      onError: (error: unknown) => {
        captured.push(error);
      },
      resetKeys,
      children: React.createElement(Bomb),
    });
  const dom = await mountInDom(tree(["/a"]));
  try {
    const text = () => dom.container.textContent ?? "";
    assert.match(
      text(),
      /页面渲染出错：demo services requested before loadDemoServices\(\)/,
    );
    assert.doesNotMatch(text(), /recovered content/);
    assert.equal(captured.length, 1);
    assert.ok(
      reported.some((line) => line.includes("Bomb")),
      "React still reports the captured error with its component stack",
    );

    // A resetKeys change remounts children; while the fault persists the
    // boundary captures again instead of letting the error escape.
    await dom.render(tree(["/b"]));
    assert.match(text(), /页面渲染出错/);
    assert.equal(captured.length, 2);

    shouldThrow = false;
    const resetButton = dom.container.querySelector("button");
    assert.ok(resetButton);
    await act(async () => {
      resetButton.click();
    });
    assert.match(text(), /recovered content/);
    assert.equal(
      dom.container.querySelector('[role="alert"]'),
      null,
      "the fallback is gone once children render again",
    );
  } finally {
    console.error = consoleError;
    await dom.cleanup();
  }
});
