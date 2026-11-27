# services

Business logic per module — the **only** place business rules live (Section 3.3, rule 17.2).
Every service function starts with a policy check, writes the audit log and emits a domain event in the same transaction.
