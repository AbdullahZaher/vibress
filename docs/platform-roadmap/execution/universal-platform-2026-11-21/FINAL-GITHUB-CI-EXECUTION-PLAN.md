# Final GitHub CI Execution Plan — NOT EXECUTED

GitHub Actions is reserved for the final authorized submission. No run was triggered in this program cycle.

## Preconditions before any remote submission

1. All 140 epics have complete acceptance evidence and required authorizations; none are merely documentation-complete.
2. Full milestone-end cycles for M00–M12 and cross-milestone cycles for all five waves have passed locally.
3. A genuinely independent Agent 06 verdict exists for the exact frozen source SHA/tree.
4. Specialist A02/A03/A04/A05/A11 assessments and all governance gates are satisfied.
5. Project Owner explicitly authorizes the final remote submission.

## Frozen candidate to submit

Candidate: `ba451486935a3d84e64f0e365a4e7ccd7c8b0cca`, tree `2771e6d90f57583624030a555704f6244d4fbbb9` **only as the current local aggregate**. A new candidate must be frozen if any code changes after this report.

## Commands to reproduce locally first

```bash
pnpm install --frozen-lockfile
pnpm audit --prod --audit-level high
pnpm typecheck
pnpm lint
pnpm verify:explicit-any
pnpm vitest run
pnpm build
pnpm verify:clean-tree
node scripts/verify-execution-traceability.mjs
node scripts/verify-m00-evidence.mjs
node scripts/generate-repository-inventory.mjs --check
```

Plus repository architecture validators, database upgrade tests, integration/E2E suites, Worker reliability drills, evidence validators, Docker image build checks, deployment smoke tests, load/performance tests and backup/recovery drills — each from the actual repository scripts, not invented.

## Submission rules

- One controlled final integration submission only after owner authorization.
- If CI fails: preserve evidence, reproduce locally, fix the real cause, rerun affected checks, freeze a new candidate, renew approvals and resubmit.
- Never weaken assertions, skip checks or alter correct test expectations to obtain a green result.
- No merge or deployment without explicit authorization.
