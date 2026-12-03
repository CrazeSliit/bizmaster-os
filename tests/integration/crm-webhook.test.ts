/** CRM-10 signed lead webhook + C-5 / FIN-S13 sales payment badge. */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { POST } from "@/app/api/webhooks/leads/route";
import {
  DELIVERY_HEADER,
  SIGNATURE_HEADER,
  TIMESTAMP_HEADER,
  signPayload,
  verifySignature,
} from "@/server/integrations/webhooks/hmac";
import { badgeFor, paymentBadgeForDeal } from "@/server/services/finance/payment-badge";
import { updateSetting } from "@/server/services/settings";
import { resetDb, userWithActor } from "./helpers";

const SECRET = "test-lead-webhook-secret-0123456789";

beforeEach(async () => {
  await resetDb();
  process.env.LEAD_WEBHOOK_SECRET = SECRET;
});
afterEach(() => {
  delete process.env.LEAD_WEBHOOK_SECRET;
});

function signed(body: unknown, opts: { secret?: string; ts?: number; delivery?: string; signature?: string } = {}) {
  const raw = JSON.stringify(body);
  const ts = String(opts.ts ?? Math.floor(Date.now() / 1000));
  const headers: Record<string, string> = {
    "content-type": "application/json",
    [TIMESTAMP_HEADER]: ts,
    [SIGNATURE_HEADER]: opts.signature ?? signPayload(opts.secret ?? SECRET, ts, raw),
  };
  if (opts.delivery) headers[DELIVERY_HEADER] = opts.delivery;
  return new Request("http://localhost/api/webhooks/leads", { method: "POST", headers, body: raw });
}

const FORM = {
  companyName: "Galle Spice Exports",
  contactName: "Ruwan Silva",
  email: "ruwan@gallespice.lk",
  phone: "0711234567",
  message: "We need a new website.",
};

describe("CRM-10 website lead webhook (HMAC-signed)", () => {
  it("creates an assigned lead with its first-contact clock from a valid signature", async () => {
    const { user: sales } = await userWithActor(["sales"]);
    const res = await POST(signed(FORM, { delivery: "d-1" }));
    expect(res.status).toBe(201);
    const body = (await res.json()) as { status: string; lead: string };
    expect(body.status).toBe("created");
    const lead = await prisma.lead.findUniqueOrThrow({ where: { number: body.lead } });
    expect(lead.channel).toBe("webhook");
    expect(lead.ownerId).toBe(sales.id);
    expect(lead.opportunityId).toBeTruthy();
    expect(lead.firstContactDueAt.getTime()).toBeGreaterThan(Date.now());
    const task = await prisma.task.findFirst({ where: { sourceKey: `lead:${lead.id}:first-contact` } });
    expect(task?.ownerId).toBe(sales.id);
  });

  it("refuses unsigned, wrongly signed and replayed (stale) requests", async () => {
    await userWithActor(["sales"]);
    expect((await POST(signed(FORM, { signature: "" }))).status).toBe(401);
    expect((await POST(signed(FORM, { secret: "another-secret" }))).status).toBe(401);
    expect((await POST(signed(FORM, { ts: Math.floor(Date.now() / 1000) - 3600 }))).status).toBe(401);
    expect(await prisma.lead.count()).toBe(0);
  });

  it("a retried delivery does not create a second lead", async () => {
    await userWithActor(["sales"]);
    expect((await POST(signed(FORM, { delivery: "d-42" }))).status).toBe(201);
    const again = await POST(signed(FORM, { delivery: "d-42" }));
    expect(again.status).toBe(200);
    expect(((await again.json()) as { status: string }).status).toBe("duplicate_delivery");
    expect(await prisma.lead.count()).toBe(1);
  });

  it("links a lead from a known contact to the existing company (CRM-11)", async () => {
    await userWithActor(["sales"]);
    await POST(signed(FORM, { delivery: "first" }));
    const res = await POST(
      signed({ ...FORM, companyName: "Galle Spice", message: "Also a mobile app" }, { delivery: "second" }),
    );
    expect(res.status).toBe(201);
    expect(((await res.json()) as { linkedToExisting: boolean }).linkedToExisting).toBe(true);
    expect(await prisma.company.count()).toBe(1);
    expect(await prisma.opportunity.count()).toBe(2);
  });

  it("rejects an invalid payload and answers 503 while no secret is configured", async () => {
    await userWithActor(["sales"]);
    expect((await POST(signed({ companyName: "X" }))).status).toBe(422);
    expect((await POST(signed({ companyName: "No Contact Ltd", contactName: "Someone" }))).status).toBe(422);
    delete process.env.LEAD_WEBHOOK_SECRET;
    expect((await POST(signed(FORM))).status).toBe(503);
  });

  it("verifySignature uses the timestamp in the signed text", () => {
    const now = new Date("2026-11-27T10:00:00Z");
    const ts = String(Math.floor(now.getTime() / 1000));
    const sig = signPayload(SECRET, ts, "{}");
    expect(verifySignature({ secret: SECRET, timestamp: ts, signature: sig, body: "{}", now })).toBe("ok");
    expect(
      verifySignature({ secret: SECRET, timestamp: String(Number(ts) + 1), signature: sig, body: "{}", now }),
    ).toBe("invalid");
    expect(verifySignature({ secret: SECRET, timestamp: null, signature: sig, body: "{}", now })).toBe("missing");
  });
});

