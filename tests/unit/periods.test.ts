/** Reporting periods in Asia/Colombo (rule 17.4) — used by KPIs, goals and review packs. */
import { describe, expect, it } from "vitest";
import { elapsedShare, periodContaining, periodFromKey, shiftPeriod } from "@/lib/periods";
import { formatMoneyCompact } from "@/lib/money";

const at = (local: string) => new Date(`${local}+05:30`);

describe("periods", () => {
  it("a month starts at local midnight, not UTC midnight", () => {
    const p = periodContaining("month", at("2026-12-01T03:00:00"));
    expect(p.key).toBe("2026-12");
    expect(p.from.toISOString()).toBe("2026-11-30T18:30:00.000Z");
    expect(p.toKey).toBe("2027-01-01");
  });

  it("quarters, years and ISO weeks", () => {
    expect(periodContaining("quarter", at("2026-11-28T10:00:00"))).toMatchObject({
      key: "2026-Q4",
      fromKey: "2026-10-01",
      toKey: "2027-01-01",
      label: "Q4 2026",
    });
    expect(periodContaining("year", at("2026-11-28T10:00:00"))).toMatchObject({
      key: "2026",
      fromKey: "2026-01-01",
      toKey: "2027-01-01",
    });
    // 2026-11-28 is a Saturday in ISO week 48 (Mon 23 Nov – Sun 29 Nov).
    expect(periodContaining("week", at("2026-11-28T10:00:00"))).toMatchObject({
      key: "2026-W48",
      fromKey: "2026-11-23",
      toKey: "2026-11-30",
    });
    // 1 Jan 2027 (Friday) belongs to ISO week 53 of 2026.
    expect(periodContaining("week", at("2027-01-01T10:00:00")).key).toBe("2026-W53");
  });

  it("round-trips period keys and shifts across year ends", () => {
    for (const key of ["2026-11", "2026-Q4", "2026", "2026-W48", "2026-11-28", "2027-W01"])
      expect(periodFromKey(key).key).toBe(key);
    expect(shiftPeriod(periodFromKey("2026-12"), 1).key).toBe("2027-01");
    expect(shiftPeriod(periodFromKey("2026-Q1"), -1).key).toBe("2025-Q4");
    expect(shiftPeriod(periodFromKey("2026-W01"), -1).key).toBe("2025-W52");
    expect(() => periodFromKey("2026-13")).toThrow();
  });

  it("elapsed share drives on/off-track goals", () => {
    const q = periodFromKey("2026-Q4");
    expect(elapsedShare(q, at("2026-09-01T00:00:00"))).toBe(0);
    expect(elapsedShare(q, at("2027-02-01T00:00:00"))).toBe(1);
    expect(elapsedShare(q, at("2026-11-15T12:00:00"))).toBeCloseTo(0.5, 1);
  });

  it("compact money for tiles", () => {
    expect(formatMoneyCompact("950")).toBe("LKR 950");
    expect(formatMoneyCompact("12500")).toBe("LKR 12.5K");
    expect(formatMoneyCompact("4200000")).toBe("LKR 4.2M");
    expect(formatMoneyCompact("-1250000000")).toBe("-LKR 1.3B");
  });
});
