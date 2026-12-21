# DocFabric 生产备份、校验与灾备恢复手册

本手册面向 DocFabric 自托管生产运维团队，覆盖 **PostgreSQL + RustFS（S3 兼容）+ Meilisearch** 三件套的一致性备份、离线/在线完整性校验、破坏性恢复及定期恢复演练（遵循 [ADR-080](../docs/adr/ADR-080-observability-audit-dlq-and-backup-ops.md) D4 与 [ADR-005](../docs/adr/ADR-005-search-projection.md)）。

## 1. 权威真源与恢复优先级

| 组件 | 角色 | 是否权威真源 | 说明 |
| --- | --- | --- | --- |
| **PostgreSQL** | 核心元数据、文档、版本、权限与审计账本 | **是** | 使用 `pg_dump -Fc --no-owner --no-acl` 逻辑备份 |
| **RustFS / S3** | 不可变 Asset、画板 Schema/SVG/PNG、发布包 ZIP、Mermaid 缓存、导出产物 | **是** | 使用 `docfabric-worker object-backup` 流式导出并校验 SHA-256 |
| **Meilisearch** | 管理端与读者端双索引及可选 Chunk 向量投影 | **否（可重建投影）** | **不**把 Meilisearch 二进制快照作为恢复真源；恢复后必须执行 `rebuild-search --all` 重建并验证物理隔离 |

> **关键不变量**：
> 1. 恢复必须严格遵守 **「对象先于元数据」**（[ADR-074](../docs/adr/ADR-074-conditional-get-and-out-of-transaction-object-io.md)）：先运行 `object-restore` 回灌 RustFS 对象，再运行 `pg_restore`，再运行 `backup-verify`，最后重建 Meilisearch 双索引。
> 2. **零密钥原则**：`backup-manifest.json`、`objects-manifest.json` 与命令日志**绝不**写入任何数据库密码、S3 Secret、Meilisearch Master Key、OIDC Secret 或 Renderer Secret。
> 3. **CLI 边界**：用户态 `docfabric` CLI 保持纯 HTTP 客户端边界；所有直连 DB/S3 的运维能力收口在 `docfabric-worker` 子命令与 `deploy/scripts/docfabric-backup.sh`。

---

## 2. RPO / RTO 建议与停写窗口

| 场景 | 建议 RPO | 建议 RTO | 推荐频率与策略 |
| --- | --- | --- | --- |
| 常规企业文档库（< 100 万对象 / < 50 GB） | **24 小时**（或 1～6 小时增量同步） | **30～60 分钟** | 每日低峰期执行一次全量 `docfabric-backup.sh backup`；配合 WAL 归档或云托管 PG PITR 可把 PG RPO 降至分钟级 |
| 高频发布站点 / 合规强审计场景 | **≤ 15 分钟**（PG PITR）+ 每日对象清单校验 | **≤ 30 分钟** | 托管 PostgreSQL 开启连续 WAL 归档；RustFS/S3 开启跨区复制或周期同步后执行 `backup-verify` |

### 停写窗口与并发一致性说明

- **备份阶段（`backup`）**：
  - `pg_dump -Fc` 使用 `REPEATABLE READ` 快照，**不持有长表锁**，正常可在不停写的情况下完成。
  - 若在备份期间存在高频资产/画板上传或导出作业，**建议在低峰期或短时只读窗口执行**（因对象列举发生在 `pg_dump` 之后，遵循「对象先于元数据写」时已提交 PG 行对应的对象均已提前写入 S3，但已过期导出文件或并发删除回收可能产生边界差异；若需绝对静止快照，可短时执行 `docker compose stop worker`）。
- **恢复阶段（`restore`）**：
  - **必须进入完整停写窗口**：`compose` 模式下脚本会自动停止 `server`、`worker`、`renderer`；`direct` 模式下请先停止全部 `docfabric-server` / `docfabric-worker` / `site-renderer` 实例并确认无活跃业务写入后再执行。

---

## 3. 内置工具与宿主机编排命令

### 3.1 `docfabric-worker` 运维子命令（支持 `--json`）

- `docfabric-worker object-backup --out <dir> [--concurrency 4] [--json]`
  - 流式导出 `DOCFABRIC_S3_BUCKET`（及可选 `DOCFABRIC_S3_PREFIX`）下全部对象至 `<dir>/objects/`，生成 `<dir>/objects-manifest.json`。
- `docfabric-worker object-restore --in <dir> [--concurrency 4] [--json]`
  - 先全量校验本地文件字节数与 SHA-256（任何缺失或篡改会在上传前立即终止），再幂等流式回灌 S3 桶。
- `docfabric-worker backup-verify --dir <dir> [--offline | --online-db] [--json]`
  - 离线校验 `backup-manifest.json` 总校验和、`postgres.dump`、文件 SHA-256 与所有对象；连库时核验 `schema_migrations` 一致性并验证 **5 张强引用对象表** 100% 存在性与 SHA-256 精确匹配：
    1. `asset_versions.object_key`
    2. `drawing_revisions.{schema,svg,png}_object_key`（`png_object_key` 允许为空，非空时强制核验）
    3. `publication_build_artifacts.object_key`
    4. `mermaid_render_cache.object_key`
    5. 未过期导出 `document_transfer_jobs.artifact_storage_key`（`direction = 'export' AND status = 'succeeded' AND expires_at > clock_timestamp()`）