describe("C-5 / FIN-S13 sales payment badge", () => {
  const inv = (status: string, total: string, paid: string, due: string) => ({
    status,
    total,
    amountPaid: paid,
    creditApplied: "0",
    dueDate: new Date(`${due}T00:00:00Z`),
  });
  const now = new Date("2026-11-27T10:00:00+05:30");

  it("derives one word from the deal's invoices", () => {
    expect(badgeFor([], now)).toBe("Not invoiced");
    expect(badgeFor([inv("draft", "100", "0", "2026-12-30")], now)).toBe("Not invoiced");
    expect(badgeFor([inv("sent", "100", "0", "2026-12-30")], now)).toBe("Invoiced");
    expect(badgeFor([inv("partly_paid", "100", "40", "2026-12-30")], now)).toBe("Partly paid");
    expect(badgeFor([inv("paid", "100", "100", "2026-11-01"), inv("void", "50", "0", "2026-11-01")], now)).toBe("Paid");
    expect(badgeFor([inv("sent", "100", "0", "2026-11-26"), inv("paid", "100", "100", "2026-11-01")], now)).toBe(
      "Overdue",
    );
  });

  async function wonDeal(ownerId: string) {
    const company = await prisma.company.create({ data: { name: "Kandy Motors", normalizedName: "kandy motors" } });
    const opp = await prisma.opportunity.create({
      data: { number: "OPP-2026-0001", companyId: company.id, title: "Website", ownerId, stage: "WON" },
    });
    const deal = await prisma.deal.create({
      data: {
        number: "DEAL-2026-0001",
        opportunityId: opp.id,
        outcome: "won",
        finalValue: "500000",
        paymentTerms: "50_50",
      },
    });
    await prisma.invoice.create({
      data: {
        companyId: company.id,
        dealId: deal.id,
        dueDate: new Date("2026-12-15T00:00:00Z"),
        total: "250000",
        status: "sent",
        ownerId,
        nextAction: "Collect the advance",
        nextActionDueAt: new Date("2026-12-15T04:30:00Z"),
      },
    });
    return deal;
  }

  it("the deal's own Sales owner sees it; other Sales do not; the Owner can switch it off for Sales", async () => {
    const owner = await userWithActor(["owner"]);
    const seller = await userWithActor(["sales"]);
    const other = await userWithActor(["sales"]);
    const finance = await userWithActor(["finance"]);
    const deal = await wonDeal(seller.user.id);
    expect(await paymentBadgeForDeal(seller.actor, deal.id, now)).toBe("Invoiced");
    expect(await paymentBadgeForDeal(other.actor, deal.id, now)).toBeNull();
    expect(await paymentBadgeForDeal(finance.actor, deal.id, now)).toBe("Invoiced");
    // Through the service, as the Owner does it on /settings — the cached setting is invalidated at once (E-51).
    await expect(updateSetting(finance.actor, "finance.salesPaymentBadge", { enabled: false }, 0)).rejects.toThrow();
    await updateSetting(owner.actor, "finance.salesPaymentBadge", { enabled: false }, 0);
    expect(await paymentBadgeForDeal(seller.actor, deal.id, now)).toBeNull();
    expect(await paymentBadgeForDeal(owner.actor, deal.id, now)).toBe("Invoiced");
  });
});
