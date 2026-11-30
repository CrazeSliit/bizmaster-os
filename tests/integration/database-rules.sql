-- Database rules for the test database: what the Prisma schema can't express (rule 17.6, E-66).
-- Copied unchanged from the hand-written parts of the m1_foundation and modules migrations, which
-- were removed in e66153b. The schema itself comes from `prisma db push` (global-setup.ts).

-- 5.8 Audit trail is immutable: no UPDATE, DELETE or TRUNCATE, for any DB role.
CREATE FUNCTION audit_log_immutable() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'AuditLog is append-only (BUILD_PROMPT 5.8)' USING ERRCODE = 'insufficient_privilege';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER audit_log_no_update_delete
  BEFORE UPDATE OR DELETE ON "AuditLog"
  FOR EACH ROW EXECUTE FUNCTION audit_log_immutable();

CREATE TRIGGER audit_log_no_truncate
  BEFORE TRUNCATE ON "AuditLog"
  FOR EACH STATEMENT EXECUTE FUNCTION audit_log_immutable();

-- P-2 Owner · next action · due date: required while an approval is open (rule 17.6).
ALTER TABLE "ApprovalRequest" ADD CONSTRAINT "ApprovalRequest_open_requires_owner_next_action"
  CHECK (
    "status" <> 'pending'
    OR ("ownerId" IS NOT NULL AND "nextAction" IS NOT NULL AND length(trim("nextAction")) > 0 AND "nextActionDueAt" IS NOT NULL)
  );

-- Positive approval amounts only.
ALTER TABLE "ApprovalRequest" ADD CONSTRAINT "ApprovalRequest_amount_non_negative"
  CHECK ("amount" IS NULL OR "amount" >= 0);

-- Delegation windows must be forward in time and never to oneself.
ALTER TABLE "Delegation" ADD CONSTRAINT "Delegation_valid_window"
  CHECK ("endsAt" > "startsAt" AND "fromUserId" <> "toUserId");

-- Sequences never go below 1.
ALTER TABLE "NumberSequence" ADD CONSTRAINT "NumberSequence_positive" CHECK ("nextValue" >= 1);

-- P-2 "owner · next action · due date" on every open actionable record (rule 17.6).

ALTER TABLE "Task" ADD CONSTRAINT "Task_open_requires_owner_next_action"
  CHECK ("status" NOT IN ('open', 'in_progress')
    OR ("ownerId" IS NOT NULL AND length(trim("title")) > 0 AND "dueAt" IS NOT NULL));

ALTER TABLE "RenewalItem" ADD CONSTRAINT "RenewalItem_live_requires_owner_next_action"
  CHECK ("status" IN ('draft', 'cancelled')
    OR ("ownerId" IS NOT NULL AND "nextAction" IS NOT NULL AND length(trim("nextAction")) > 0 AND "nextActionDueAt" IS NOT NULL));

ALTER TABLE "Opportunity" ADD CONSTRAINT "Opportunity_open_requires_next_action"
  CHECK ("stage" IN ('WON', 'LOST')
    OR ("nextAction" IS NOT NULL AND length(trim("nextAction")) > 0 AND "nextActionDueAt" IS NOT NULL));

ALTER TABLE "Proposal" ADD CONSTRAINT "Proposal_open_requires_next_action"
  CHECK ("status" NOT IN ('draft', 'internal_review', 'sent', 'viewed')
    OR ("nextAction" IS NOT NULL AND length(trim("nextAction")) > 0 AND "nextActionDueAt" IS NOT NULL));

ALTER TABLE "Invoice" ADD CONSTRAINT "Invoice_collection_requires_next_action"
  CHECK ("status" NOT IN ('sent', 'partly_paid', 'overdue')
    OR ("nextAction" IS NOT NULL AND length(trim("nextAction")) > 0 AND "nextActionDueAt" IS NOT NULL));

ALTER TABLE "SupportTicket" ADD CONSTRAINT "SupportTicket_open_requires_next_action"
  CHECK ("status" NOT IN ('open', 'in_progress', 'waiting_client')
    OR ("nextAction" IS NOT NULL AND length(trim("nextAction")) > 0 AND "nextActionDueAt" IS NOT NULL));

ALTER TABLE "Milestone" ADD CONSTRAINT "Milestone_open_requires_next_action"
  CHECK ("status" NOT IN ('planned', 'in_progress')
    OR ("nextAction" IS NOT NULL AND length(trim("nextAction")) > 0 AND "nextActionDueAt" IS NOT NULL));

ALTER TABLE "Project" ADD CONSTRAINT "Project_open_requires_next_action"
  CHECK ("stage" IN ('closed', 'cancelled')
    OR ("nextAction" IS NOT NULL AND length(trim("nextAction")) > 0 AND "nextActionDueAt" IS NOT NULL));

