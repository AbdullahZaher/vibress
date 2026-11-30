# M02 — SQL / S3 / Queue Tenant Offboarding

**Status:** LOCALLY_EXECUTED_BOUNDED; functional M02-E11 remains OPEN.
**Bounded report:** `M02C-TENANT-OFFBOARDING-EXECUTION-REPORT.md`
**Raw log:** `M02C-TENANT-OFFBOARDING-DRILL-LOG.txt` (SHA-256 `1ba60306c67df38b7864b645130e41de915c19b5c75b72653da704ed733d3ad9`, exit 0).

`packages/tenancy/src/lifecycle.ts` contains manifest, retention and legal-hold contracts and fixes `backupErasureClaim = "NOT_CLAIMED"`. The bounded drill exercised those contracts with real disposable PostgreSQL, S3-compatible storage and BullMQ: verified-scope denial, deterministic export manifest, tenant-prefix object inventory, queue inventory, legal-hold reconciliation and RESTRICT-blocked tenant deletion. **No live deletion, queue drain, legal-hold release or backup erasure was performed.**

| Surface / safety requirement | Result |
|---|---|
| Authorized request, server-verified principal and lifecycle record | PASS (scope contract denial; no real request lifecycle record) |
| SQL export and manifest reconciliation | PASS |
| S3 object inventory/export and per-tenant prefix | PASS (prefix inventory; credential isolation covered by separate S3 drill) |
| BullMQ queued/active/delayed/dead-letter job inventory | PASS (waiting/delayed; failed count 0) |
| Approved retention, legal hold and backup references | PASS (contract-level; no owner approval) |
| Actual SQL/S3/queue deletion with durable progress journal | NOT EXECUTED — governance-gated |
| Partial SQL or S3 failure and idempotent recovery | PARTIAL — contract reconciliation only |
| Cross-installation/cross-tenant deletion denial | PASS |
| In-flight Worker/late replay resurrection prevention | PASS (receipt FK RESTRICT, no tombstone) |
| Final audit events and deletion-verification manifest | PARTIAL — reconciliation reasons only; no deletion |

**Backup erasure:** `NOT_CLAIMED`. No destructive migration, forced cleanup, privileged grant, or real tenant deletion was performed.

**Decision:** BLOCKED for formal closure. Safe deletion requires an approved retention/tombstone/in-flight barrier policy, real destructive drills and owner authorization. Production NO-GO, risk acceptance NONE.
