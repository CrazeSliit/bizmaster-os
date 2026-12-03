/**
 * E-54 several sources and business units on a lead / opportunity: the first ticked is the main one
 * (auto-assignment CRM-10, reports, revenue); the others are stored, shown and matched by unit filters.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { ValidationError } from "@/server/errors";
import { createLead, updateOpportunity } from "@/server/services/crm/pipeline";
import { dashboard } from "@/server/services/dashboards";
import { readSetting, updateSetting } from "@/server/services/settings";
import { resetDb, userWithActor } from "./helpers";

beforeEach(resetDb);

const at = (local: string) => new Date(`${local}+05:30`);
const NOW = at("2026-11-23T10:00:00");
const BASE = {
  companyName: "Lanka Tiles (Pvt) Ltd",
  contactName: "Nimal Perera",
  position: "Director",
  phone: "077 123 4567",
  email: "nimal@lankatiles.lk",
  industry: "Manufacturing",
};

async function units() {
  const [a, b, c] = await prisma.businessUnit.findMany({
    where: { active: true },
    orderBy: { sortOrder: "asc" },
    take: 3,
  });
  return { a, b, c };
}

async function lead(
  actor: Parameters<typeof createLead>[0],
  over: Partial<Parameters<typeof createLead>[1]>,
  now = NOW,
) {
  const res = await createLead(actor, { ...BASE, ...over }, { now });
  if (res.status !== "created") throw new Error("expected created");
  return res;
}

describe("E-54 several sources and business units on a new lead", () => {
  it("stores the first ticked as main and the rest as extras; auto-assignment follows the main source", async () => {
    const { actor: admin } = await userWithActor(["admin_ops"]);
    const { actor: sales, user: referralSeller } = await userWithActor(["sales"]);
    await userWithActor(["sales"]);
    const current = await readSetting(prisma, "crm.assignment");
    await updateSetting(
      admin,
      "crm.assignment",
      { mode: "by_source", bySource: { referral: referralSeller.id } },
      current.version,
    );
    const { a, b, c } = await units();

    const res = await lead(sales, {
      ownerId: undefined,
      sourceKey: "referral",
      extraSourceKeys: ["website", "social"],
      businessUnitId: a.id,
      extraUnitIds: [b.id, c.id],
    });
    const [l, opp, website, social, referral] = await Promise.all([
      prisma.lead.findUniqueOrThrow({ where: { id: res.leadId } }),
      prisma.opportunity.findUniqueOrThrow({ where: { id: res.opportunityId } }),
      prisma.leadSource.findUniqueOrThrow({ where: { key: "website" } }),
      prisma.leadSource.findUniqueOrThrow({ where: { key: "social" } }),
      prisma.leadSource.findUniqueOrThrow({ where: { key: "referral" } }),
    ]);
    expect(l.sourceId).toBe(referral.id);
    expect(l.extraSourceIds).toEqual([website.id, social.id]);
    expect(opp.businessUnitId).toBe(a.id);
    expect(opp.extraUnitIds).toEqual([b.id, c.id]);
    expect(res.ownerId).toBe(referralSeller.id); // CRM-10 by the main source
  });

  it("drops repeats and the main one from the extras", async () => {
    const { actor: sales } = await userWithActor(["sales"]);
    const { a, b } = await units();
    const res = await lead(sales, {
      sourceKey: "website",
      extraSourceKeys: ["website", "referral", "referral"],
      businessUnitId: a.id,
      extraUnitIds: [a.id, b.id, b.id],
    });
    const [l, opp, referral] = await Promise.all([
      prisma.lead.findUniqueOrThrow({ where: { id: res.leadId } }),
      prisma.opportunity.findUniqueOrThrow({ where: { id: res.opportunityId } }),
      prisma.leadSource.findUniqueOrThrow({ where: { key: "referral" } }),
    ]);
    expect(l.extraSourceIds).toEqual([referral.id]);
    expect(opp.extraUnitIds).toEqual([b.id]);
  });

  it("rejects a source or business unit that is not on the list (P-6)", async () => {
    const { actor: sales } = await userWithActor(["sales"]);
    await expect(lead(sales, { sourceKey: "website", extraSourceKeys: ["carrier-pigeon"] })).rejects.toBeInstanceOf(
      ValidationError,
    );
    await expect(lead(sales, { sourceKey: "website", businessUnitId: "no-such-unit" })).rejects.toBeInstanceOf(
      ValidationError,
    );
    const { b } = await units();
    await prisma.businessUnit.update({ where: { id: b.id }, data: { active: false } });
    await expect(lead(sales, { sourceKey: "website", extraUnitIds: [b.id] })).rejects.toBeInstanceOf(ValidationError);
    expect(await prisma.lead.count()).toBe(0);
  });
});

describe("E-54 business units on an existing opportunity", () => {
  it("can be changed, and unticking everything clears them", async () => {
    const { actor: sales } = await userWithActor(["sales"]);
    const { a, b, c } = await units();
    const res = await lead(sales, { sourceKey: "website", businessUnitId: a.id });
    let opp = await prisma.opportunity.findUniqueOrThrow({ where: { id: res.opportunityId } });
    opp = await updateOpportunity(sales, opp.id, {
      businessUnitId: c.id,
      extraUnitIds: [a.id, b.id],
      version: opp.version,
    });
    expect(opp.businessUnitId).toBe(c.id);
    expect(opp.extraUnitIds).toEqual([a.id, b.id]);
    opp = await updateOpportunity(sales, opp.id, { businessUnitId: "", extraUnitIds: [], version: opp.version });
    expect(opp.businessUnitId).toBeNull();
    expect(opp.extraUnitIds).toEqual([]);
    // Fields the form didn't send stay as they were.
    opp = await updateOpportunity(sales, opp.id, { businessUnitId: b.id, extraUnitIds: [c.id], version: opp.version });
    opp = await updateOpportunity(sales, opp.id, { title: "Website and SEO", version: opp.version });
    expect(opp.businessUnitId).toBe(b.id);
    expect(opp.extraUnitIds).toEqual([c.id]);
  });
});

describe("E-54 reports: the main source and the main unit carry the numbers", () => {
  it("leads by source counts the main source only; a unit filter counts extras but keeps money with the main unit", async () => {
    const { actor: owner, user } = await userWithActor(["owner"]);
    const { actor: sales } = await userWithActor(["sales"]);
    const { a, b } = await units();
    await lead(
      sales,
      { sourceKey: "referral", extraSourceKeys: ["website"], businessUnitId: a.id, extraUnitIds: [b.id] },
      at("2026-11-10T10:00:00"),
    );
    // A won deal whose main unit is A, also tagged B.
    const company = await prisma.company.create({ data: { name: "Galle Spice", normalizedName: "galle spice" } });
    const won = await prisma.opportunity.create({
      data: {
        number: "OPP-2026-0900",
        companyId: company.id,
        title: "ERP",
        ownerId: user.id,
        stage: "WON",
        closedAt: at("2026-11-12T10:00:00"),
        businessUnitId: a.id,
        extraUnitIds: [b.id],
      },
    });
    await prisma.deal.create({
      data: {
        number: "DEAL-2026-0900",
        opportunityId: won.id,
        outcome: "won",
        finalValue: "300000",
        paymentTerms: "100_advance",
        wonAt: at("2026-11-12T10:00:00"),
      },
    });

    const now = at("2026-11-27T10:00:00");
    const all = await dashboard(owner, "sales", "2026-11", {}, now);
    const bySource = (all.widgets as { leadsBySource: { label: string; count: number }[] }).leadsBySource;
    expect(bySource).toEqual([{ label: "Referral", count: 1 }]);

    const tile = (d: Awaited<ReturnType<typeof dashboard>>, key: string) => d.tiles.find((t) => t.key === key)?.value;
    const inA = await dashboard(owner, "sales", "2026-11", { businessUnitId: a.id }, now);
    const inB = await dashboard(owner, "sales", "2026-11", { businessUnitId: b.id }, now);
    expect(tile(inA, "sales.new_leads")).toBe("1");
    expect(tile(inB, "sales.new_leads")).toBe("1"); // counts follow every ticked unit
    expect(tile(inA, "sales.closed_revenue")).toBe("300000");
    expect(tile(inB, "sales.closed_revenue")).toBe("0"); // money stays with the main unit
    expect(tile(inB, "sales.win_rate")).toBe("100");
  });
});
