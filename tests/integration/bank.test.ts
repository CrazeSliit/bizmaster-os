/**
 * FIN-12 bank reconciliation beyond the happy path in finance.test.ts: every statement format, account edits,
 * unambiguous-only auto-matching, manual match / ignore / unmatch, and the FIN-10 cash position.
 */
import { Prisma } from "@prisma/client";
import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { ForbiddenError, NotFoundError, ValidationError } from "@/server/errors";
import { updateMatrix } from "@/server/services/access-matrix";
import {
  bankOverview,
  cashPosition,
  createBankAccount,
  DEFAULT_MAPPING,
  ignoreLine,
  importStatement,
  manualMatch,
  MAX_STATEMENT_BYTES,
  parseStatement,
  parseStatementAmount,
  parseStatementDate,
  unmatch,
  updateBankAccount,
  type CsvMapping,
} from "@/server/services/finance/bank";
import { recordPayment } from "@/server/services/finance/payments";
import { auditEntries, resetDb, userWithActor } from "./helpers";

beforeEach(resetDb);

const at = (local: string) => new Date(`${local}+05:30`);
const NOW = at("2026-12-08T10:00:00");
const HEADER = "Date,Description,Reference,Debit,Credit";

async function setup() {
  const finance = await userWithActor(["finance"], { now: NOW });
  const company = await prisma.company.create({ data: { name: "Lanka Tiles", normalizedName: "lanka tiles" } });
  const account = await createBankAccount(finance.actor, {
    name: "Current account",
    bankName: "Commercial Bank",
    accountLast4: "1234",
    balance: "500000",
    balanceAsOf: "2026-11-30",
  });
  return { finance, actor: finance.actor, company, account };
}

let expenseSeq = 0;
async function expense(
  responsibleUserId: string,
  over: { amount?: string; payeeName?: string; status?: "paid" | "approved" } = {},
) {
  const cat = await prisma.expenseCategory.findUniqueOrThrow({ where: { key: "travel" } });
  const amount = over.amount ?? "2500";
  const status = over.status ?? "paid";
  return prisma.expense.create({
    data: {
      number: `EXP-2026-${String(++expenseSeq).padStart(4, "0")}`,
      categoryId: cat.id,
      payeeName: over.payeeName ?? "PickMe",
      description: "Client visit taxi",
      amount,
      baseAmount: amount,
      paymentMethod: "card",
      responsibleUserId,
      type: "one_off",
      status,
      date: new Date("2026-12-03T00:00:00Z"),
      paidAt: status === "paid" ? new Date("2026-12-03T06:00:00Z") : null,
    },
  });
}

const payment = (actor: Parameters<typeof recordPayment>[0], companyId: string, amount: string, reference?: string) =>
  recordPayment(actor, { companyId, amount, method: "bank", reference, receivedOn: "2026-12-04" }, NOW).then(
    (r) => r.payment,
  );

const lineOf = (description: string) =>
  prisma.bankTransaction.findFirstOrThrow({ where: { description } }).then((t) => t.id);

