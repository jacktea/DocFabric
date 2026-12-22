# DocFabric

English | [简体中文](./README.zh-CN.md)

DocFabric is a unified documentation knowledge platform for products, projects, and organizations. It maintains content in a single knowledge core and publishes that content to independent sites for different audiences and channels: product help centers, FAQ sites, Developer Portal / API docs, and internal knowledge bases.

Content is decoupled from sites: a single document can be used by many sites at once. Each publication is a complete, immutable site version that can be activated, rolled back, or deactivated at any time. All data stays in your own database and object storage, so fully private deployments are supported.

## Features

### Content authoring

- Block-based rich text editor: tables (merge/split, column widths, background colors), image upload and cropping, drawing board, LaTeX formulas, automatic heading numbering, multi-column layouts, code blocks, and more.
- Document templates: create documents from templates, save documents as templates, and organize templates by category.
- Reusable content (snippets): reference one piece of content in many places and maintain it centrally.
- Document links and block excerpts: quote paragraphs from other documents; the quote freezes into an immutable snapshot when the source updates.
- Multi-language content: maintain language variants of the same document; sites serve the variant matching each reader's language.
- Import and export: Markdown import (single files and directory archives), lossless native `.dfpkg` package import/export, PDF, Word (DOCX), and Markdown document export, and static site export for CDN/OSS hosting.

### Review and publishing

- Editorial workflow: draft → review → approval → publication. Editorial approval and going live are two separate actions, so draft content never affects live sites.
- Review collaboration: reviewer assignment, a "waiting for my review" list, annotations, revisions with diff comparison, and project-level approval gates (warn/block).
- Bulk operations: a document management view (tree table) and bulk actions scoped to folders.
- Multi-site publishing: one project can produce many sites; publications are immutable snapshots with explicit/automatic activation and historical rollback.
- Site management: public sites and restricted sites (login required), site entry slugs and domain management, SEO and redirects.

### Reader-facing sites

- Standalone site renderer: one stateless, horizontally scalable process serves all sites by hostname and path.
- Reading experience: navigation tree, full-text search with a quick search palette, scroll position highlighting, and fullscreen image gallery.
- Reader insights: access analytics (PV/UV) and content feedback votes.
- Site-level MCP: once enabled, AI agents can retrieve published content directly (anonymous access optional).

### FAQ and API docs

- FAQ: multiple categories, linked documents, and language variants, publishable as a standalone FAQ site.
- Developer Portal: structured OpenAPI import, API reference reading, and Try-It debugging — API docs never degrade into plain articles.

### Internal knowledge base

- Organization → project → space hierarchy with RBAC permissions; search and access are permission-aware end to end.
- Team and member management, OIDC single sign-on.
- Restricted sites support local accounts and organization identity login.

### AI assistance

- Author-side AI generation: after an administrator configures a model connection (intranet/local endpoints supported), authors can use AI to help generate documents and other content.
- Admin MCP: AI agents can explore knowledge spaces, retrieve content, draft documents and FAQs, and submit for human review — AI output never bypasses human review to go live.
- `docfabric agent install`: one command installs the Skill and MCP registration for agent clients such as Claude Code / Codex.

### Integration and automation

- REST API: OpenAPI-first contract with separate admin and reader endpoints.
- Outbound webhooks: push business events to external systems; failed deliveries can be replayed from the admin UI.
- `docfabric` CLI: bulk Markdown import, publication builds, and asset uploads — suitable for pushing content from CI/CD into a deployed DocFabric.

### Governance and operations

- Audit logs: dual-ledger retention with CSV/JSON export.
- Background queue (Outbox DLQ) UI: classified replay, bulk retry, and explicit dismissal of failed jobs.
- Backup and restore: backup/restore/verify tooling for the database and object storage, with an operations manual.
- Observability: Prometheus `/metrics` on all three processes (server / worker / renderer), with Grafana dashboards and alert templates.
- Content governance: broken-link detection, owners and review dates, expiration rules, and a project governance dashboard.
- High-concurrency deployment baseline: PgBouncer transaction-mode pooling, fast/slow worker separation, and multi-replica topology.

## Quick start (self-hosting)

Any host with Docker + Compose v2 works — no source checkout, no Go / Node.js / pnpm required:

```sh
curl -fsSL https://raw.githubusercontent.com/jacktea/DocFabric/main/deploy/install.sh | bash
```

The installer automatically pulls prebuilt images (Aliyun ACR public mirror by default; GHCR also works after login), generates random secrets, runs database migrations, starts all services, and guides you through creating the first organization administrator. By default every port binds to `127.0.0.1` only; the interactive install can open LAN access after confirmation.

Typical first-use path:

1. Open the admin console at `http://localhost:8080/admin/` and sign in with the initial administrator account.
2. Create the organization, a project, and knowledge spaces, then start writing documents (or bulk-import existing Markdown via the CLI / import features).
3. After documents are submitted, reviewed, and approved, create a site, pick its content scope, and build + activate a publication.
4. Click "Visit live site ↗" on the site page to open the reader site at `http://localhost:4321/s/<slug>`.

Common operations (same script):

```sh
# Upgrade to a new version (runs forward database migrations automatically;
# upgrades require downtime — see the deployment manual for window sizing)
curl -fsSL https://raw.githubusercontent.com/jacktea/DocFabric/main/deploy/install.sh | bash -s -- upgrade

# Show service status
curl -fsSL https://raw.githubusercontent.com/jacktea/DocFabric/main/deploy/install.sh | bash -s -- status

# Uninstall (data volumes are kept by default; --purge-data deletes them too — irreversible)
curl -fsSL https://raw.githubusercontent.com/jacktea/DocFabric/main/deploy/install.sh | bash -s -- uninstall
```

For more install options (install directory, ports, bind address, non-interactive flags), reverse proxy and HTTPS topologies, upgrade downtime windows, and high-concurrency scaling, see the [deployment & operations manual](./deploy/README.md) (Chinese).

## Documentation

For users and operators (all linked docs are currently in Chinese):

- [Deployment & operations manual](./deploy/README.md): one-line install/upgrade, compose orchestration, reverse proxy topologies, upgrade downtime windows, troubleshooting.
- [Backup & restore manual](./deploy/BACKUP-RESTORE.md): backup strategy, restore and verification flows.
- [High-concurrency multi-replica deployment baseline](./docs/development/high-concurrency-deployment.md): PgBouncer, multi-replica, and database governance.
- [docfabric CLI & CI integration guide](./docs/development/cli-and-ci.md): installation, credentials, command examples, GitHub Actions / Gitea Actions recipes.

For developers:

- [Local development workflow](./docs/development/getting-started.md): from a fresh clone to all four entry points running, with health checks and troubleshooting.
- [Repository layout & tech stack](./docs/development/workspace.md): technology choices, architecture principles, and the workspace directory map.
- [Documentation map](./docs/README.md): responsibilities, lifecycle, and layered reading protocol for all docs.
- [Architecture decision records (ADR) index](./docs/adr/README.md).
- [API contract](./api/openapi.yaml): the OpenAPI 3.1 contract.

## License

DocFabric is free software: you can redistribute it and/or modify it under the terms of the [GNU Affero General Public License](./LICENSE) as published by the Free Software Foundation, either version 3 of the License, or (at your option) any later version.

This license requires that source code of modified versions be made available under the same license, including when the software is used over a network (the AGPL network clause), which keeps derivatives of this documentation platform open as well.
