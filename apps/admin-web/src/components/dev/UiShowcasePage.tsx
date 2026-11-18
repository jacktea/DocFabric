import React, { useState } from "react";
import "@docfabric/kdoc-renderer/styles.css";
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
  Calendar,
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
  Checkbox,
  Combobox,
  ConsoleIcon,
  CONSOLE_THEMES,
  CONSOLE_THEME_ORDER,
  DatePicker,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSeparator,
  FieldSet,
  Input,
  Label,
  Pagination,
  PaginationContent,
  PaginationEllipsis,
  PaginationItem,
  PaginationLink,
  PaginationNext,
  PaginationPrevious,
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
  Progress,
  RadioGroup,
  RadioGroupItem,
  ScrollArea,
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
  Separator,
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  Skeleton,
  Switch,
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Textarea,
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
  toast,
  useConsoleTheme,
  type ComboboxOption,
  type ConsoleThemePreference,
} from "@docfabric/ui";
import { ModalDialog } from "../patterns/index.ts";
import { SelectControl } from "../patterns/SelectControl.tsx";
import { ShowcasePatternsSection } from "./ShowcasePatternsSection.tsx";

const COMBOBOX_OPTIONS: ComboboxOption[] = [
  {
    value: "zh-CN",
    label: "简体中文 (zh-CN)",
    description: "默认中文知识库语言",
    keywords: ["chinese", "cn", "zh"],
  },
  {
    value: "en-US",
    label: "English (en-US)",
    description: "Global developer docs locale",
    keywords: ["english", "us"],
  },
  {
    value: "ja-JP",
    label: "日本語 (ja-JP)",
    description: "Enterprise partner portal",
    keywords: ["japanese", "jp"],
  },
  {
    value: "de-DE",
    label: "Deutsch (de-DE)",
    description: "归档示例（禁用选项）",
    disabled: true,
    keywords: ["german", "de"],
  },
];

const SHOWCASE_ROWS = [
  {
    id: "DOC-101",
    title: "Quickstart 快速接入指南",
    space: "核心帮助中心",
    status: "已批准",
    variant: "success" as const,
    updatedAt: "2026-11-17",
  },
  {
    id: "DOC-102",
    title: "权限模型与角色矩阵",
    space: "内部知识库",
    status: "待审核",
    variant: "warning" as const,
    updatedAt: "2026-11-16",
  },
  {
    id: "DOC-103",
    title: "Webhook 签名校验失败排查",
    space: "开发者文档",
    status: "需要复审",
    variant: "destructive" as const,
    updatedAt: "2026-11-15",
  },
  {
    id: "DOC-104",
    title: "OpenAPI 3.1 导入规范",
    space: "开发者文档",
    status: "草稿",
    variant: "info" as const,
    updatedAt: "2026-11-14",
  },
];

export interface UiShowcasePageProps {
  onBack?: () => void;
}

