import assert from "node:assert/strict";
import { test } from "node:test";
import {
  auditInvoice,
  disputeLetter,
  isValidContainerNumber,
  lastFreeDay,
  missingInvoiceFields,
  parseDate,
  type Invoice,
  type Terms,
} from "../lib/audit.ts";

// Free time 1-5 March 2027, charged 6-12 March: 4 days x 100 + 3 days x 200 = 1000.
const clean: Invoice = {
  usTrade: true,
  direction: "import",
  chargeType: "demurrage",
  issuedByNvocc: false,
  billingParty: "Example Line",
  invoiceNumber: "INV-1",
  billOfLading: "EXMP123456",
  containers: ["CSQU3054383"],
  portOfDischarge: "Port of Example",
  liabilityBasis: "Consignee on the Bill of Lading",
  invoiceDate: "2027-03-20",
  dueDate: "2027-04-20",
  freeDays: 5,
  freeStart: "2027-03-01",
  freeEnd: "2027-03-05",
  availabilityDate: "2027-03-01",
  chargedFrom: "2027-03-06",
  chargedTo: "2027-03-12",
  currency: "USD",
  totalDue: 1000,
  tariffRule: "Example tariff, rule 1",
  tiers: [
    { fromDay: 1, toDay: 4, rate: 100 },
    { fromDay: 5, toDay: null, rate: 200 },
  ],
  contact: "disputes@example.com",
  disputeUrl: "https://example.com/disputes",
  disputeTimeframes: "30 days to request, 30 days to resolve",
  certifiesFmcRules: true,
  certifiesNoFault: true,
};
const terms: Terms = { freeTimeBasis: "calendar", closedDates: [] };
const run = (i: Partial<Invoice> = {}, t: Partial<Terms> = {}) => auditInvoice({ ...clean, ...i }, { ...terms, ...t });
const codes = (r: ReturnType<typeof run>) => r.findings.map((f) => f.code);

test("a correct invoice has no findings and no letter", () => {
  const r = run();
  assert.deepEqual(r.findings, []);
  assert.equal(r.expectedTotal, 1000);
  assert.equal(r.overcharge, 0);
  assert.equal(disputeLetter(clean, r), undefined);
});

test("ISO 6346 check digit", () => {
  assert.ok(isValidContainerNumber("CSQU3054383"));
  assert.ok(isValidContainerNumber("csqu 305438-3"));
  assert.ok(!isValidContainerNumber("CSQU3054384"));
  assert.ok(!isValidContainerNumber("CSQX3054383"));
});

test("impossible dates are rejected", () => {
  assert.equal(parseDate("2027-02-30"), undefined);
  assert.equal(parseDate("03/01/2027"), undefined);
  assert.notEqual(parseDate("2028-02-29"), undefined);
});

test("last free day: calendar, working, closures, zero", () => {
  assert.equal(lastFreeDay("2027-03-01", 5, "calendar", []), "2027-03-05"); // Monday
  assert.equal(lastFreeDay("2027-03-04", 5, "working", []), "2027-03-10");
  assert.equal(lastFreeDay("2027-03-04", 5, "working", ["2027-03-08"]), "2027-03-11");
  assert.equal(lastFreeDay("2027-03-01", 0, "calendar", []), "2027-02-28");
});

test("contract free days win over the invoice and restart the tiers", () => {
  const r = run({}, { agreedFreeDays: 7 });
  // Free to 7 March, 5 chargeable days: 4 x 100 + 1 x 200.
  assert.equal(r.expectedTotal, 600);
  assert.equal(r.overcharge, 400);
  assert.deepEqual(codes(r), ["free-days", "free-end", "charged-free-days", "overcharge"]);
});

test("a period fully inside free time costs nothing", () => {
  const r = run({}, { agreedFreeDays: 30 });
  assert.equal(r.expectedTotal, 0);
  assert.equal(r.overcharge, 1000);
  assert.match(r.findings.find((f) => f.code === "charged-free-days")!.title, /^7 /);
});

test("tier numbering follows the end of free time when charging starts later", () => {
  const r = run({ chargedFrom: "2027-03-10", totalDue: 600 });
  assert.equal(r.expectedTotal, 600);
  assert.deepEqual(r.findings, []);
});

test("amount is multiplied by the number of containers", () => {
  const r = run({ containers: ["CSQU3054383", "CSQU3054383"], totalDue: 2000 });
  assert.equal(r.expectedTotal, 2000);
});

test("30 days is in time, 31 is late", () => {
  assert.ok(!codes(run({ invoiceDate: "2027-04-11" })).includes("late-invoice"));
  const late = run({ invoiceDate: "2027-04-12" }).findings.find((f) => f.code === "late-invoice");
  assert.equal(late?.citation, "46 CFR 541.7(a)");
});

