# 文档链接与段落摘录 — 实施计划与数据清理

- 日期：2026-11-21
- 状态：已完成（P3-E09 五项全部收口）。`P3-T032`（合同/迁移/清理方案）已完成（Done / `self_review_passed`，自审，证据 [P3-T032](../issues/evidence/P3-T032.md)）：KDoc V1-only、Publication V2 `excerpts[]`、OpenAPI `0.76.0`、跨站点合同退役、迁移 `0056`、清理 dry-run（ROLLBACK）均已落地。`P3-T033`（构建解析/摘录冻结/诊断与风险）已完成（Done / `self_review_passed`，自审，证据 [P3-T033](../issues/evidence/P3-T033.md)）：OpenAPI `0.77.0`、迁移 `0057`、Publication V2 写入、链接降级、摘录冻结、诊断/告警/Audience 风险与 V1/V2 构建校验均已落地。`P3-T034`（Admin 块级引用/编辑与站点预览）已完成（Done / `self_review_passed`，自审，证据 [P3-T034](../issues/evidence/P3-T034.md)）：文本块级选择器、`documentRef` 浮层、编辑态预览点击/锚点、站点预览 V2 摘录与快照引用诊断均已落地，零契约变更。`P3-T035`（Reader/共享渲染器 V2 摘录浮层与跨站运行时代码删除）已完成（Done / `self_review_passed`，自审，证据 [P3-T035](../issues/evidence/P3-T035.md)）：共享渲染器 `resolveExcerpt`/浮层交互、Reader V1/V2 manifest 与闭包校验、离线 V2 fixture、follow/arrive 运行时删除均已落地，零契约变更。`P3-T036`（真实栈联合验收与数据清理演练）已完成（Done / `self_review_passed`，自审，证据 [P3-T036](../issues/evidence/P3-T036.md)）：隔离真实栈 41 PASS / 0 unverified（链接/摘录矩阵、Audience 风险、浮层交互、axe 1440/390、V1/V2/回滚、受限鉴权、权限、Admin 发布页/预览），§4.1/§4.2 清理在隔离库 55/130 → 57/128 表并提交，0056 三表删除；验收暴露的触屏 tap、Admin 预览 hover→click 与锚点高亮已修复。P3-E09 五项全部完成并收口。
- 范围：退役跨站点文档引用；文档间链接发布期降级；文档间块引用（段落摘录）冻结物化 + 浮层；Publication V2；旧数据清理。

## 1. 目标语义

| 场景 | 作者保存 | 发布期 | 读者 |
|---|---|---|---|
| 文档内跳章节 | `link` + `#blockId` | 对照来源精确正文校验锚点 | 锚点存在：页内跳转；缺失：纯文字 + 告警 |
| 文档间链接 | `documentLink { documentId, blockId? }` | 目标在本 Publication 可见集合：绑定 route + 锚点；否则不绑定 | 有绑定：链接；无绑定：作者原文 |
| 文档间块引用 | `documentRef { documentId, blockId }` | 冻结目标块内容进 `excerpts[]`，不要求目标属于站点来源 | 标记 + hover/聚焦/点按浮层；目标在站点时额外可“打开原文” |

不新增 KDoc 版本；Publication 升 V2。跨站点引用（V2 语法、入口、handoff、候选与表）整体删除，不保留兼容。

## 2. 合同与实现边界

### 2.1 KDoc

- 继续使用 `packages/kdoc-schema/schema.json`（V1）。删除 `schema-v2.json` 及 TS/Go V2 生成物。
- 语义校验新增：`documentRef` 必须携带非空 `blockId`；`documentLink` occurrence 规则不变。
- `documentRef` 子树含绑定型块（`image`/`attachment`/`snippetRef`/`documentRef`/`apiRef`/`embed`）时，发布期该摘录不可用；作者保存阶段允许先建立引用。

### 2.2 Publication V2