export const UiShowcasePage: React.FC<UiShowcasePageProps> = ({ onBack }) => {
  const { preference, resolvedTheme, setPreference } = useConsoleTheme();

  // Interactive form controls state
  const [buttonLoading, setButtonLoading] = useState(false);
  const [inputValue, setInputValue] = useState("docfabric-showcase");
  const [invalidInput, setInvalidInput] = useState("");
  const [formSubmittedMsg, setFormSubmittedMsg] = useState("");
  const [checkedA, setCheckedA] = useState<boolean | "indeterminate">(
    "indeterminate",
  );
  const [checkedB, setCheckedB] = useState(true);
  const [radioValue, setRadioValue] = useState("public");
  const [switchAutoActivate, setSwitchAutoActivate] = useState(false);
  const [selectValue, setSelectValue] = useState("pine");
  const [comboboxValue, setComboboxValue] = useState("zh-CN");
  const [dateValue, setDateValue] = useState("2026-11-17");
  const [calendarDate, setCalendarDate] = useState<Date | undefined>(
    () => new Date(2026, 10, 17),
  );
  const [progressValue, setProgressValue] = useState(64);
  const [activePage, setActivePage] = useState(2);

  // Nested Portal / Dialog / Sheet / DropdownMenu state
  const [outerDialogOpen, setOuterDialogOpen] = useState(false);
  const [dialogSelectValue, setDialogSelectValue] = useState("v2");
  const [dialogComboboxValue, setDialogComboboxValue] = useState("en-US");
  const [dialogDateValue, setDialogDateValue] = useState("2026-11-17");
  const [nestedAlertResult, setNestedAlertResult] = useState("");
  const [sheetSide, setSheetSide] = useState<
    "right" | "left" | "top" | "bottom" | null
  >(null);
  const [menuNotifyChecked, setMenuNotifyChecked] = useState(true);
  const [menuDensity, setMenuDensity] = useState("standard");

  // Retired compat shim replacement showcase state
  const [compatSelectValue, setCompatSelectValue] = useState("");
  const [compatDateValue, setCompatDateValue] = useState("2026-11-17");
  const [compatDialogOpen, setCompatDialogOpen] = useState(false);
  const [compatNestedDialogOpen, setCompatNestedDialogOpen] = useState(false);

  const themeOptions: Array<{ id: ConsoleThemePreference; label: string }> = [
    ...CONSOLE_THEME_ORDER.map((id) => ({
      id,
      label: CONSOLE_THEMES[id].name,
    })),
    { id: "system", label: "跟随系统" },
  ];

  const handleFormSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const formData = new FormData(event.currentTarget);
    setFormSubmittedMsg(
      `已提交：slug=${String(formData.get("slug") ?? "")}, locale=${String(formData.get("locale") ?? "")}, reviewDate=${String(formData.get("reviewDate") ?? "")}`,
    );
  };

  return (
    <TooltipProvider>
      <div
        className="console-page h-full overflow-y-auto bg-background text-foreground"
        data-testid="ui-showcase-page"
      >
        <header className="sticky top-0 z-30 border-b border-border bg-surface/95 backdrop-blur-xs">
          <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6 xl:px-8">
            <div className="flex items-center gap-3">
              {onBack && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={onBack}
                  data-testid="showcase-back-btn"
                >
                  <ConsoleIcon name="arrow_back" size={14} />
                  返回控制台
                </Button>
              )}
              <div>
                <h1 className="text-lg font-semibold text-foreground sm:text-xl">
                  @docfabric/ui 基础组件与语义主题验收入口
                </h1>
                <p className="text-xs text-muted-foreground">
                  P2-T055 · shadcn/ui (new-york / Radix / Lucide) · 当前主题：
                  <span
                    className="font-medium text-foreground"
                    data-testid="showcase-active-theme"
                  >
                    {resolvedTheme.name} ({resolvedTheme.id} /{" "}
                    {resolvedTheme.appearance})
                  </span>
                </p>
              </div>
            </div>

            <div
              className="flex flex-wrap items-center gap-1.5"
              role="group"
              aria-label="切换控制台主题"
            >
              {themeOptions.map((item) => (
                <Button
                  key={item.id}
                  size="sm"
                  variant={preference === item.id ? "default" : "outline"}
                  aria-pressed={preference === item.id}
                  data-testid={`showcase-theme-${item.id}`}
                  onClick={() => setPreference(item.id)}
                >
                  {item.label}
                </Button>
              ))}
            </div>
          </div>
        </header>

        <main className="mx-auto max-w-[1440px] space-y-6 px-4 py-6 sm:px-6 xl:px-8">
          {/* 1. Semantic Tokens & Swatches */}
          <Card>
            <CardHeader>
              <CardTitle>1. 语义令牌与四主题色板</CardTitle>
              <CardDescription>
                覆盖 primary / surface / foreground / muted / border / ring /
                destructive / success / warning / info，全部通过 CSS
                变量从主题根继承。
              </CardDescription>
            </CardHeader>
            <CardContent className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
              <div className="rounded-lg border border-border bg-primary p-3 text-xs font-medium text-primary-foreground">
                primary / primary-foreground
              </div>
              <div className="rounded-lg border border-border bg-surface p-3 text-xs font-medium text-surface-foreground">
                surface / surface-foreground
              </div>
              <div className="rounded-lg border border-border bg-muted p-3 text-xs font-medium text-muted-foreground">
                muted / muted-foreground
              </div>
              <div className="rounded-lg border border-destructive-border bg-destructive-surface p-3 text-xs font-medium text-destructive-surface-foreground">
                destructive surface
              </div>
              <div className="rounded-lg border border-success-border bg-success-surface p-3 text-xs font-medium text-success-surface-foreground">
                success surface
              </div>
              <div className="rounded-lg border border-warning-border bg-warning-surface p-3 text-xs font-medium text-warning-surface-foreground">
                warning surface
              </div>
              <div className="rounded-lg border border-info-border bg-info-surface p-3 text-xs font-medium text-info-surface-foreground">
                info surface
              </div>
              <div className="rounded-lg border border-destructive bg-destructive p-3 text-xs font-medium text-destructive-foreground">
                destructive solid
              </div>
              <div className="rounded-lg border border-border bg-accent p-3 text-xs font-medium text-accent-foreground">
                accent / selected
              </div>
              <div className="rounded-lg border border-input bg-surface p-3 text-xs font-medium text-foreground ring-2 ring-ring/40">
                border-input + ring
              </div>
            </CardContent>
          </Card>

          {/* 2. Button, Badge, Alert, Skeleton, Progress */}
          <div className="grid gap-6 lg:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle>2. Button 变体、尺寸与 Loading/Disabled</CardTitle>
                <CardDescription>
                  标准 36px（default）与紧凑 32px（sm），loading
                  状态锁定点击并播报 aria-busy。
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="flex flex-wrap items-center gap-2">
                  <Button variant="default">主要按钮</Button>
                  <Button variant="secondary">次级按钮</Button>
                  <Button variant="outline">描边按钮</Button>
                  <Button variant="ghost">幽灵按钮</Button>
                  <Button variant="destructive">危险操作</Button>
                  <Button variant="link">文本链接</Button>
                </div>
                <Separator />
                <div className="flex flex-wrap items-center gap-2">
                  <Button size="xs">超小 xs</Button>
                  <Button size="sm">紧凑 sm (32px)</Button>
                  <Button size="default">标准 default (36px)</Button>
                  <Button size="lg">大号 lg (40px)</Button>
                  <Button size="icon" aria-label="刷新图标按钮">
                    <ConsoleIcon name="refresh" size={16} />
                  </Button>
                </div>
                <Separator />
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    loading={buttonLoading}
                    loadingText="保存中…"
                    data-testid="showcase-loading-btn"
                    onClick={() => {
                      setButtonLoading(true);
                      window.setTimeout(() => setButtonLoading(false), 600);
                    }}
                  >
                    触发 Loading
                  </Button>
                  <Button disabled>禁用按钮</Button>
                  <Button
                    variant="outline"
                    loading
                    loadingText="始终加载中"
                    data-testid="showcase-static-loading-btn"
                  >
                    加载中
                  </Button>
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>3. Badge、Alert、Progress 与 Skeleton</CardTitle>
                <CardDescription>
                  短标签强制 whitespace-nowrap 不竖排；语义告警区分四种状态。
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge>默认</Badge>
                  <Badge variant="secondary">次级</Badge>
                  <Badge variant="outline">描边</Badge>
                  <Badge variant="ghost">幽灵</Badge>
                  <Badge variant="success">已批准</Badge>
                  <Badge variant="warning">待审核</Badge>
                  <Badge variant="destructive">已过期</Badge>
                  <Badge variant="info">草稿</Badge>
                </div>
                <div className="grid gap-2">
                  <Alert variant="info">
                    <ConsoleIcon name="info" size={16} />
                    <AlertTitle>语义提示（Info）</AlertTitle>
                    <AlertDescription>
                      保存 WorkingCopy 不会自动生成不可变 Revision。
                    </AlertDescription>
                  </Alert>
                  <Alert variant="success">
                    <ConsoleIcon name="check_circle" size={16} />
                    <AlertTitle>操作成功（Success）</AlertTitle>
                    <AlertDescription>
                      共享组件包类型与主题对比度校验通过。
                    </AlertDescription>
                  </Alert>
                  <Alert variant="warning">
                    <ConsoleIcon name="warning" size={16} />
                    <AlertTitle>发布告警（Warning）</AlertTitle>
                    <AlertDescription>
                      公开站点包含非 Public 受众来源，需管理员确认。
                    </AlertDescription>
                  </Alert>
                  <Alert variant="destructive">
                    <ConsoleIcon name="error" size={16} />
                    <AlertTitle>校验错误（Destructive）</AlertTitle>
                    <AlertDescription>
                      检测到并发版本冲突，请先核对后再覆盖。
                    </AlertDescription>
                    <AlertAction>
                      <Button size="xs" variant="outline">
                        查看详情
                      </Button>
                    </AlertAction>
                  </Alert>
                </div>
                <div className="space-y-2">
                  <div className="flex items-center justify-between text-xs text-muted-foreground">
                    <span>构建进度</span>
                    <span className="tabular-nums">{progressValue}%</span>
                  </div>
                  <Progress value={progressValue} aria-label="构建进度" />
                  <div className="flex gap-2">
                    <Button
                      size="xs"
                      variant="outline"
                      onClick={() =>
                        setProgressValue((v) => Math.max(0, v - 16))
                      }
                    >
                      -16%
                    </Button>
                    <Button
                      size="xs"
                      variant="outline"
                      onClick={() =>
                        setProgressValue((v) => Math.min(100, v + 16))
                      }
                    >
                      +16%
                    </Button>
                  </div>
                </div>
                <div className="flex items-center gap-3">
                  <Skeleton className="size-9 rounded-full" />
                  <div className="flex-1 space-y-2">
                    <Skeleton className="h-3.5 w-2/3" />
                    <Skeleton className="h-3 w-1/2" />
                  </div>
                </div>
              </CardContent>
            </Card>
          </div>

          {/* 4. Form Controls: Input, Textarea, Label/Field, Checkbox, RadioGroup, Switch, Select, Combobox, DatePicker */}
          <Card>
            <CardHeader>
              <CardTitle>
                4. 表单控件、可访问性关联、只读/错误/禁用与原生 Form 提交
              </CardTitle>
              <CardDescription>
                包含
                Input、Textarea、Label/Field、Checkbox、RadioGroup、Switch、Select、Combobox、Calendar/DatePicker。
              </CardDescription>
              <CardAction>
                <Badge variant="outline">键盘 / ARIA / Form 联动</Badge>
              </CardAction>
            </CardHeader>
            <CardContent>
              <form
                onSubmit={handleFormSubmit}
                className="grid gap-6 lg:grid-cols-2"
                data-testid="showcase-form"
              >
                <FieldSet>
                  <FieldLegend>文本输入与错误状态</FieldLegend>
                  <FieldGroup>
                    <Field>
                      <FieldLabel htmlFor="showcase-slug">
                        站点标识（标准 36px）
                      </FieldLabel>
                      <Input
                        id="showcase-slug"
                        name="slug"
                        value={inputValue}
                        onChange={(e) => setInputValue(e.target.value)}
                        placeholder="输入标识…"
                        aria-describedby="showcase-slug-desc"
                      />
                      <FieldDescription id="showcase-slug-desc">
                        用于验证受控输入与表单 FormData 提交。
                      </FieldDescription>
                    </Field>

                    <Field data-invalid="true">
                      <FieldLabel htmlFor="showcase-invalid-input">
                        必填字段（错误与 live region）
                      </FieldLabel>
                      <Input
                        id="showcase-invalid-input"
                        value={invalidInput}
                        onChange={(e) => setInvalidInput(e.target.value)}
                        aria-invalid={!invalidInput.trim()}
                        aria-describedby="showcase-invalid-err"
                        placeholder="留空时触发 aria-invalid 样式"
                      />
                      {!invalidInput.trim() && (
                        <FieldError id="showcase-invalid-err">
                          此字段不能为空，请补充内容。
                        </FieldError>
                      )}
                    </Field>

                    <div className="grid gap-3 sm:grid-cols-2">
                      <Field>
                        <FieldLabel htmlFor="showcase-readonly">
                          只读输入
                        </FieldLabel>
                        <Input
                          id="showcase-readonly"
                          readOnly
                          defaultValue="只读修订号 rev-42"
                        />
                      </Field>
                      <Field>
                        <FieldLabel htmlFor="showcase-disabled">
                          禁用输入
                        </FieldLabel>
                        <Input
                          id="showcase-disabled"
                          disabled
                          defaultValue="已归档不可编辑"
                        />
                      </Field>
                    </div>

                    <Field>
                      <FieldLabel htmlFor="showcase-textarea">
                        多行摘要（Textarea）
                      </FieldLabel>
                      <Textarea
                        id="showcase-textarea"
                        placeholder="请输入发布说明或变更描述…"
                      />
                    </Field>
                  </FieldGroup>
                </FieldSet>

                <FieldSet>
                  <FieldLegend>选择、切换与日期控件</FieldLegend>
                  <FieldGroup>
                    <div className="grid gap-4 sm:grid-cols-2">
                      <Field>
                        <FieldLabel htmlFor="showcase-select">
                          Select 下拉选择
                        </FieldLabel>
                        <Select
                          value={selectValue}
                          onValueChange={setSelectValue}
                        >
                          <SelectTrigger
                            id="showcase-select"
                            className="w-full"
                            aria-label="Select 下拉选择"
                          >
                            <SelectValue placeholder="选择主题" />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectGroup>
                              <SelectLabel>内置主题</SelectLabel>
                              <SelectItem value="pine">深松绿 Pine</SelectItem>
                              <SelectItem value="slate">
                                青黛石板 Slate
                              </SelectItem>
                              <SelectItem value="warm">
                                暖纸墨韵 Warm
                              </SelectItem>
                              <SelectSeparator />
                              <SelectItem value="midnight">
                                深邃松夜 Midnight
                              </SelectItem>
                            </SelectGroup>
                          </SelectContent>
                        </Select>
                      </Field>

                      <Field>
                        <FieldLabel htmlFor="showcase-combobox">
                          Combobox 可搜索选择
                        </FieldLabel>
                        <Combobox
                          id="showcase-combobox"
                          name="locale"
                          options={COMBOBOX_OPTIONS}
                          value={comboboxValue}
                          onValueChange={setComboboxValue}
                          allowClear
                          aria-label="Combobox 语言选择"
                        />
                      </Field>
                    </div>

                    <div className="grid gap-4 sm:grid-cols-2">
                      <Field>
                        <FieldLabel htmlFor="showcase-datepicker">
                          中文 DatePicker（支持清空/键盘）
                        </FieldLabel>
                        <DatePicker
                          id="showcase-datepicker"
                          name="reviewDate"
                          value={dateValue}
                          onChange={setDateValue}
                          allowClear
                          aria-label="复审日期"
                        />
                      </Field>

                      <Field>
                        <FieldLabel>Standalone Calendar</FieldLabel>
                        <div className="overflow-x-auto rounded-lg border border-border bg-surface p-1">
                          <Calendar
                            mode="single"
                            selected={calendarDate}
                            onSelect={setCalendarDate}
                          />
                        </div>
                      </Field>
                    </div>

                    <FieldSeparator>开关与勾选组</FieldSeparator>

                    <div className="grid gap-4 sm:grid-cols-2">
                      <div className="space-y-2.5">
                        <div className="flex items-center gap-2">
                          <Checkbox
                            id="showcase-cb-a"
                            checked={checkedA}
                            onCheckedChange={(v) => setCheckedA(v)}
                          />
                          <Label htmlFor="showcase-cb-a">
                            部分选中 / Indeterminate
                          </Label>
                        </div>
                        <div className="flex items-center gap-2">
                          <Checkbox
                            id="showcase-cb-b"
                            checked={checkedB}
                            onCheckedChange={(v) => setCheckedB(v === true)}
                          />
                          <Label htmlFor="showcase-cb-b">已勾选权限项</Label>
                        </div>
                        <Field orientation="horizontal">
                          <FieldContent>
                            <FieldLabel htmlFor="showcase-switch">
                              无告警时自动激活
                            </FieldLabel>
                            <FieldDescription>
                              仅事前勾选且构建无告警时触发。
                            </FieldDescription>
                          </FieldContent>
                          <Switch
                            id="showcase-switch"
                            checked={switchAutoActivate}
                            onCheckedChange={setSwitchAutoActivate}
                          />
                        </Field>
                      </div>

                      <RadioGroup
                        value={radioValue}
                        onValueChange={setRadioValue}
                        aria-label="站点可见范围"
                      >
                        <div className="flex items-center gap-2">
                          <RadioGroupItem value="public" id="rg-public" />
                          <Label htmlFor="rg-public">公开站点 (Public)</Label>
                        </div>
                        <div className="flex items-center gap-2">
                          <RadioGroupItem
                            value="restricted"
                            id="rg-restricted"
                          />
                          <Label htmlFor="rg-restricted">
                            受限站点 (Restricted)
                          </Label>
                        </div>
                      </RadioGroup>
                    </div>

                    <div className="flex flex-wrap items-center gap-3 pt-2">
                      <Button type="submit" data-testid="showcase-form-submit">
                        提交展示表单
                      </Button>
                      {formSubmittedMsg && (
                        <span
                          className="text-xs font-medium text-success-surface-foreground"
                          data-testid="showcase-form-result"
                        >
                          {formSubmittedMsg}
                        </span>
                      )}
                    </div>
                  </FieldGroup>
                </FieldSet>
              </form>
            </CardContent>
          </Card>

          {/* 5. Overlays & Portals: Nested Dialog + Select + Combobox + DatePicker + AlertDialog + Sheet + Popover + DropdownMenu + Tooltip + Toast */}
          <Card>
            <CardHeader>
              <CardTitle>
                5. 浮层、嵌套 Portal、菜单、提示与 Toast（主题根继承）
              </CardTitle>
              <CardDescription>
                实测 Dialog 内嵌 Select / Combobox / DatePicker / AlertDialog
                嵌套层级、Esc 逐层关闭、焦点恢复，以及 Toast/Sheet/DropdownMenu
                主题继承。
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-wrap items-center gap-3">
              {/* Outer Dialog with nested Select, Combobox, DatePicker, and inner AlertDialog */}
              <Dialog open={outerDialogOpen} onOpenChange={setOuterDialogOpen}>
                <DialogTrigger asChild>
                  <Button data-testid="showcase-open-nested-dialog">
                    打开嵌套 Portal 对话框
                  </Button>
                </DialogTrigger>
                <DialogContent data-testid="showcase-outer-dialog">
                  <DialogHeader>
                    <DialogTitle>嵌套 Portal 与表单浮层测试</DialogTitle>
                    <DialogDescription>
                      在 Dialog 内部打开 Select、Combobox、DatePicker 或嵌套
                      AlertDialog 时，Esc 仅关闭最上层浮层并保持外层弹窗。
                    </DialogDescription>
                  </DialogHeader>

                  <div className="space-y-4 py-1">
                    <Field>
                      <FieldLabel htmlFor="nested-select">
                        Dialog 内 Select
                      </FieldLabel>
                      <Select
                        value={dialogSelectValue}
                        onValueChange={setDialogSelectValue}
                      >
                        <SelectTrigger
                          id="nested-select"
                          className="w-full"
                          data-testid="nested-dialog-select-trigger"
                        >
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent data-testid="nested-dialog-select-content">
                          <SelectItem value="v1">版本 v1.0</SelectItem>
                          <SelectItem value="v2">版本 v2.0</SelectItem>
                          <SelectItem value="v3">版本 v3.0</SelectItem>
                        </SelectContent>
                      </Select>
                    </Field>

                    <Field>
                      <FieldLabel htmlFor="nested-combobox">
                        Dialog 内 Combobox
                      </FieldLabel>
                      <Combobox
                        id="nested-combobox"
                        options={COMBOBOX_OPTIONS}
                        value={dialogComboboxValue}
                        onValueChange={setDialogComboboxValue}
                        allowClear
                        aria-label="对话框内语言选择"
                      />
                    </Field>

                    <Field>
                      <FieldLabel htmlFor="nested-datepicker">
                        Dialog 内中文 DatePicker
                      </FieldLabel>
                      <DatePicker
                        id="nested-datepicker"
                        value={dialogDateValue}
                        onChange={setDialogDateValue}
                        allowClear
                        aria-label="对话框内日期"
                      />
                    </Field>
                  </div>

                  <DialogFooter className="justify-between sm:justify-between">
                    <AlertDialog>
                      <AlertDialogTrigger asChild>
                        <Button
                          variant="destructive"
                          data-testid="showcase-open-inner-alert"
                        >
                          打开内层 AlertDialog
                        </Button>
                      </AlertDialogTrigger>
                      <AlertDialogContent data-testid="showcase-inner-alert-dialog">
                        <AlertDialogHeader>
                          <AlertDialogTitle>
                            确认执行危险操作？
                          </AlertDialogTitle>
                          <AlertDialogDescription>
                            按 Esc 或点击取消应仅关闭此内层
                            AlertDialog，焦点恢复至触发按钮，外层 Dialog
                            保持打开。
                          </AlertDialogDescription>
                        </AlertDialogHeader>
                        <AlertDialogFooter>
                          <AlertDialogCancel data-testid="showcase-inner-alert-cancel">
                            取消
                          </AlertDialogCancel>
                          <AlertDialogAction
                            variant="destructive"
                            onClick={() => {
                              setNestedAlertResult("内层 AlertDialog 已确认");
                              toast.success("内层确认完成");
                            }}
                          >
                            确认继续
                          </AlertDialogAction>
                        </AlertDialogFooter>
                      </AlertDialogContent>
                    </AlertDialog>

                    <Button
                      variant="outline"
                      onClick={() => setOuterDialogOpen(false)}
                      data-testid="showcase-close-outer-dialog"
                    >
                      关闭外层
                    </Button>
                  </DialogFooter>
                </DialogContent>
              </Dialog>

              {nestedAlertResult && (
                <Badge variant="success">{nestedAlertResult}</Badge>
              )}

              {/* Sheet */}
              <Button
                variant="outline"
                onClick={() => setSheetSide("right")}
                data-testid="showcase-open-sheet"
              >
                打开 Sheet 抽屉
              </Button>
              <Sheet
                open={sheetSide !== null}
                onOpenChange={(open) => {
                  if (!open) setSheetSide(null);
                }}
              >
                <SheetContent side={sheetSide ?? "right"}>
                  <SheetHeader>
                    <SheetTitle>属性与上下文抽屉（Sheet）</SheetTitle>
                    <SheetDescription>
                      用于窄屏导航或检查器，支持四向滑出并从主题根继承令牌。
                    </SheetDescription>
                  </SheetHeader>
                  <div className="space-y-3 px-4 text-xs text-muted-foreground">
                    <p>当前主题：{resolvedTheme.name}</p>
                    <div className="flex flex-wrap gap-2">
                      {(["right", "left", "top", "bottom"] as const).map(
                        (s) => (
                          <Button
                            key={s}
                            size="xs"
                            variant={sheetSide === s ? "default" : "outline"}
                            onClick={() => setSheetSide(s)}
                          >
                            {s}
                          </Button>
                        ),
                      )}
                    </div>
                  </div>
                  <SheetFooter>
                    <SheetClose asChild>
                      <Button variant="outline">关闭抽屉</Button>
                    </SheetClose>
                  </SheetFooter>
                </SheetContent>
              </Sheet>

              {/* Popover */}
              <Popover>
                <PopoverTrigger asChild>
                  <Button variant="outline">Popover 浮层</Button>
                </PopoverTrigger>
                <PopoverContent>
                  <PopoverHeader>
                    <PopoverTitle>发布快照说明</PopoverTitle>
                    <PopoverDescription>
                      构建生成候选制品，激活切换当前线上 Publication。
                    </PopoverDescription>
                  </PopoverHeader>
                </PopoverContent>
              </Popover>

              {/* DropdownMenu */}
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="outline" data-testid="showcase-dropdown-btn">
                    DropdownMenu 操作菜单
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent className="w-56">
                  <DropdownMenuLabel>文档快捷操作</DropdownMenuLabel>
                  <DropdownMenuSeparator />
                  <DropdownMenuGroup>
                    <DropdownMenuItem
                      onSelect={() => toast.info("已打开修订历史")}
                    >
                      查看修订历史
                      <DropdownMenuShortcut>⌘H</DropdownMenuShortcut>
                    </DropdownMenuItem>
                    <DropdownMenuSub>
                      <DropdownMenuSubTrigger>切换密度</DropdownMenuSubTrigger>
                      <DropdownMenuSubContent>
                        <DropdownMenuRadioGroup
                          value={menuDensity}
                          onValueChange={setMenuDensity}
                        >
                          <DropdownMenuRadioItem value="standard">
                            标准 (36px)
                          </DropdownMenuRadioItem>
                          <DropdownMenuRadioItem value="compact">
                            紧凑 (32px)
                          </DropdownMenuRadioItem>
                        </DropdownMenuRadioGroup>
                      </DropdownMenuSubContent>
                    </DropdownMenuSub>
                  </DropdownMenuGroup>
                  <DropdownMenuSeparator />
                  <DropdownMenuCheckboxItem
                    checked={menuNotifyChecked}
                    onCheckedChange={(v) => setMenuNotifyChecked(v === true)}
                  >
                    审核状态变更通知
                  </DropdownMenuCheckboxItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    variant="destructive"
                    onSelect={() => toast.error("归档操作已取消（演示）")}
                  >
                    归档文档
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>

              {/* Tooltip */}
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button variant="secondary">悬停/聚焦 Tooltip</Button>
                </TooltipTrigger>
                <TooltipContent>
                  <p>Tooltip 随主题根同步切换明暗对比色</p>
                </TooltipContent>
              </Tooltip>

              {/* Toast triggers */}
              <Button
                variant="outline"
                data-testid="showcase-toast-btn"
                onClick={() => {
                  toast.success("已触发 Sonner Toast", {
                    description: `主题：${resolvedTheme.name} (${resolvedTheme.appearance})`,
                  });
                }}
              >
                触发 Toast
              </Button>
              <Button
                variant="outline"
                onClick={() =>
                  toast.warning("构建存在 Locale 缺失告警", {
                    description: "en-US 已按配置隐藏未翻译文档。",
                  })
                }
              >
                告警 Toast
              </Button>
            </CardContent>
          </Card>

          {/* 6. Tabs, Table, Pagination, ScrollArea */}
          <Card>
            <CardHeader>
              <CardTitle>6. Tabs、Table、Pagination 与 ScrollArea</CardTitle>
              <CardDescription>
                支持默认胶囊 Tabs 与下划线 line Tabs；表格保留横滚与
                focus-within 左侧指示条。
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-5">
              <Tabs defaultValue="table-view">
                <TabsList>
                  <TabsTrigger value="table-view">表格与分页</TabsTrigger>
                  <TabsTrigger value="scroll-view">ScrollArea 示例</TabsTrigger>
                </TabsList>
                <TabsContent value="table-view" className="space-y-4 pt-2">
                  <div className="overflow-hidden rounded-xl border border-border">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>ID</TableHead>
                          <TableHead>标题</TableHead>
                          <TableHead>所属空间</TableHead>
                          <TableHead>状态</TableHead>
                          <TableHead>更新日期</TableHead>
                          <TableHead className="text-right">操作</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {SHOWCASE_ROWS.map((row) => (
                          <TableRow key={row.id}>
                            <TableCell className="font-mono text-xs text-muted-foreground">
                              {row.id}
                            </TableCell>
                            <TableCell className="font-medium">
                              {row.title}
                            </TableCell>
                            <TableCell className="text-muted-foreground">
                              {row.space}
                            </TableCell>
                            <TableCell>
                              <Badge variant={row.variant}>{row.status}</Badge>
                            </TableCell>
                            <TableCell className="text-muted-foreground tabular-nums">
                              {row.updatedAt}
                            </TableCell>
                            <TableCell className="text-right">
                              <Button size="xs" variant="ghost">
                                查看
                              </Button>
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                      <TableCaption>
                        演示数据仅用于组件表格排版与焦点行指示验证
                      </TableCaption>
                    </Table>
                  </div>

                  <Pagination aria-label="组件基础分页示例">
                    <PaginationContent>
                      <PaginationItem>
                        <PaginationPrevious
                          href="#/ui-showcase"
                          disabled={activePage <= 1}
                          onClick={(e) => {
                            e.preventDefault();
                            setActivePage((p) => Math.max(1, p - 1));
                          }}
                        />
                      </PaginationItem>
                      {[1, 2, 3].map((p) => (
                        <PaginationItem key={p}>
                          <PaginationLink
                            href="#/ui-showcase"
                            isActive={activePage === p}
                            onClick={(e) => {
                              e.preventDefault();
                              setActivePage(p);
                            }}
                          >
                            {p}
                          </PaginationLink>
                        </PaginationItem>
                      ))}
                      <PaginationItem>
                        <PaginationEllipsis />
                      </PaginationItem>
                      <PaginationItem>
                        <PaginationNext
                          href="#/ui-showcase"
                          disabled={activePage >= 3}
                          onClick={(e) => {
                            e.preventDefault();
                            setActivePage((p) => Math.min(3, p + 1));
                          }}
                        />
                      </PaginationItem>
                    </PaginationContent>
                  </Pagination>
                </TabsContent>

                <TabsContent value="scroll-view" className="pt-2">
                  <ScrollArea className="h-40 rounded-lg border border-border bg-surface p-3">
                    <div className="space-y-2 text-xs">
                      {Array.from({ length: 14 }, (_, idx) => (
                        <div
                          key={idx}
                          className="rounded-md border border-border px-3 py-2"
                        >
                          ScrollArea 列表条目 #{idx + 1} —
                          滚动条样式随语义边框与输入令牌变化
                        </div>
                      ))}
                    </div>
                  </ScrollArea>
                </TabsContent>
              </Tabs>

              <Tabs defaultValue="line-a">
                <TabsList variant="line">
                  <TabsTrigger value="line-a">概览</TabsTrigger>
                  <TabsTrigger value="line-b">内容来源</TabsTrigger>
                  <TabsTrigger value="line-c">设置</TabsTrigger>
                </TabsList>
                <TabsContent
                  value="line-a"
                  className="pt-2 text-xs text-muted-foreground"
                >
                  line 变体 Tabs 用于二级详情页标签栏预览。
                </TabsContent>
                <TabsContent
                  value="line-b"
                  className="pt-2 text-xs text-muted-foreground"
                >
                  键盘左右方向键可切换 TabsTrigger。
                </TabsContent>
                <TabsContent
                  value="line-c"
                  className="pt-2 text-xs text-muted-foreground"
                >
                  非激活态标签保持清晰对比度。
                </TabsContent>
              </Tabs>
            </CardContent>
          </Card>

          {/* 7. Unified Pattern Replacements (Retired Compat Shims) & KDoc/ThemePreview Isolation Check */}
          <div className="grid gap-6 lg:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle>
                  7. 统一控件收敛验证（SelectControl / ModalDialog /
                  DatePicker）
                </CardTitle>
                <CardDescription>
                  旧 common/* 与 theme/* 兼容层已在 P2-T066
                  全面清退，所有管理端统一直接消费 @docfabric/ui 与
                  components/patterns。
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <Label htmlFor="compat-select" className="mb-1.5">
                      SelectControl 模式封装
                    </Label>
                    <SelectControl
                      id="compat-select"
                      value={compatSelectValue}
                      onChange={setCompatSelectValue}
                      options={[
                        { value: "", label: "全部空间" },
                        { value: "help", label: "帮助中心" },
                        { value: "api", label: "开发者门户" },
                      ]}
                    />
                  </div>
                  <div>
                    <Label htmlFor="compat-date" className="mb-1.5">
                      共享 DatePicker 组件
                    </Label>
                    <DatePicker
                      id="compat-date"
                      value={compatDateValue}
                      onChange={setCompatDateValue}
                    />
                  </div>
                </div>
                <div>
                  <Button
                    variant="outline"
                    data-testid="showcase-open-compat-dialog"
                    onClick={() => setCompatDialogOpen(true)}
                  >
                    打开 ModalDialog 模式弹窗
                  </Button>
                </div>
                {compatDialogOpen && (
                  <ModalDialog
                    label="模式弹窗收敛验证"
                    onClose={() => setCompatDialogOpen(false)}
                    panelClassName="console-palette w-[min(480px,92vw)] rounded-xl border border-border bg-card text-card-foreground shadow-xl"
                  >
                    <div className="border-b border-border px-5 py-3.5">
                      <h3 className="text-sm font-semibold">
                        ModalDialog 共享模式（Radix Dialog 驱动）
                      </h3>
                    </div>
                    <div className="space-y-3 p-5 text-xs">
                      <p className="text-muted-foreground">
                        支持 Esc 关闭、Tab 循环、嵌套 ModalDialog 与焦点恢复。
                      </p>
                      <div className="flex justify-end gap-2">
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => setCompatNestedDialogOpen(true)}
                          data-testid="showcase-open-compat-nested"
                        >
                          嵌套模式弹窗
                        </Button>
                        <Button
                          size="sm"
                          onClick={() => setCompatDialogOpen(false)}
                        >
                          关闭
                        </Button>
                      </div>
                    </div>
                    {compatNestedDialogOpen && (
                      <ModalDialog
                        label="内层模式弹窗"
                        onClose={() => setCompatNestedDialogOpen(false)}
                        panelClassName="console-palette w-[min(360px,88vw)] rounded-xl border border-border bg-card text-card-foreground shadow-xl"
                      >
                        <div className="space-y-3 p-5 text-xs">
                          <p className="font-semibold">内层模式弹窗</p>
                          <Button
                            size="sm"
                            onClick={() => setCompatNestedDialogOpen(false)}
                          >
                            关闭内层
                          </Button>
                        </div>
                      </ModalDialog>
                    )}
                  </ModalDialog>
                )}
              </CardContent>
              <CardFooter className="text-xs text-muted-foreground">
                业务代码禁止直接导入 radix-ui、@radix-ui/* 或旧兼容层（由 lint
                与测试校验强制）。
              </CardFooter>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>
                  8. KDoc 正文与 Site Theme Preview 隔离样本
                </CardTitle>
                <CardDescription>
                  切换管理端四主题时，正文与站点主题预览保持各自隔离变量，不受
                  primary/surface 污染。
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                <div
                  className="kdoc-body rounded-lg border border-[#d8dbe7] bg-[#ffffff] p-4"
                  data-testid="showcase-kdoc-isolation"
                >
                  <p className="kdoc-p">
                    KDoc 正文隔离区：文本色始终继承 <code>--kdoc-text</code>
                    （#263044），不被管理端 <code>--foreground</code> 或{" "}
                    <code>midnight</code> 暗色主题覆盖。
                  </p>
                </div>
                <div
                  className="rounded-lg border p-3 text-xs"
                  data-testid="showcase-site-preview-isolation"
                  style={{
                    background: "#ffffff",
                    borderColor: "#d8dbe7",
                    color: "#263044",
                  }}
                >
                  <div className="font-semibold" style={{ color: "#5540d9" }}>
                    Site Theme Preview 隔离样本
                  </div>
                  <p className="mt-1">
                    站点主题预览由 Publication
                    令牌独立驱动，不随后台控制台主题漂移。
                  </p>
                </div>
              </CardContent>
            </Card>
          </div>

          {/* 9. Page Patterns & Real Business Samples (P2-T056) */}
          <ShowcasePatternsSection />
        </main>
      </div>
    </TooltipProvider>
  );
};
