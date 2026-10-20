# P1-T012 separate self-review — 2026-10-20

Candidate: `55e51e0edcd2b97238eb9bfce852ca213170f62d`.
Reviewer: the same Codex (GPT-6), in a separate review pass after the local
Review commit. **Self-review, not independent review**.
Cwd: `/Users/xiaogang/github/jacktea/DocFabric`.

## Scope and findings

Reviewed all sixteen candidate files, including the complete new HTTP journey,
four production query substitutions, runner, fixed-baseline audit, registry,
Issue/status, evidence/commands and next-session handoff, against the formal
protocol, approved design semantics, fifteen migrations and Phase 1 acceptance
in PLAN.md/GATES.md. Inspected the full production diff separately: authorization
joins, principal arguments, permission locks, filters, snapshots and replay paths
are unchanged. The audit enforces exactly four COLLATE substitutions and protects
old schema/migration/fixture/codegen/Worker bytes and all eleven previous suites.

No blocking runtime defect found. The new suite crosses module boundaries through
actual APIs and uses real object bytes; trusted SQL is restricted to bootstrap,
fault injection, observation and adversarial ordering identities. Role grants are
actual API mutations, so custom grants, revoke/replay and administrator governance
are exercised together with the existing four-role suites. Save races use two
HTTP instances and independent result slots; concurrent closures do not mutate
the key counter. Exact history, consumer independence and future defaults are
checked before and after later operations. The late audit failure checks complete
editorial state and business/event/audit counts before retrying the same key;
500 injections are excluded from declared OpenAPI success counts.

The four Z/a cases discriminate real locale order from ASCII and inspect both
the first page and continuation on the second instance. Earlier A/aZ probes were
recognized as nondiscriminating and replaced; their pass is not sorting evidence.
The original eleven suites and their 1140 responses remain; the new suite adds
120. The runner requires predecessor coverage and the full formal operation set,
then validates all event/audit schemas, envelope columns and exact immutable tuples.
Historical audit bytes are preserved rather than rewritten for T012.

One documentation finding was repaired: the new handoff requested the nonexistent
`docs/plans/PHASE-1.md` and its Exit Criteria. Only `docs/plans/PHASE-0.md` exists;
the actual Phase 1 plan and acceptance are in `PLAN.md#phase-1--knowledge-core`
and `docs/issues/phase-1/README.md`, plus GATES P1-EXIT. The handoff now names
those existing owning sources. No new plan or product rule was invented. This
repair changes documentation only; runtime test results still apply to identical
source bytes. There are no unresolved findings within T012 scope.

## Verification and disposition

All eleven required commands passed on the delivered runtime source, including
1260 live responses and 477 paired events/audits. Root tests with skipped opt-in
database suites are not cited as real database acceptance. Migration/constraints
use temporary isolated databases; process smokes prove startup/shutdown, while
joint and prior suites prove business behavior. No timeout is labeled a pass.
The command ledger preserves the actual failed development runs and fixes.

After the documentation repair, local path/contract/registry consistency and
the fixed-baseline audit passed again before Done: zero missing local Markdown
targets, runtime sources identical to candidate, diff check exit 0, audit exit 0
(17 current files, 885 historical files, 93 other Issues, 9 Gates and fifteen
migrations protected). No API/fixture/schema,
generated code, dependency, migration or worker consumer changed. KDoc does not
gain an invented Asset version field; Publication binding and complete UI/search
remain future work. Worker probe-only/missing-business-handler retry boundaries
remain explicit. No push, merge, deployment or external model execution occurred.

The next candidate is **P1-EXIT as a separately authorized Gate assessment**.
Its twelve Issue dependencies can become satisfied when T012 is Done; that is
necessary but does not itself pass any Gate criterion. P1-EXIT stays
Planned/unowned, and all other Issue/Gate records remain byte-equivalent to the
starting baseline. The prepared handoff requires fresh HEAD/dependency/evidence
review and a new fixed audit, then Review and separate review before any Gate Done.