describe("FIN-12 statement parsing", () => {
  it("reads every supported date format and rejects what doesn't fit it", () => {
    expect(parseStatementDate("2026-12-05", "YYYY-MM-DD")).toBe("2026-12-05");
    expect(parseStatementDate("05/12/2026", "YYYY-MM-DD")).toBeNull();
    expect(parseStatementDate("12/05/2026", "MM/DD/YYYY")).toBe("2026-12-05");
    expect(parseStatementDate("2026-12-05", "MM/DD/YYYY")).toBeNull();
    expect(parseStatementDate("5.12.2026", "DD.MM.YYYY")).toBe("2026-12-05");
    expect(parseStatementDate("5-12-2026", "DD-MM-YYYY")).toBe("2026-12-05");
    expect(parseStatementDate("payment", "DD/MM/YYYY")).toBeNull();
    expect(parseStatementDate("05 December 2026", "DD MMM YYYY")).toBe("2026-12-05");
    expect(parseStatementDate("05-Foo-2026", "DD-MMM-YYYY")).toBeNull();
    expect(parseStatementDate("Dec 5 2026", "DD MMM YYYY")).toBeNull();
  });

  it("reads signed, bracketed, DR/CR and currency-prefixed amounts", () => {
    expect(parseStatementAmount("   ")).toBeNull();
    expect(parseStatementAmount("LKR 1,000.00")).toBe("1000.00");
    expect(parseStatementAmount("Rs. 500")).toBe("500");
    expect(parseStatementAmount("1250.00 CR")).toBe("1250.00");
    expect(parseStatementAmount("-1250")).toBe("-1250");
    expect(parseStatementAmount("(-50)")).toBe("50");
    expect(parseStatementAmount("abc")).toBeNull();
    expect(parseStatementAmount("1.234")).toBeNull();
  });

  it("maps columns by number below skipped rows, and stops on lines without a valid date or amount (P-6)", () => {
    const mapping: CsvMapping = { date: "1", description: "2", amount: "3", dateFormat: "DD.MM.YYYY", skipRows: 2 };
    const csv = [
      "﻿Commercial Bank",
      "Account 1234",
      "Date,Narration,Amount",
      '05.12.2026,SALARY,"-1,000.00"',
      "",
      "06.12.2026,REFUND,250",
      "07.12.2026,ZERO,0",
      "32.12.2026,BAD,10",
      "08.12.2026",
    ].join("\r\n");
    const { lines, errors } = parseStatement(csv, mapping);
    expect(lines).toEqual([
      { date: "2026-12-05", description: "SALARY", reference: null, amount: "-1000.00" },
      { date: "2026-12-06", description: "REFUND", reference: null, amount: "250.00" },
    ]);
    expect(errors).toEqual([
      { line: 7, message: "No amount on this line." },
      { line: 8, message: 'Date "32.12.2026" doesn\'t match DD.MM.YYYY.' },
      { line: 9, message: "No amount on this line." },
    ]);
  });

  it("takes debit as money out, leaves an empty reference empty, and needs one of debit or credit", () => {
    const csv = [HEADER, "05/12/2026,CHARGES,,250.00,", "06/12/2026,NOTHING,REF1,,"].join("\n");
    const { lines, errors } = parseStatement(csv, DEFAULT_MAPPING);
    expect(lines).toEqual([{ date: "2026-12-05", description: "CHARGES", reference: null, amount: "-250.00" }]);
    expect(errors).toEqual([{ line: 3, message: "No amount on this line." }]);
  });

  it("names the mapped columns the header is missing", () => {
    expect(parseStatement("Txn,Details,Out,In", DEFAULT_MAPPING).errors.map((e) => e.message)).toEqual([
      'Header must contain the mapped "Date" and "Description" columns.',
      "The mapped amount column(s) are not in the header.",
    ]);
    const signed: CsvMapping = { ...DEFAULT_MAPPING, debit: undefined, credit: undefined, amount: "Amount" };
    expect(parseStatement("Date,Description,Value", signed).errors).toEqual([
      { line: 1, message: "The mapped amount column(s) are not in the header." },
    ]);
    expect(parseStatement("", { ...DEFAULT_MAPPING, skipRows: 3 }).errors[0].line).toBe(4);
  });
});