ALTER TABLE "Expense" ADD CONSTRAINT "Expense_awaiting_requires_next_action"
  CHECK ("status" NOT IN ('pending_approval', 'approved')
    OR ("nextAction" IS NOT NULL AND length(trim("nextAction")) > 0 AND "nextActionDueAt" IS NOT NULL));

ALTER TABLE "LeaveRequest" ADD CONSTRAINT "LeaveRequest_pending_requires_approver"
  CHECK ("status" <> 'pending'
    OR ("approverId" IS NOT NULL AND "nextAction" IS NOT NULL AND "nextActionDueAt" IS NOT NULL));

-- Money is never negative; FX rates are positive (rule 17.3).
ALTER TABLE "RenewalItem" ADD CONSTRAINT "RenewalItem_amounts" CHECK ("cost" >= 0 AND "fxRate" > 0);
ALTER TABLE "RenewalItem" ADD CONSTRAINT "RenewalItem_multi_year_months"
  CHECK ("billingCycle" <> 'multi_year' OR ("cycleMonths" IS NOT NULL AND "cycleMonths" >= 12));
ALTER TABLE "Opportunity" ADD CONSTRAINT "Opportunity_amounts" CHECK (("potentialValue" IS NULL OR "potentialValue" >= 0) AND "fxRate" > 0);
ALTER TABLE "Proposal" ADD CONSTRAINT "Proposal_amounts"
  CHECK ("amount" >= 0 AND "subtotal" >= 0 AND "discountPct" BETWEEN 0 AND 100 AND "fxRate" > 0);
ALTER TABLE "Invoice" ADD CONSTRAINT "Invoice_amounts"
  CHECK ("total" >= 0 AND "amountPaid" >= 0 AND "creditApplied" >= 0 AND "fxRate" > 0);
ALTER TABLE "Payment" ADD CONSTRAINT "Payment_amounts" CHECK ("amount" > 0 AND "unallocated" >= 0 AND "fxRate" > 0);
ALTER TABLE "PaymentAllocation" ADD CONSTRAINT "PaymentAllocation_positive" CHECK ("amount" > 0);
ALTER TABLE "CreditNote" ADD CONSTRAINT "CreditNote_positive" CHECK ("amount" > 0);
ALTER TABLE "Expense" ADD CONSTRAINT "Expense_amounts" CHECK ("amount" >= 0 AND "baseAmount" >= 0 AND "fxRate" > 0);
ALTER TABLE "RecurringExpense" ADD CONSTRAINT "RecurringExpense_amounts" CHECK ("amount" > 0 AND "leadDays" BETWEEN 0 AND 60);
ALTER TABLE "BudgetLine" ADD CONSTRAINT "BudgetLine_month" CHECK ("month" BETWEEN 1 AND 12 AND "amount" >= 0);

-- Scores and ratings are 1–5.
ALTER TABLE "SubscriptionAuditItem" ADD CONSTRAINT "SubscriptionAuditItem_value_score" CHECK ("valueScore" IS NULL OR "valueScore" BETWEEN 1 AND 5);
ALTER TABLE "HealthCheck" ADD CONSTRAINT "HealthCheck_scores" CHECK (
  ("valueScore" IS NULL OR "valueScore" BETWEEN 1 AND 5) AND ("satisfactionScore" IS NULL OR "satisfactionScore" BETWEEN 1 AND 5)
  AND ("usageScore" IS NULL OR "usageScore" BETWEEN 1 AND 5) AND ("paymentScore" IS NULL OR "paymentScore" BETWEEN 1 AND 5));
ALTER TABLE "Vendor" ADD CONSTRAINT "Vendor_rating" CHECK ("rating" IS NULL OR "rating" BETWEEN 1 AND 5);
ALTER TABLE "PerformanceReview" ADD CONSTRAINT "PerformanceReview_rating" CHECK ("rating" BETWEEN 1 AND 5);
ALTER TABLE "AdoptionFeedback" ADD CONSTRAINT "AdoptionFeedback_rating" CHECK ("rating" IS NULL OR "rating" BETWEEN 1 AND 5);
ALTER TABLE "StoredFile" ADD CONSTRAINT "StoredFile_size_positive" CHECK ("sizeBytes" > 0);
ALTER TABLE "LeaveRequest" ADD CONSTRAINT "LeaveRequest_dates" CHECK ("endDate" >= "startDate" AND "days" > 0);
ALTER TABLE "Opportunity" ADD CONSTRAINT "Opportunity_probability" CHECK ("probability" IS NULL OR "probability" BETWEEN 0 AND 100);
