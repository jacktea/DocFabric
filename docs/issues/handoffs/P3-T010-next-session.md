# 下一会话提示词 — P3-T010（仅准备，未启动）

在 `/Users/xiaogang/github/jacktea/DocFabric` 只执行 **P3-T010 — 公开 Help Center 与文档阅读**。继续 `codex/phase-3-publishing`，以现场HEAD为Git基线；先检查 cwd/branch/HEAD/status/remote，保护全部已有提交和修改。不要执行T012/T013/T014、放行P3-EXIT、push/merge/deploy或调用其他外部执行模型。

先读 AGENTS.md、README/STATUS/PLAN Phase3、docs/issues/README/registry/GATES/DEPENDENCIES/TRACEABILITY、phase-3/README及P3-T010。核对P2-EXIT、P3-T004/T005 Done证据；读取T006/T007/T008/T009和T011证据/台账/ADR，先执行 `node docs/issues/evidence/P3-T009-audit.mjs` 验证交付基线。T010保持Planned/outline/owner null：完成Refinement Before Ready和冻结规则复核后再Ready→In Progress，登记Owner/开始状态/现场基线。不要只凭目录或mock通过宣称业务完成。

读取最终人工冻结决定、REVIEW-INDEX及STATE-ACCEPTANCE-MATRIX，首页 `d43385ccb5774de59345cc64c14655fc`、阅读 `556b55bfc8d04c4eb12c7f54b39b5832`及附带纠正。核对ADR-003/007/022/023/024/025/026/**027**、api/PROTOCOL、Publication V1正式Schema及完整性校验器、真实Astro/kdoc-renderer/theme-default/site-sdk、Core/Worker build与head代码。

当前合同：OpenAPI **0.21.0 /85操作/54路径**；forward **0025 /25迁移/69表**；事件 **30来源/39写操作**。旧path/schema、fixture entries/sequences、0001～0025 SQL、旧Issue/Gate和历史截图必须保护。候选ZIP目前含Manifest、完整八令牌主题和固定资源，不等于公开HTML或CDN已经部署。T008与T009使当前指针可变：消费必须将 `sites.current_publication_id` 和 `site_activation_heads.build_id` 作为同一精确head，不能混用新草稿/最新资源。回滚仅复用历史成功包，不能重建或覆盖历史；主题V2从Publication行内完整主题读取，Manifest四令牌子集不足以重建完整主题。

本项实现真实固定Manifest驱动的公开Help Center首页、文档阅读、独立导航/目录/PreviousNext、代码/表格/长标题和窄屏。只消费精确Publication与固定Asset/Snippet版本，后台Shell/内部ID不进入Reader。按正式边界细化制品生成与读取接口；如需新增契约/迁移，additive并同步ADR/fixture/生成物，不能改写旧候选制品或用临时私有格式绕过Schema。发现冻结冲突记录文件/冲突点/影响，暂停受影响部分。受限站点运行时鉴权在Phase7；不把Audience当ACL。Search/FAQ分别待Phase4/5，禁止伪造实时检索/FAQ集成；显式停站与归档联合行为归T012，不在本项自动执行。

验收包括根六项、适用Admin/Renderer tests/build、真实PostgreSQL/HTTP/RustFS/Worker与公开产物实际阅读：当前head/激活/历史回滚一致性，草稿/后续批准/素材替换不改旧页面，locale隐藏/显式回退、路由/资产完整性、无权限/错误/缺制品、键盘与三档响应式、代码复制/PreviousNext/目录可用。截图不证明发布原子性或权限。Go PATH使用 `$HOME/.go/go1.25.5/bin`；异步命令持久独立日志，台账分配/回写加锁，超时不算通过。新真实集成追加在旧全局计数断言之后并加入runner/LIVE_CONTRACT，复用正式编译校验器，保留旧负例/超时。

完成实现与证据后先Review、本地提交候选，再单独自审（明确非独立审查），通过才Done。同步Execution Record/registry/STATUS/Phase README及必要契约/ADR/fixture；完成必要本地提交。最后给下一条可执行任务的复制提示词，不自动开始。
