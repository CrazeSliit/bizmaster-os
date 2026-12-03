/** E-86: sidebar badges — each unread notification counts on the module its link opens. */
import { describe, expect, it } from "vitest";
import { MODULES } from "@/config/modules";
import { badgesFrom, moduleOfLink } from "@/lib/nav-badges";

const moduleOf = (href: string) => MODULES.find((m) => m.routes.some((r) => r.href === href))!.key;

describe("E-86 sidebar badges", () => {
  it("puts a link on the module with the longest matching route, ignoring the query", () => {
    expect(moduleOfLink("/finance/invoices/abc")).toBe(moduleOf("/finance/invoices"));
    expect(moduleOfLink("/command?tab=finance")).toBe(moduleOf("/command"));
    expect(moduleOfLink("/crm/opportunities/x?created=1")).toBe(moduleOf("/crm"));
    expect(moduleOfLink("/approvals")).toBe(moduleOf("/approvals"));
  });

  it("counts nothing for a link that opens no module", () => {
    expect(moduleOfLink(null)).toBeNull();
    expect(moduleOfLink("https://example.com/x")).toBeNull();
    expect(moduleOfLink("/nowhere-at-all")).toBeNull();
  });

  it("adds up the notifications of each module", () => {
    const crm = moduleOf("/crm");
    const finance = moduleOf("/finance/invoices");
    expect(
      badgesFrom([
        { link: "/crm/opportunities/a", count: 2 },
        { link: "/crm/leads", count: 1 },
        { link: "/finance/invoices/b", count: 4 },
        { link: null, count: 9 },
      ]),
    ).toEqual({ [crm]: 3, [finance]: 4 });
  });
});
