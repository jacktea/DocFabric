# 用户直报 2026-11-25（管理台站点体验批次 2）

## 范围

1. 站点负责人（新建弹窗 + 站点设置）改为项目成员下拉框；commit `3af39611`。
2. 站点设置页移除「访问模式 / 当前模板预设」冗余只读卡片；commit `3af39611`。
3. 站点设置语言字段组件化：默认语言 `LocaleSelect`（预设词表 + 自定义 BCP-47 输入）、
   启用语言 `LocaleChips` 多选（默认语言不可移除、上限 30、可追加自定义）、
   回退语言按合同固定为默认语言只读展示。
4. 管理台与读者端「Publication」等中英混排文案统一中文化（发布版本），状态徽标去掉
   `(Serving)/(Active)/(Archived)` 英文括注。
5. 读者端语言切换器由平铺链接改为下拉选择组件，适配多语言（选项含「未翻译/暂无翻译」标注）。

## 新增 TSX 登记

- `apps/admin-web/src/components/common/localeControls.tsx`（见
  `docs/design/admin-ui-migration-inventory.json` user-report-2026-11-25 条目）。

## 验证

- `pnpm --dir apps/admin-web lint`（prettier + tsc + check-ui-boundaries）exit 0。
- `pnpm --dir apps/admin-web test` 全量通过（含 p2-t063/p2-t069/p3-t042 断言同步）。
- `pnpm --dir apps/site-renderer test` / `build` 通过（locale-switcher 下拉）。
- 真实栈（vite dev + Core 8080）浏览器实测三处：设置页语言控件、站点详情文案、
  读者端语言下拉切换。
