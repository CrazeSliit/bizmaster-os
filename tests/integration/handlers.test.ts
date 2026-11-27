/** 3.3 / 5.7 event handlers: every M1 event turns into the right notification for the right people. */
import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { emitEvent, type DomainEventType } from "@/server/events/outbox";
import { dispatchPendingEvents } from "@/server/events/dispatcher";
import { createUser, resetDb } from "./helpers";

beforeEach(resetDb);

async function fire(type: DomainEventType, entityId: string, payload: Record<string, unknown> = {}) {
  await emitEvent(prisma, {
    type,
    entityType: type.startsWith("approval") ? "ApprovalRequest" : "User",
    entityId,
    actor: null,
    payload,
  });
  const report = await dispatchPendingEvents();
  expect(report.failed + report.dead).toBe(0);
}

const notesFor = (userId: string) => prisma.notification.findMany({ where: { userId }, orderBy: { createdAt: "asc" } });

describe("event → notification handlers", () => {
  it("approval.requested tells the approver, marking delegated requests", async () => {
    const approver = await createUser(["finance"]);
    await fire("approval.requested", "apr1", { ownerId: approver.id, delegatedFromId: "someone", title: "Chairs" });
    const [n] = await notesFor(approver.id);
    expect(n).toMatchObject({ type: "approval.requested", link: "/approvals?focus=apr1" });
    expect(n.body).toContain("(delegated to you)");
  });

  it("approval.rejected tells the requester with high priority", async () => {
    const requester = await createUser(["admin_ops"]);
    await fire("approval.rejected", "apr2", { requestedById: requester.id, title: "Chairs" });
    const [n] = await notesFor(requester.id);
    expect(n).toMatchObject({ title: "Rejected", priority: "high", type: "approval.decided" });
  });

  it("approval.reminder_due and approval.rerouted reach the current approver", async () => {
    const approver = await createUser(["finance"]);
    await fire("approval.reminder_due", "apr3", { ownerId: approver.id, title: "Chairs" });
    await fire("approval.rerouted", "apr3", { ownerId: approver.id, title: "Chairs" });
    expect((await notesFor(approver.id)).map((n) => n.type)).toEqual(["approval.reminder", "approval.escalated"]);
  });

  it("approval.escalated is urgent", async () => {
    const owner = await createUser(["owner"]);
    await fire("approval.escalated", "apr4", { ownerId: owner.id, title: "Chairs" });
    expect((await notesFor(owner.id))[0].priority).toBe("urgent");
  });

  it("security.concurrent_login alerts the user and every admin", async () => {
    const owner = await createUser(["owner"]);
    const admin = await createUser(["admin_ops"]);
    const sales = await createUser(["sales"]);
    const bystander = await createUser(["finance"]);
    await fire("security.concurrent_login", sales.id, { email: sales.email });
    expect((await notesFor(sales.id))[0]).toMatchObject({ type: "security.alert", link: "/account" });
    expect((await notesFor(owner.id))[0].body).toContain(sales.email);
    expect(await notesFor(admin.id)).toHaveLength(1);
    expect(await notesFor(bystander.id)).toHaveLength(0);
  });

  it("security.account_locked alerts admins; user.two_factor_reset tells the user", async () => {
    const admin = await createUser(["admin_ops"]);
    const sales = await createUser(["sales"]);
    await fire("security.account_locked", sales.id, { email: sales.email });
    expect((await notesFor(admin.id))[0].title).toBe("Account locked");
    await fire("user.two_factor_reset", sales.id);
    expect((await notesFor(sales.id))[0].title).toBe("Two-factor authentication reset");
  });

  it("events without a recipient, or with no handler, are processed quietly", async () => {
    await fire("approval.requested", "apr5", {});
    await fire("approval.approved", "apr5", {});
    await fire("settings.changed", "calendar.workingWeek");
    expect(await prisma.notification.count()).toBe(0);
    expect(await prisma.domainEvent.count({ where: { processedAt: null } })).toBe(0);
  });
});