```json
{
  "schema": "publication",
  "version": 2,
  "publicationId": "pub_…",
  "site": { "…": "V1 字段原样" },
  "documents": [
    {
      "documentId": "d_…",
      "body": { "schema": "kdoc", "version": 1, "type": "document", "content": [] },
      "bindings": {
        "assets": [], "snippets": [], "apis": [],
        "documents": [
          { "blockId": "b_link", "occurrenceId": "link_…", "documentId": "d_target", "targetLocale": "zh-CN" }
        ]
      }
    }
  ],
  "excerpts": [
    {
      "sourceBlockId": "b_ref",
      "sourceLocale": "zh-CN",
      "available": true,
      "target": {
        "documentId": "d_target", "revision": 3,
        "locale": { "target": "zh-CN", "actual": "zh-CN", "fallback": false },
        "title": "目标文档标题", "blockId": "b_paragraph",
        "content": [ { "type": "paragraph", "id": "b_paragraph", "content": [] } ]
      }
    },
    { "sourceBlockId": "b_ref_unavailable", "sourceLocale": "zh-CN", "available": false }
  ]
}
```

- 新生成 Publication 一律 `version: 2`；`excerpts` 为空也写空数组。Reader 接受 V1 与 V2。
- `bindings.documents[]` 只包含已解析目标；悬空 `documentLink` 没有 binding。
- 每个 `documentRef` 必须恰有一个 `excerpts[]` 条目；`available:false` 不携带目标身份、标题、revision 或隐藏计数。
- 摘录 `content` 使用 KDoc V1 块定义；不新增 KDoc 版本。`excerpts` 条目按 `(sourceBlockId, sourceLocale)` 唯一：`sourceLocale` 是来源文档条目的目标语言（P3-T033 增补的必写字段），同一块被多个目标语言发布时各冻结一次；历史单语言 fixture 可省略并按单条匹配。
- 公共读者制品直接读取 `publications.manifest`；删除 reader/candidate/handoff 封套与 `publication_cross_site_candidates`。
- FAQ/Snippet 第一版不产生可用摘录；FAQ payload 保持 V1。P3-T033 选择“发布期标为不可用”：片段正文中的 `documentRef` 产生目标无关的 `available:false` 条目以满足 V2 闭合并计入 `excerpt_unavailable`；FAQ 答案中的 `documentRef` 不产生摘录，仅在目标可见时保留 V1 binding。T034 仍隐藏 FAQ/Snippet 的块引用入口。

### 2.3 OpenAPI

- 版本递增（预计 `0.76.0`，以实际 validate 计数为准）。
- 删除：`listCrossSiteDocumentTargets`、`KDocV2`、`EditorialKDoc` 联合、跨站点诊断/handoff 相关 schema、跨站点问题码。
- 新增/替换：Publication V2 响应与 `PublicationExcerpt` 类型；`EditorialKDoc` 回归 KDoc V1；构建告警枚举增加 `document_link_text_only`、`anchor_missing`、`excerpt_outside_sources`、`excerpt_scope_restricted`、`excerpt_unavailable`、`excerpt_binding_unsupported`、`excerpt_audience_risk`。
- `PublicSitePublication` 不再返回跨站点 `links`；保留 V1/V2 manifest。

### 2.4 迁移

- `0056_retire_cross_site.sql`：`DROP TABLE publication_cross_site_candidates; DROP TABLE cross_site_handoffs; DROP TABLE cross_site_target_snapshots;`（按依赖顺序，先删引用方）。
- 表数量与迁移计数在 `db-smoke` / `db-constraints` / toolchain manifest 同步。
- 内容重写不属于 schema 迁移；按 §4 一次性执行。

## 3. 构建解析规则

### 3.1 链接

扫描来源文档正文中的 `link` 与 `documentLink`：