describe("FIN-12 bank accounts", () => {
  it("only Finance or an Owner reconcile — full Finance access alone isn't enough", async () => {
    const sales = await userWithActor(["sales"], { now: NOW });
    const input = {
      name: "Savings",
      bankName: "HNB",
      accountLast4: "9876",
      balance: "1000",
      balanceAsOf: "2026-11-30",
    };
    await expect(createBankAccount(sales.actor, input)).rejects.toBeInstanceOf(ForbiddenError);
    const owner = await userWithActor(["owner"], { now: NOW });
    await updateMatrix(owner.actor, [{ roleKey: "admin_ops", area: "finance", level: "full" }], NOW);
    const ops = await userWithActor(["admin_ops"], { now: NOW });
    await expect(createBankAccount(ops.actor, input)).rejects.toThrow(/Only Finance or an Owner/);
    expect((await createBankAccount(owner.actor, input)).currency).toBe("LKR");
  });

  it("validates new accounts and keeps a mapping given at creation", async () => {
    const { actor } = await setup();
    const base = {
      name: "USD account",
      bankName: "Sampath",
      accountLast4: "4321",
      balance: "100",
      balanceAsOf: "2026-11-30",
    };
    await expect(createBankAccount(actor, { ...base, accountLast4: "12" })).rejects.toThrow(/Last 4 digits only/);
    await expect(createBankAccount(actor, { ...base, currency: "us" })).rejects.toThrow(/3-letter currency/);
    const mapping = { date: "Txn Date", description: "Narration", amount: "Amount" };
    const usd = await createBankAccount(actor, { ...base, currency: "usd", csvMapping: mapping });
    expect(usd.currency).toBe("USD");
    expect(usd.csvMapping).toMatchObject({ ...mapping, dateFormat: "DD/MM/YYYY", skipRows: 0 });
  });

  it("updates balance, date, mapping and active flag, and refuses bad input", async () => {
    const { actor, account } = await setup();
    await expect(updateBankAccount(actor, "missing", {})).rejects.toBeInstanceOf(NotFoundError);
    await expect(
      updateBankAccount(actor, account.id, { csvMapping: { date: "Date", description: "Description" } }),
    ).rejects.toThrow(/signed amount column or both debit and credit/);
    await expect(updateBankAccount(actor, account.id, { balance: "abc" })).rejects.toBeInstanceOf(ValidationError);
    expect(await updateBankAccount(actor, account.id, {})).toMatchObject({ active: true, csvMapping: DEFAULT_MAPPING });
    const a = await updateBankAccount(actor, account.id, {
      balance: "-1500.50",
      balanceAsOf: "2026-12-01",
      csvMapping: { date: "Txn Date", description: "Narration", amount: "Amount", dateFormat: "YYYY-MM-DD" },
      active: false,
    });
    expect(a.balance.toString()).toBe("-1500.5");
    expect(a.balanceAsOf.toISOString().slice(0, 10)).toBe("2026-12-01");
    expect(a.csvMapping).toMatchObject({ amount: "Amount", dateFormat: "YYYY-MM-DD" });
    expect(a.active).toBe(false);
    expect(await auditEntries({ action: "bank_account.update", entityId: account.id })).toHaveLength(2);
  });
});

describe("FIN-12 statement import", () => {
  it("refuses oversize, unknown-account and empty statements, and reports bad rows without importing", async () => {
    const { actor, account } = await setup();
    await expect(importStatement(actor, account.id, "x".repeat(MAX_STATEMENT_BYTES + 1), NOW)).rejects.toThrow(/2 MB/);
    await expect(importStatement(actor, "missing", HEADER, NOW)).rejects.toBeInstanceOf(NotFoundError);
    await expect(importStatement(actor, account.id, HEADER, NOW)).rejects.toThrow(/no lines/);
    const r = await importStatement(actor, account.id, [HEADER, "31/02/2026,BAD,,,10"].join("\n"), NOW);
    expect(r).toMatchObject({ imported: 0, skipped: 0, matched: 0 });
    expect(r.errors).toHaveLength(1);
    expect(await prisma.bankTransaction.count()).toBe(0);
  });

  it("falls back to the default mapping when an account has none, and reads a signed-amount bank", async () => {
    const { actor, account } = await setup();
    await prisma.bankAccount.update({ where: { id: account.id }, data: { csvMapping: Prisma.DbNull } });
    expect(
      (await importStatement(actor, account.id, [HEADER, "05/12/2026,CHARGES,,250.00,"].join("\n"), NOW)).imported,
    ).toBe(1);
    await updateBankAccount(actor, account.id, {
      csvMapping: { date: "Txn Date", description: "Narration", amount: "Amount", dateFormat: "YYYY-MM-DD" },
    });
    const csv = ["Txn Date,Narration,Amount", "2026-12-06,INTEREST,125.40"].join("\n");
    expect(await importStatement(actor, account.id, csv, NOW)).toMatchObject({ imported: 1, matched: 0 });
  });

  it("auto-matches only unambiguous payments and expenses: by reference or payee, else a single candidate", async () => {
    const { actor, company, account, finance } = await setup();
    const tt = await payment(actor, company.id, "50000", "TT-9900");
    await payment(actor, company.id, "50000", "TT-7781");
    await payment(actor, company.id, "75000");
    await payment(actor, company.id, "75000");
    const dialog = await expense(finance.user.id, { amount: "4500", payeeName: "Dialog Axiata" });
    const slt = await expense(finance.user.id, { amount: "4500", payeeName: "SLT Mobitel" });
    await expense(finance.user.id, { amount: "2500" });
    await expense(finance.user.id, { amount: "2500" });
    const csv = [
      HEADER,
      '05/12/2026,INWARD TT,TT-9900,,"50,000.00"',
      '05/12/2026,DEPOSIT,,,"75,000.00"',
      "04/12/2026,DIALOG AXIATA BILL,,4500.00,",
      "05/12/2026,DIALOG AXIATA BILL,,4500.00,",
      "05/12/2026,CARD PAYMENT,,2500.00,",
    ].join("\n");
    expect(await importStatement(actor, account.id, csv, NOW)).toMatchObject({ imported: 5, matched: 3 });
    const byDesc = await prisma.bankTransaction.findMany({ orderBy: { createdAt: "asc" } });
    expect(byDesc.map((t) => [t.description, t.status, t.matchedPaymentId, t.matchedExpenseId])).toEqual([
      ["INWARD TT", "matched", tt.id, null],
      ["DEPOSIT", "unmatched", null, null],
      ["DIALOG AXIATA BILL", "matched", null, dialog.id],
      ["DIALOG AXIATA BILL", "matched", null, slt.id],
      ["CARD PAYMENT", "unmatched", null, null],
    ]);
    // A bank transfer is reconciled but, unlike a cheque, has nothing to realise.
    expect(await prisma.payment.findUniqueOrThrow({ where: { id: tt.id } })).toMatchObject({ status: "recorded" });
  });
});

