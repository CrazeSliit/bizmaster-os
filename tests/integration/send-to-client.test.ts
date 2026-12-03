/**
 * E-93: a proposal or an issued invoice goes to the client by email (the PDF attached) or on WhatsApp (a private,
 * expiring link to the PDF), from its page.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/server/db";
import { NotFoundError, ValidationError } from "@/server/errors";
import { sendProposalToClient, createProposal } from "@/server/services/crm/proposals";
import { readSharedFile, saveUpload } from "@/server/services/files";
import { createInvoiceDraft, issueDealInvoice, sendInvoiceToClient } from "@/server/services/finance/invoices";
import { verifyShareToken } from "@/server/services/share-links";
import { auditEntries, resetDb, userWithActor } from "./helpers";

// The mail server: off unless a test turns it on; what it "sent" is kept.
const mail = vi.hoisted(() => ({
  on: false,
  sent: [] as { to: string; subject: string; attachments?: { filename: string; contentType: string }[] }[],
}));
vi.mock("@/server/integrations/email/mailer", () => ({
  configuredMailer: () =>
    mail.on ? { name: "fake", send: async (m: (typeof mail.sent)[number]) => void mail.sent.push(m) } : null,
}));

beforeEach(async () => {
  await resetDb();
  mail.on = false;
  mail.sent.length = 0;
});

const at = (local: string) => new Date(`${local}+05:30`);
const NOW = at("2026-11-27T10:00:00");
let seq = 0;

async function team() {
  const rep = await userWithActor(["sales"], { now: NOW });
  const other = await userWithActor(["sales"], { now: NOW });
  const finance = await userWithActor(["finance"], { now: NOW });
  const name = `Client ${++seq}`;
  const company = await prisma.company.create({
    data: { name, normalizedName: name.toLowerCase(), email: "office@client.lk", phone: "0112345678" },
  });
  const contact = await prisma.contact.create({
    data: {
      companyId: company.id,
      name: "Nimal Silva",
      email: "nimal@client.lk",
      whatsapp: "+94771234567",
      isDecisionMaker: true,
    },
  });
  const opp = await prisma.opportunity.create({
    data: {
      number: `OPP-S-${++seq}`,
      companyId: company.id,
      title: "Website",
      ownerId: rep.user.id,
      stage: "QUALIFIED",
      nextAction: "Quote",
      nextActionDueAt: at("2026-11-30T10:00:00"),
      primaryContactId: contact.id,
    },
  });
  return { rep, other, finance, company, contact, opp };
}

const proposal = async (t: Awaited<ReturnType<typeof team>>) =>
  createProposal(
    t.rep.actor,
    t.opp.id,
    {
      lines: [{ description: "E-commerce website", quantity: "1", unitPrice: "500000" }],
      validUntil: "2026-12-31",
      decisionMakerContactId: t.contact.id,
    },
    NOW,
  );
const tokenIn = (waUrl: string) => decodeURIComponent(waUrl).match(/\/share\/([^\s)]+)/)![1];

describe("E-93 sending a proposal", () => {
  it("E-93 WhatsApp: marks the draft Sent and gives a click-to-chat link with a private link that opens only its PDF", async () => {
    const t = await team();
    const p = await proposal(t);
    const r = await sendProposalToClient(
      t.rep.actor,
      p.id,
      { channel: "whatsapp", to: "077 123 4567", version: p.version },
      NOW,
    );
    expect(r.waUrl).toMatch(/^https:\/\/wa\.me\/94771234567\?text=/);
    expect(decodeURIComponent(r.waUrl!)).toContain("Dear Nimal Silva");
    const sent = await prisma.proposal.findUniqueOrThrow({ where: { id: p.id } });
    expect([sent.status, r.sentNow]).toEqual(["sent", true]);
    expect(verifyShareToken(tokenIn(r.waUrl!), NOW)).toBe(sent.fileId);
    const file = await readSharedFile(sent.fileId!);
    expect([file.type, file.bytes.subarray(0, 4).toString()]).toEqual(["application/pdf", "%PDF"]);
    expect(await auditEntries({ action: "file.share_open", entityId: sent.fileId! })).toHaveLength(1);
    expect((await auditEntries({ action: "proposal.send_whatsapp", entityId: p.id }))[0].diff).toMatchObject({
      after: { to: "94771234567", markedSent: true },
    });
  });

  it("E-93 email: refused while no mail server is set up, leaving the draft as it was; then sent with the PDF attached", async () => {
    const t = await team();
    const p = await proposal(t);
    await expect(
      sendProposalToClient(t.rep.actor, p.id, { channel: "email", to: "nimal@client.lk", version: p.version }, NOW),
    ).rejects.toThrow(/isn't set up/);
    expect((await prisma.proposal.findUniqueOrThrow({ where: { id: p.id } })).status).toBe("draft");
    mail.on = true;
    await expect(
      sendProposalToClient(t.rep.actor, p.id, { channel: "email", to: "not an email", version: p.version }, NOW),
    ).rejects.toBeInstanceOf(ValidationError);
    await sendProposalToClient(t.rep.actor, p.id, { channel: "email", to: "Nimal@Client.lk", version: p.version }, NOW);
    expect(mail.sent.map((m) => [m.to, m.attachments?.[0]?.contentType])).toEqual([
      ["nimal@client.lk", "application/pdf"],
    ]);
    // Sending again sends the same PDF; the proposal stays Sent.
    const again = await prisma.proposal.findUniqueOrThrow({ where: { id: p.id } });
    const r = await sendProposalToClient(
      t.rep.actor,
      p.id,
      { channel: "email", to: "office@client.lk", version: again.version },
      NOW,
    );
    expect([
      r.sentNow,
      mail.sent.length,
      (await prisma.proposal.findUniqueOrThrow({ where: { id: p.id } })).status,
    ]).toEqual([false, 2, "sent"]);
  });

  it("E-93 only the project's salesperson sends it", async () => {
    const t = await team();
    const p = await proposal(t);
    await expect(
      sendProposalToClient(t.other.actor, p.id, { channel: "whatsapp", to: "0771234567", version: p.version }, NOW),
    ).rejects.toBeInstanceOf(NotFoundError);
    await expect(
      sendProposalToClient(t.rep.actor, p.id, { channel: "whatsapp", to: "12", version: p.version }, NOW),
    ).rejects.toThrow(/WhatsApp number/);
  });
});

describe("E-93 sending an invoice", () => {
  it("E-93 an issued invoice goes by WhatsApp or email; a draft can't; nobody else's", async () => {
    const t = await team();
    await prisma.opportunity.update({
      where: { id: t.opp.id },
      data: { stage: "WON", nextAction: null, nextActionDueAt: null },
    });
    const deal = await prisma.deal.create({
      data: {
        number: `DEAL-S-${++seq}`,
        opportunityId: t.opp.id,
        outcome: "won",
        finalValue: "100000",
        paymentTerms: "100_advance",
        wonAt: NOW,
      },
    });
    const inv = await createInvoiceDraft(
      t.finance.actor,
      {
        companyId: t.company.id,
        dealId: deal.id,
        kind: "final",
        dueDate: "2026-12-10",
        lines: [{ description: "Website", quantity: "1", unitPrice: "100000" }],
      },
      NOW,
    );
    await expect(
      sendInvoiceToClient(t.rep.actor, inv.id, { channel: "whatsapp", to: "0771234567" }, NOW),
    ).rejects.toThrow(/Issue the invoice first/);
    await issueDealInvoice(t.rep.actor, inv.id, inv.version, NOW);
    const r = await sendInvoiceToClient(t.rep.actor, inv.id, { channel: "whatsapp", to: "0771234567" }, NOW);
    const issued = await prisma.invoice.findUniqueOrThrow({ where: { id: inv.id } });
    expect(verifyShareToken(tokenIn(r.waUrl!), NOW)).toBe(issued.fileId);
    expect(decodeURIComponent(r.waUrl!)).toContain(issued.number!);
    await expect(
      sendInvoiceToClient(t.other.actor, inv.id, { channel: "whatsapp", to: "0771234567" }, NOW),
    ).rejects.toBeInstanceOf(NotFoundError);
    mail.on = true;
    await sendInvoiceToClient(t.finance.actor, inv.id, { channel: "email", to: "accounts@client.lk" }, NOW);
    expect(mail.sent.map((m) => [m.to, m.subject])).toEqual([
      ["accounts@client.lk", `Invoice ${issued.number} from BIZmaster Solutions`],
    ]);
  });

  it("E-93 a link never opens anything but a proposal or invoice PDF", async () => {
    const t = await team();
    const slipId = await prisma.$transaction((tx) =>
      saveUpload(
        tx,
        t.rep.actor,
        { name: "x.pdf", bytes: Buffer.from("%PDF-1.4 slip") },
        { entityType: "InvoiceSlip", entityId: "x" },
      ),
    );
    await expect(readSharedFile(slipId)).rejects.toBeInstanceOf(NotFoundError);
    await expect(readSharedFile("cmx000000000000000000none")).rejects.toBeInstanceOf(NotFoundError);
  });
});