1. 普通 `link` `#blockId`：来源固定正文中存在该 block → 保留；不存在 → 读者渲染文字，构建告警 `anchor_missing`。
2. `documentLink` occurrence：目标 `(documentId, targetLocale)` 在本次 Publication 可见集合，且可选锚点存在于固定目标正文 → 生成 binding；否则不生成 binding，读者渲染文字，构建告警 `document_link_text_only`。
3. 构建继续；诊断提供来源文档、occurrence/block 定位与掩码原因。不得泄露目标标题/存在性给无权限读者。

### 3.2 摘录

扫描来源文档正文中的 `documentRef` 块：

1. 目标 `(documentId, targetLocale)` 取精确已批准 Revision（不跟随站点来源、产品版本或导航；第一版不做语言回退）。
2. 检查构建会话对目标的读取权、目标 Space/Document 归档状态、**权限边界**（目标 Space 非 `inherit` 或 Document 为 `custom` 时，必须已明确列入本站来源，否则不可用）、块存在性、块子树是否含绑定型块。
3. 可用：冻结块子树、目标标题、revision、locale 到 `excerpts[]`；来源块在可见集合时同时生成一个 document binding（用于“打开原文”）。
4. 不可用：写 `available:false` 条目与告警；不阻断构建。
5. 目标来自站点来源之外且为普通 `inherit` Space：额外 `excerpt_outside_sources` 告警；目标 Space/Document 为受限/自定义权限但未列入来源：`excerpt_scope_restricted`；公开站点目标 Audience 非 Public：`excerpt_audience_risk` 并进入 Audience 风险确认覆盖集合。

### 3.3 诊断与激活

- 告警显示在快照生成/构建/激活面板；有告警时自动激活不成立（沿用 ADR-003）。
- 发布参考诊断复用既有 `PublicationReferenceDiagnostic` 读模型，新增 `document_link`/`excerpt` 种类；不可见目标只返回掩码 code。
- 旧 Publication 不重写；回滚复用历史成功制品。历史跨站点构建制品不再作为回滚目标。

## 4. 数据清理与部署顺序

> 先备份并停止写入。以下内容重写是有意的历史清理，不是兼容层；只在维护窗口执行。Revision 表由表 owner（开发 compose 中为 `postgres`）操作。

### 4.1 预检查

```sql
SELECT 'document_working_copies' t, count(*) FILTER (WHERE body::text LIKE '%crossSite%') cross_site,
       count(*) FILTER (WHERE body->>'version' = '2') v2 FROM document_working_copies
UNION ALL SELECT 'document_revisions', count(*) FILTER (WHERE body::text LIKE '%crossSite%'),
       count(*) FILTER (WHERE body->>'version' = '2') FROM document_revisions
UNION ALL SELECT 'faq_working_copies', count(*) FILTER (WHERE answer::text LIKE '%crossSite%'),
       count(*) FILTER (WHERE answer->>'version' = '2') FROM faq_working_copies
UNION ALL SELECT 'faq_revisions', count(*) FILTER (WHERE answer::text LIKE '%crossSite%'),
       count(*) FILTER (WHERE answer->>'version' = '2') FROM faq_revisions
UNION ALL SELECT 'snippet_working_copies', count(*) FILTER (WHERE body::text LIKE '%crossSite%'),
       count(*) FILTER (WHERE body->>'version' = '2') FROM snippet_working_copies
UNION ALL SELECT 'snippet_revisions', count(*) FILTER (WHERE body::text LIKE '%crossSite%'),
       count(*) FILTER (WHERE body->>'version' = '2') FROM snippet_revisions;
```

当前开发库实测：`document_working_copies` 2 行、`document_revisions` 4 行含 `crossSite`；其余 4 表为 0。清理后应全部为 0。

### 4.2 内容重写（已在本地库事务内演练，最终 ROLLBACK 未落盘）