- `docfabric-worker rebuild-search [--all | --project <id> | --site <id>] [--chunks] [--json]`
  - 从 PostgreSQL 真源重建 `docfabric_admin_v1` 与 `docfabric_reader_v1` 双索引（可选 `--chunks` 重建向量索引），并清理已不存在的项目/站点残留文档，严格维持双索引物理隔离。

### 3.2 `deploy/scripts/docfabric-backup.sh` 编排脚本

宿主机仅需 `bash` + Docker Compose v2（`compose` 模式）或 `pg_dump`/`pg_restore`/`psql`/`curl`/`docfabric-worker`（`direct` 模式），零 Node / Go / `awscli` 依赖。

#### 模式 A：Compose 生产栈（`deploy/compose.prod.yaml`）

```bash
# 1. 一致性备份（默认 --mode compose）
./deploy/scripts/docfabric-backup.sh backup \
  --compose-file deploy/compose.prod.yaml \
  --out /var/backups/docfabric/2026-12-21

# 2. 离线校验归档完整性
./deploy/scripts/docfabric-backup.sh verify \
  --compose-file deploy/compose.prod.yaml \
  --dir /var/backups/docfabric/2026-12-21

# 3. 在线核对 PG schema_migrations 与 5 张对象引用表 100% 覆盖
./deploy/scripts/docfabric-backup.sh verify \
  --compose-file deploy/compose.prod.yaml \
  --dir /var/backups/docfabric/2026-12-21 \
  --online-db

# 4. 破坏性灾备恢复（必须显式传 --confirm-destructive，否则 exit 2）
./deploy/scripts/docfabric-backup.sh restore \
  --compose-file deploy/compose.prod.yaml \
  --dir /var/backups/docfabric/2026-12-21 \
  --confirm-destructive

# 5. 按核查清单拉起应用并验证就绪探针
docker compose -f deploy/compose.prod.yaml up -d --wait
```

#### 模式 B：外部托管数据库与 S3（`--mode direct`）

导出标准环境配置（可通过 `--env-file /etc/docfabric/ops.env` 传入，**勿提交至版本库**）：

```bash
export PGHOST=pg.internal PGPORT=5432 PGUSER=docfabric_admin PGPASSWORD=... PGDATABASE=docfabric
export AWS_ENDPOINT_URL_S3=https://s3.internal AWS_REGION=us-east-1
export AWS_ACCESS_KEY_ID=... AWS_SECRET_ACCESS_KEY=... DOCFABRIC_S3_BUCKET=docfabric
export DOCFABRIC_MEILISEARCH_URL=https://meili.internal DOCFABRIC_MEILISEARCH_API_KEY=...

./deploy/scripts/docfabric-backup.sh backup --mode direct --out /var/backups/docfabric/2026-12-21
./deploy/scripts/docfabric-backup.sh verify --mode direct --dir /var/backups/docfabric/2026-12-21 --online-db

# 停写全部 server/worker/renderer 后执行：
./deploy/scripts/docfabric-backup.sh restore --mode direct --dir /var/backups/docfabric/2026-12-21 --confirm-destructive
```

---

## 4. 外部对象存储同步选项（大容量推荐）

当对象库规模达到数百 GB 或跨机房容灾时，可在本地全量导出之外选择以下方案：

1. **云 S3 / 对象存储原生跨区复制（CRR）或版本控制**：
   - 将 RustFS / S3 桶开启版本控制与异地同步；灾备时将同步目标桶的凭证注入 `docfabric-worker backup-verify --dir <pg-and-manifest-dir> --online-db` 或直接将同步目录挂载为 `--in <dir>`。
2. **增量镜像同步（`rclone sync` / S3 同步至加密冷备）**：
   - 使用 `docfabric-backup.sh backup` 输出的标准化 `objects/` 与 `objects-manifest.json`，再通过加密传输（如 `rsync` / `restic` / `borg`）推送至异地备份存储；异地拉回后务必执行一次 `docfabric-backup.sh verify --dir <dir>` 复核 SHA-256 树。

---

## 5. 定期恢复演练步骤（建议每季度至少一次）

1. **准备隔离演练环境**：拉起一套独立的 PostgreSQL 17.2 + RustFS + Meilisearch + `server` / `worker` / `renderer`（切勿指向生产库或生产桶）。
2. **校验备份包**：在演练机上运行 `docfabric-backup.sh verify --dir <backup-dir>`，确认退出码为 `0`。
3. **模拟灾难毁损**：清空演练环境数据库、清空演练 S3 桶、清空 Meilisearch 索引。
4. **执行恢复**：运行 `docfabric-backup.sh restore --dir <backup-dir> --confirm-destructive`（含 AI 向量时可附加 `--chunks`）。
5. **复核门禁**：
   - 确认 `backup-verify --online-db` 输出 5 张表引用 100% 匹配；
   - 启动 `server` / `worker` / `renderer` 并检查 `/readyz` 与 `/_healthz` 返回 `200`；
   - 登录管理端抽查 Asset 预览、画板 SVG/PNG 渲染、已发布站点访问、`admin` 与 `reader` 双端搜索结果隔离无串库；
   - 记录演练耗时作为实际 RTO 基线更新至运维台账。