test("an NVOCC's clock runs from the invoice it received", () => {
  const nvocc = { issuedByNvocc: true, invoiceDate: "2027-05-01" };
  assert.ok(!codes(run({ ...nvocc, upstreamInvoiceDate: "2027-04-05" })).includes("late-invoice"));
  const late = run({ ...nvocc, upstreamInvoiceDate: "2027-03-20" }).findings.find((f) => f.code === "late-invoice");
  assert.equal(late?.citation, "46 CFR 541.7(b)");
  assert.ok(codes(run(nvocc)).includes("upstream-date"));
});

test("each required item is detected when it is missing", () => {
  const blank: [Partial<Invoice>, string][] = [
    [{ billOfLading: " " }, "(a)(1)"],
    [{ containers: [] }, "(a)(2)"],
    [{ portOfDischarge: undefined }, "(a)(3)"],
    [{ liabilityBasis: undefined }, "(a)(4)"],
    [{ invoiceDate: undefined }, "(b)(1)"],
    [{ dueDate: undefined }, "(b)(2)"],
    [{ freeDays: undefined }, "(b)(3)"],
    [{ freeStart: undefined }, "(b)(4)"],
    [{ freeEnd: undefined }, "(b)(5)"],
    [{ availabilityDate: undefined }, "(b)(6)"],
    [{ direction: "export" }, "(b)(7)"],
    [{ chargedTo: undefined }, "(b)(8)"],
    [{ totalDue: undefined }, "(c)(1)"],
    [{ tariffRule: undefined }, "(c)(2)"],
    [{ tiers: [] }, "(c)(3)"],
    [{ contact: undefined }, "(d)(1)"],
    [{ disputeUrl: undefined }, "(d)(2)"],
    [{ disputeTimeframes: undefined }, "(d)(3)"],
    [{ certifiesFmcRules: false }, "(e)(1)"],
    [{ certifiesNoFault: false }, "(e)(2)"],
  ];
  for (const [change, ref] of blank) {
    assert.deepEqual(
      missingInvoiceFields({ ...clean, ...change }).map((m) => m.citation),
      [`46 CFR 541.6${ref}`],
    );
    const open = run(change);
    assert.ok(codes(open).includes("blank-fields"), ref);
    assert.ok(!codes(open).includes("missing-fields"), ref);
    const confirmed = run(change, { confirmedMissing: [`46 CFR 541.6${ref}`] });
    assert.ok(codes(confirmed).includes("missing-fields"), ref);
    assert.ok(!codes(confirmed).includes("blank-fields"), ref);
  }
});

test("FMC rules do not apply outside US trade", () => {
  const r = run({ usTrade: false, disputeUrl: undefined, invoiceDate: "2027-12-01" });
  assert.deepEqual(r.findings, []);
  assert.equal(r.disputeBy, undefined);
});

test("closed days are a waiver request, not an overcharge", () => {
  const r = run({}, { closedDates: ["2027-03-07", "2027-03-11"] });
  assert.equal(r.overcharge, 0);
  assert.equal(r.waiverRequest, 300);
  assert.match(disputeLetter(clean, r)!, /Waive USD 300\.00/);
});

test("a gap in the rate table stops the recalculation", () => {
  const r = run({ tiers: [{ fromDay: 1, toDay: 4, rate: 100 }] });
  assert.equal(r.recalculated, false);
  assert.deepEqual(r.lines, []);
  assert.deepEqual(codes(r), ["rate-gap"]);
});

test("reversed and absurdly long periods do not hang or produce a total", () => {
  assert.ok(codes(run({ chargedTo: "2027-03-01" })).includes("period-order"));
  const long = run({ chargedTo: "2099-01-01" });
  assert.ok(codes(long).includes("period-length"));
  assert.equal(long.expectedTotal, undefined);
});

test("dispute deadline is 30 days from the invoice date", () => {
  assert.equal(run().disputeBy, "2027-04-19");
});

test("letter asks to cancel and gives the corrected amount as a fallback", () => {
  const inv = { ...clean, disputeUrl: undefined, totalDue: 1400 };
  const unconfirmed = disputeLetter(inv, auditInvoice(inv, terms))!;
  assert.doesNotMatch(unconfirmed, /Cancel the invoice|541\.6/);
  const letter = disputeLetter(inv, auditInvoice(inv, { ...terms, confirmedMissing: ["46 CFR 541.6(d)(2)"] }))!;
  assert.match(letter, /1\. The invoice leaves out required information: Link to a public page/);
  assert.match(letter, /Cancel the invoice/);
  assert.match(letter, /In any event, correct the total to USD 1,000\.00/);
  assert.match(letter, /541\.8\(b\)/);
});

test("a blank form field alone never produces a letter", () => {
  const inv = { ...clean, dueDate: undefined, tariffRule: undefined };
  assert.equal(disputeLetter(inv, auditInvoice(inv, terms)), undefined);
});

test("the letter speaks to the carrier, not to the user", () => {
  const r = run({}, { agreedFreeDays: 7, closedDates: ["2027-03-10"] });
  const letter = disputeLetter(clean, r)!;
  assert.match(letter, /Our contract provides 7\./);
  assert.match(letter, /terminal was closed on 2027-03-10/);
  assert.doesNotMatch(letter, /your contract|Attach|You can ask|carrier decides/i);
});
