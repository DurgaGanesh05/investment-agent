# Cloudflare correction accounting recovery

This procedure requires separate approval for provider access, deployment changes and each administrative write. Never run recovery from a public request, a startup hook or a retry. Keep Groq primary and preserve all validation boundaries.

## Contain the incident

1. Stop new correction traffic. Under an approved maintenance procedure deploy `CLOUDFLARE_CORRECTION_MODE=disabled` to all producers. Check the effective running revisions, including old instances during handover. Save the original account and database identity in the restricted incident record. Do not change ledger identity.
2. Allow existing owners to finish. A disconnected client, an abort, a successful shutdown log or a missing response cannot establish zero billing. The application waits within the original ten-second shutdown window. A second termination signal, fatal exception or forced exit may leave work outstanding.
3. With approved operator access, inspect the original D1 ledger and verify the migration, protected opening, UTC day, operation ID, original reservation, state, amount and close day. Compare with independent dispatch and billing evidence. Preserve timestamps and sanitized outcomes. Keep prompts, credentials and raw responses out of logs and tickets.
4. If a write acknowledgment was lost, inspect committed state before deciding anything. A timeout may follow a commit. Never repeat inference. Never infer a refund from a missing process, elapsed time or delayed analytics.

## Decide per operation

| Evidence | Required action |
|---|---|
| Pending, original owner still active | Allow its bounded settlement to finish. Do not compete with it. |
| Pending, proven never dispatched | Only after explicit operator approval, conditionally release that exact pending operation. Require authoritative dispatch evidence. |
| Pending, verified late billing | Allow the original owner to settle once. If it is gone, require independently attributable consumption and approval for a conditional settlement of the same operation. Preserve higher credible exposure and upward rounding. |
| Lost reservation or settlement acknowledgment | Inspect the original ID. Accept a matching committed state once. Stop on missing or contradictory evidence. Do not use a second inference to resolve it. |
| Unknown billing or uncertain state | Maintain refusal. Ordinary settlement cannot clear quarantine. Escalate for separately reviewed recovery only with reliable evidence. |
| Database unavailable, credentials expired or revoked | Keep fallback disabled. Restore authorized access to the same database. Check for writes committed during the outage. Rotate credentials only with approval. |
| Database unexpectedly empty, recreated or rolled back | Stop. Establish trusted original history and reconcile all exposure before resuming. Never create another opening to regain capacity. |
| External account activity | Stop all competing producers. Compare account-wide usage and ledger totals. Require verified exclusivity and sufficient allowance before resuming. Do not overwrite the opening. |
| Daily exhaustion or temporary refusal | Respect the provider's daily block for code 3036. Code 3040 retains conservative exposure without imposing a daily block. Never retry inference for accounting recovery. |
| Replacement process or UTC rollover | Use the same database. Inspect unresolved operations across all days. A settled cross-day operation counts on both reservation and closing days. Midnight cannot resolve unknown charges. |

## Verify and resume

For any separately approved administrative change require an atomic condition matching the original identity, day, reservation, state and prior charge. Require exactly one correct returned row and a separate durable readback. Stop on any mismatch or uncertain acknowledgment. Never delete history, reduce credible consumption, bypass quarantine, replace opening records or automatically release aged work.

Check all producers, unresolved rows, remaining application capacity and independent provider allowance. Confirm credential scope and expiry, active release revision and rollback ownership. Resume only after explicit approval. If evidence remains incomplete, keep fallback disabled and retain the incident for review.