describe("FIN-12 manual reconciliation", () => {
  async function withLines() {
    const s = await setup();
    const csv = [
      HEADER,
      '06/12/2026,CEFT TRANSFER,,,"30,000.00"',
      '06/12/2026,ONLINE TRANSFER,,,"15,000.00"',
      "06/12/2026,POS 1234,,1200.00,",
      "06/12/2026,ATM,,800.00,",
    ].join("\n");
    expect((await importStatement(s.actor, s.account.id, csv, NOW)).matched).toBe(0);
    return {
      ...s,
      moneyIn: await lineOf("CEFT TRANSFER"),
      otherIn: await lineOf("ONLINE TRANSFER"),
      pos: await lineOf("POS 1234"),
      atm: await lineOf("ATM"),
    };
  }

  it("matches a payment only when the line is money in and the amounts agree, then undoes it", async () => {
    const { actor, company, moneyIn, otherIn, pos } = await withLines();
    const p = await payment(actor, company.id, "30000", "CEFT-1");
    const wrong = await payment(actor, company.id, "29000");
    await expect(manualMatch(actor, "missing", { paymentId: p.id }, NOW)).rejects.toBeInstanceOf(NotFoundError);
    await expect(manualMatch(actor, moneyIn, {}, NOW)).rejects.toThrow(/Choose a payment or an expense/);
    await expect(manualMatch(actor, pos, { paymentId: p.id }, NOW)).rejects.toThrow(/Money out can't match/);
    await expect(manualMatch(actor, moneyIn, { paymentId: "missing" }, NOW)).rejects.toThrow(/reconciled or bounced/);
    await expect(manualMatch(actor, moneyIn, { paymentId: wrong.id }, NOW)).rejects.toThrow(
      "Amounts differ: bank 30000.00 vs payment LKR 29000.00.",
    );
    const m = await manualMatch(actor, moneyIn, { paymentId: p.id }, NOW);
    expect(m).toMatchObject({ status: "matched", matchedPaymentId: p.id });
    expect(await prisma.payment.findUniqueOrThrow({ where: { id: p.id } })).toMatchObject({
      bankTransactionId: moneyIn,
      reconciledAt: NOW,
    });
    await expect(manualMatch(actor, moneyIn, { paymentId: p.id }, NOW)).rejects.toThrow(/already matched or ignored/);
    expect(await auditEntries({ action: "bank.match", entityId: moneyIn })).toHaveLength(1);

    await expect(unmatch(actor, otherIn)).rejects.toThrow(/not matched/);
    await expect(unmatch(actor, "missing")).rejects.toThrow(/not matched/);
    expect(await unmatch(actor, moneyIn)).toMatchObject({ status: "unmatched", matchedPaymentId: null });
    expect(await prisma.payment.findUniqueOrThrow({ where: { id: p.id } })).toMatchObject({
      bankTransactionId: null,
      reconciledAt: null,
    });
  });

  it("matches a paid expense once, only to money out of the same amount", async () => {
    const { actor, finance, otherIn, pos, atm } = await withLines();
    const paid = await expense(finance.user.id, { amount: "1200" });
    const unpaid = await expense(finance.user.id, { amount: "800", status: "approved" });
    const other = await expense(finance.user.id, { amount: "800" });
    await expect(manualMatch(actor, otherIn, { expenseId: paid.id }, NOW)).rejects.toThrow(/Money in can't match/);
    await expect(manualMatch(actor, atm, { expenseId: unpaid.id }, NOW)).rejects.toThrow(/Only a paid expense/);
    await expect(manualMatch(actor, pos, { expenseId: other.id }, NOW)).rejects.toThrow(
      "Amounts differ: bank 1200.00 vs expense 800.00.",
    );
    expect(await manualMatch(actor, pos, { expenseId: paid.id }, NOW)).toMatchObject({ matchedExpenseId: paid.id });
    await expect(manualMatch(actor, atm, { expenseId: paid.id }, NOW)).rejects.toThrow(/already matched to another/);
    expect(await unmatch(actor, pos)).toMatchObject({ status: "unmatched", matchedExpenseId: null });
  });

  it("ignores a line with a reason (bank charge, own transfer) and can bring it back", async () => {
    const { actor, atm } = await withLines();
    await expect(ignoreLine(actor, atm, "x")).rejects.toBeInstanceOf(ValidationError);
    expect(await ignoreLine(actor, atm, " Bank charge ")).toMatchObject({ status: "ignored" });
    const [audit] = await auditEntries({ action: "bank.ignore", entityId: atm });
    expect(audit.diff).toMatchObject({ meta: { reason: "Bank charge" } });
    await expect(ignoreLine(actor, atm, "Bank charge")).rejects.toThrow(/Only an unmatched line/);
    expect(await unmatch(actor, atm)).toMatchObject({ status: "unmatched" });
  });
});

describe("FIN-10 cash position", () => {
  it("adds lines after the balance date, leaves foreign accounts out of LKR and lists what is left to match", async () => {
    const { actor, finance, company, account } = await setup();
    const usd = await createBankAccount(actor, {
      name: "USD account",
      bankName: "Sampath",
      accountLast4: "4321",
      currency: "USD",
      balance: "2000",
      balanceAsOf: "2026-11-30",
    });
    const closed = await createBankAccount(actor, {
      name: "Old account",
      bankName: "BOC",
      accountLast4: "0000",
      balance: "1",
      balanceAsOf: "2026-11-30",
    });
    await updateBankAccount(actor, closed.id, { active: false });
    const open = await payment(actor, company.id, "12000");
    const paid = await expense(finance.user.id, { amount: "300", payeeName: "Keells" });
    const taken = await expense(finance.user.id, { amount: "1200", payeeName: "Cargills" });
    const csv = [HEADER, '05/12/2026,DEPOSIT,,,"10,000.00"', "06/12/2026,CARGILLS FOODCITY,,1200.00,"].join("\n");
    expect((await importStatement(actor, account.id, csv, NOW)).matched).toBe(1);

    const position = await cashPosition();
    expect(position.map((a) => [a.name, a.current.toFixed(2), a.currentAsOf.toISOString().slice(0, 10)])).toEqual([
      ["Current account", "508800.00", "2026-12-06"],
      ["USD account", "2000.00", "2026-11-30"],
    ]);
    expect(position.map((a) => a.lkr?.toFixed(2) ?? null)).toEqual(["508800.00", null]);
    expect(usd.currency).toBe("USD");

    const view = await bankOverview(actor, NOW);
    expect(view.unmatched.map((t) => t.description)).toEqual(["DEPOSIT"]);
    expect(view.recent.map((t) => t.description)).toEqual(["CARGILLS FOODCITY"]);
    expect(view.candidatePayments.map((p) => p.id)).toEqual([open.id]);
    expect(view.candidateExpenses.map((e) => e.id)).toEqual([paid.id]);
    expect(view.candidateExpenses.some((e) => e.id === taken.id)).toBe(false);
  });
});
