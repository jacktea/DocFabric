# `@docfabric/ui`

Shared shadcn/ui (Radix base, non-RSC) component primitives and semantic console theme system for DocFabric Admin Web and editor React chrome (`P2-T055`).

## Boundaries

- Only depends on pure UI primitives (`radix-ui`, `lucide-react`, `react-day-picker`, `sonner`, `class-variance-authority`, `clsx`, `tailwind-merge`, `tw-animate-css`).
- Declares `react` and `react-dom` as `peerDependencies` so consumers never mount duplicate React instances.
- Must **never** depend on `admin-web`, `@docfabric/core-client`, `@docfabric/kdoc-*`, or `@docfabric/site-renderer`.
- Upstream `shadcn` registry metadata, hashes, fetch timestamps, license (`MIT`), and local customizations are recorded in [UPSTREAM-PROVENANCE.json](UPSTREAM-PROVENANCE.json).

## Commands

```sh
pnpm --dir packages/ui run lint
pnpm --dir packages/ui run test
pnpm --dir packages/ui run build
```