```sql
BEGIN;

-- Revision 不可变触发器需临时关闭；提交前必须重新启用。
ALTER TABLE document_revisions DISABLE TRIGGER USER;
ALTER TABLE faq_revisions DISABLE TRIGGER USER;
ALTER TABLE snippet_revisions DISABLE TRIGGER USER;

CREATE OR REPLACE FUNCTION pg_temp.strip_cross_site(node jsonb)
RETURNS jsonb LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
  result jsonb := '{}'::jsonb;
  arr jsonb := '[]'::jsonb;
  k text;
  v jsonb;
  newmarks jsonb;
BEGIN
  CASE jsonb_typeof(node)
    WHEN 'object' THEN
      IF node->>'type' = 'crossSiteDocumentRef' THEN
        RETURN jsonb_build_object(
          'type','paragraph',
          'attrs','{}'::jsonb,
          'content', jsonb_build_array(jsonb_build_object(
            'type','text',
            'text', COALESCE(node->'attrs'->>'label','')
          ))
        );
      END IF;
      FOR k, v IN SELECT * FROM jsonb_each(node) LOOP
        IF k = 'marks' AND jsonb_typeof(v) = 'array' THEN
          SELECT COALESCE(jsonb_agg(x), '[]'::jsonb) INTO newmarks
          FROM jsonb_array_elements(v) AS m(x)
          WHERE x->>'type' <> 'crossSiteDocumentLink';
          IF jsonb_array_length(newmarks) > 0 THEN
            result := result || jsonb_build_object(k, newmarks);
          END IF;
        ELSIF k = 'content' AND jsonb_typeof(v) = 'array' THEN
          SELECT COALESCE(jsonb_agg(pg_temp.strip_cross_site(x)), '[]'::jsonb) INTO arr
          FROM jsonb_array_elements(v) AS c(x);
          result := result || jsonb_build_object(k, arr);
        ELSE
          result := result || jsonb_build_object(k, v);
        END IF;
      END LOOP;
      RETURN result;
    WHEN 'array' THEN
      SELECT COALESCE(jsonb_agg(pg_temp.strip_cross_site(x)), '[]'::jsonb) INTO arr
      FROM jsonb_array_elements(node) AS a(x);
      RETURN arr;
    ELSE
      RETURN node;
  END CASE;
END $$;

CREATE OR REPLACE FUNCTION pg_temp.normalize_kdoc(node jsonb)
RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN node->>'schema' = 'kdoc' AND node->>'version' = '2'
    THEN pg_temp.strip_cross_site(node) || '{"version":1}'::jsonb
    ELSE pg_temp.strip_cross_site(node) END
$$;

UPDATE document_working_copies SET body = pg_temp.normalize_kdoc(body)
WHERE body::text LIKE '%crossSite%' OR body->>'version' = '2';
UPDATE document_revisions SET body = pg_temp.normalize_kdoc(body)
WHERE body::text LIKE '%crossSite%' OR body->>'version' = '2';
UPDATE faq_working_copies SET answer = pg_temp.normalize_kdoc(answer)
WHERE answer::text LIKE '%crossSite%' OR answer->>'version' = '2';
UPDATE faq_revisions SET answer = pg_temp.normalize_kdoc(answer)
WHERE answer::text LIKE '%crossSite%' OR answer->>'version' = '2';
UPDATE snippet_working_copies SET body = pg_temp.normalize_kdoc(body)
WHERE body::text LIKE '%crossSite%' OR body->>'version' = '2';
UPDATE snippet_revisions SET body = pg_temp.normalize_kdoc(body)
WHERE body::text LIKE '%crossSite%' OR body->>'version' = '2';

-- 校验：必须全部为 0；同时抽查原文仍在（示例：多客户）
SELECT count(*) AS cross_site_left FROM document_revisions WHERE body::text LIKE '%crossSite%';
SELECT count(*) AS v2_left FROM document_revisions WHERE body->>'version' = '2';

ALTER TABLE document_revisions ENABLE TRIGGER USER;
ALTER TABLE faq_revisions ENABLE TRIGGER USER;
ALTER TABLE snippet_revisions ENABLE TRIGGER USER;

COMMIT;
```

