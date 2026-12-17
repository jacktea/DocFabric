# Triage Labels

技能使用五个标准 triage 角色。本文件把角色映射到本仓库 tracker 中实际使用的标签字符串。

| Label in mattpocock/skills | Label in our tracker | Meaning                                  |
| -------------------------- | -------------------- | ---------------------------------------- |
| `needs-triage`             | `needs-triage`       | Maintainer needs to evaluate this issue  |
| `needs-info`               | `needs-info`         | Waiting on reporter for more information |
| `ready-for-agent`          | `ready-for-agent`    | Fully specified, ready for an AFK agent  |
| `ready-for-human`          | `ready-for-human`    | Requires human implementation            |
| `wontfix`                  | `wontfix`            | Will not be actioned                     |

本仓库使用本地 `docs/issues/` tracker（见 `docs/agents/issue-tracker.md`），没有原生 label 字段。技能需要应用某个 triage 标签时，将上表中的字符串记录在目标 Issue 文件或 `docs/issues/registry.json` 的说明字段中；不要因为标签不存在而拒绝操作。
