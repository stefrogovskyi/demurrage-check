import assert from "node:assert/strict";
import { test } from "node:test";
import { extractInvoice, readDate } from "../lib/extract.ts";

test("reads unambiguous dates and refuses ambiguous ones", () => {
  assert.equal(readDate("2027-03-06").value, "2027-03-06");
  assert.equal(readDate("6 March 2027").value, "2027-03-06");
  assert.equal(readDate("06-MAR-2027").value, "2027-03-06");
  assert.equal(readDate("Mar 6, 2027").value, "2027-03-06");
  assert.equal(readDate("20/03/2027").value, "2027-03-20");
  assert.equal(readDate("03/20/2027").value, "2027-03-20");
  assert.deepEqual(readDate("03/06/2027"), { ambiguous: true });
  assert.equal(readDate("31 Feb 2027").value, undefined);
  assert.equal(readDate("12 Foo 2027").value, undefined);
});

test("reads a typical invoice", () => {
  const r = extractInvoice(`EXAMPLE LINE  DEMURRAGE INVOICE
Invoice number: INV-2027-118
Invoice date: 20 Mar 2027
Due date: 04/05/2027
Bill of Lading: EXMP123456
Container: CSQU 305438-3
Port of discharge: Port of Example
Free time: 5 days
Free time start: 2027-03-01
Last free day: 2027-03-05
Container available: 2027-03-01
Charged from: 2027-03-06
Charged to: 2027-03-14
Total amount due: USD 1,400.00
Questions: billing@example.com`);
  assert.deepEqual(r.containers, ["CSQU3054383"]);
  assert.deepEqual(r.ambiguous, ["Due date"]);
  assert.deepEqual(r.fields, {
    invoiceNumber: "INV-2027-118",
    invoiceDate: "2027-03-20",
    billOfLading: "EXMP123456",
    portOfDischarge: "Port of Example",
    freeDays: "5",
    freeStart: "2027-03-01",
    freeEnd: "2027-03-05",
    availabilityDate: "2027-03-01",
    chargedFrom: "2027-03-06",
    chargedTo: "2027-03-14",
    totalDue: "1400.00",
    currency: "USD",
    contact: "billing@example.com",
  });
});

test("unrelated text gives nothing", () => {
  assert.deepEqual(extractInvoice("Hello, see you on Monday."), { fields: {}, containers: [], ambiguous: [] });
});