要点：

- `crossSiteDocumentLink` 只删 mark，保留作者文字与其余格式；`crossSiteDocumentRef` 以 `label` 文字段落替代。
- 若任一校验非 0，立即 `ROLLBACK`，不要提交。
- 清理后 Core 的严格 KDoc 读取只应看到 V1；任何残留 V2 都会失败。
- 开发 compose 中以 `postgres` 执行；应用账号 `docfabric_app` 不是表 owner，不能关闭触发器。

### 4.3 表与制品

1. 部署包含迁移 `0056` 的新代码；三张跨站点表被删除。
2. 新 Reader 直接读取 `publications.manifest`，当前 V1 公开站点可继续服务；不再依赖 `publication_cross_site_candidates.reader`。
3. 历史跨站点构建（含 `cross_site_text_only` 告警或候选行）不再作为回滚目标；如需彻底清空历史，可在维护窗口删除对应 `publication_builds` / `publication_activations`，再重新生成快照/构建/激活。
4. 若选择“全量重置”，可直接重建开发库并重新 seed；该路径不保留任何 V2 字节，适合演示环境，不作为默认生产迁移方案。

### 4.4 部署顺序

1. 备份数据库；停止管理端写入与 Worker。
2. 执行 §4.2 内容重写并校验为 0。
3. 部署新 Core / Worker / Admin / Renderer（含迁移 `0056`）。
4. 依次执行：站点「生成快照」→「构建」→「激活」；确认摘录浮层与链接降级符合预期。
5. 旧的 V1 Publication 仍可读；需要摘录的站点必须产生新的 V2 Publication。

## 5. 任务拆分

| Issue | 范围 | 依赖 |
|---|---|---|
| [P3-T032](../issues/phase-3/P3-T032.md) | ADR-055、KDoc V1 收敛、Publication V2 合同、OpenAPI、迁移 `0056`、跨站点合同/代码删除 | 当前 HEAD（Done / `self_review_passed`） |
| [P3-T033](../issues/phase-3/P3-T033.md) | Core/Worker 链接降级、摘录冻结、诊断、Audience 风险、V2 写入 | P3-T032（Done / `self_review_passed`） |
| [P3-T034](../issues/phase-3/P3-T034.md) | Admin 块级引用、移除跨站入口、编辑预览点击/浮层、告警展示 | P3-T032、P3-T033（Done / `self_review_passed`） |
| [P3-T035](../issues/phase-3/P3-T035.md) | Reader/Preview Publication V2、摘录浮层、跨站运行时代码删除 | P3-T032、P3-T033（Done / `self_review_passed`） |
| [P3-T036](../issues/phase-3/P3-T036.md) | 真实栈联合验收、数据清理演练、文档收口（Done / `self_review_passed`） | P3-T033、P3-T034、P3-T035 |

## 6. 风险与限制

- **内容边界扩大**：摘录可包含站点来源之外的内容；必须依赖构建告警与公开站点 Audience 风险确认，不能把“能引用”当成“已授权发布”。
- **历史不可变语义**：清理会重写 Revision 正文；这是用户明确授权的一次性退役操作，之后 Revision 仍恢复不可变。
- **回滚边界**：跨站点时代的构建制品不再兼容；旧 Publication 可读，但回滚目标需是新代码生成的 V2 制品。
- **摘录体积/性能**：第一版限制为无绑定文本块；递归、素材、Snippet 需要后续 ADR 扩展。
- **搜索**：摘录内容不单独索引；若未来需要，另行决定 canonical 与重复命中规则。
- **FAQ/Snippet**：第一版不产生摘录；编辑器入口与校验需保持一致，避免“可保存但发布不可用”的隐性分支。
