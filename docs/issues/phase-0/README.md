# Phase 0 — Architecture Bootstrap

[总入口](../README.md) · [注册表](../registry.json) · [依赖](../DEPENDENCIES.md) · [设计覆盖](../TRACEABILITY.md)

本阶段 21 个 Issue，归为 9 个 Epic。21 个原有 Ticket 编号保留，执行规格已补齐；21/21 Done + P0-EXIT，已合并 main。状态始终以注册表为准。

## P0-E01

Repository Bootstrap

- [P0-T001 — 初始化 Monorepo 结构](P0-T001.md)
- [P0-T002 — 开发工具链基线](P0-T002.md)

## P0-E02

Architecture Decisions

- [P0-T003 — 建立 ADR](P0-T003.md)

## P0-E03

KDoc Contract

- [P0-T004 — 定义 KDoc V1 JSON Schema](P0-T004.md)
- [P0-T005 — KDoc Fixture 与 Validator](P0-T005.md)
- [P0-T006 — KDoc Migration Framework](P0-T006.md)

## P0-E04

Publication Contract

- [P0-T007 — 定义 Publication Schema V1](P0-T007.md)
- [P0-T008 — Publication Fixture](P0-T008.md)

## P0-E05

REST/OpenAPI Contract

- [P0-T009 — 创建 `api/openapi.yaml`](P0-T009.md)
- [P0-T010 — 统一错误与并发协议](P0-T010.md)
- [P0-T011 — Client/Server Codegen Spike](P0-T011.md)

## P0-E06

Database Foundation

- [P0-T012 — 第一批 PostgreSQL Migration](P0-T012.md)
- [P0-T013 — 数据约束](P0-T013.md)

## P0-E07

Runtime Foundation

- [P0-T014 — Go Server Skeleton](P0-T014.md)
- [P0-T015 — Worker Skeleton](P0-T015.md)
- [P0-T016 — Admin Web Skeleton](P0-T016.md)
- [P0-T017 — Astro Renderer Skeleton](P0-T017.md)

## P0-E08

Local Infrastructure

- [P0-T018 — Docker Compose](P0-T018.md)
- [P0-T019 — Local Developer Workflow](P0-T019.md)

## P0-E09

CI & Contract Tests

- [P0-T020 — CI Baseline](P0-T020.md)
- [P0-T021 — Contract Compatibility Tests](P0-T021.md)

## Exit

[P0-EXIT](../GATES.md#p0-exit) 汇总本阶段联合验收，Issue Done 不自动等于 Gate Done。
