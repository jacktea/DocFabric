# 执行证据（Evidence）

本目录是各 Issue 与 Gate 的验证证据链，Gate 判定与 Done 认定以此为准。索引与规则：

## 结构

- `P<x>-T<nnn>.md` / `P<x>-EXIT*.md` — 每个 Issue/Gate 一份证据文件（验证命令、退出码、结果、未验证项）
- `logs/<ID>/` — 命令输出日志（`core-integration.log`、`*-commands.json` 失败台账等）
- `screenshots/<ID>/` — 浏览器截图（`report.json` 记录捕获段）
- `<ID>-audit.mjs` / `*-check.py` / `<ID>-review.md` — 固定审计脚本、规划校验脚本与自审记录

## 规则

1. 证据提交后**不回改**；后续任务引用旧证据时新增条目，不改写历史。
2. 审计/校验脚本中硬编码的文档路径在仓库重组后允许做**纯路径适配**（不改逻辑），并在对应 Issue 的 Execution Record 或脚本头注记。
3. 2026-11-19 文档重组的路径适配已完成；本 README 是 evidence 区唯一新增的管理文件。
4. 历史截图 PNG 与 report 字节冻结，除非任务明确声明重摄并恢复基线字节。

任务状态以 [../registry.json](../registry.json) 为准；本目录只回答“验证做了什么、结果如何”。
