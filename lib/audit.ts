// Demurrage & detention invoice audit. Pure functions: no network, no storage.
// US rules: 46 CFR Part 541 (FMC, 89 FR 14363, Feb. 26, 2024).

export type Direction = "import" | "export";
export type ChargeType = "demurrage" | "detention" | "combined";
export type DayBasis = "calendar" | "working";

/** Rate for chargeable days fromDay..toDay (1 = first day after free time). toDay null = open-ended. */
export interface RateTier {
  fromDay: number;
  toDay: number | null;
  rate: number;
}

export interface Invoice {
  usTrade: boolean;
  direction: Direction;
  chargeType: ChargeType;
  /** Issued by an NVOCC passing on a charge it was invoiced for (46 CFR 541.7(b)). */
  issuedByNvocc: boolean;
  upstreamInvoiceDate?: string;
  billingParty?: string;
  invoiceNumber?: string;
  billOfLading?: string;
  containers: string[];
  portOfDischarge?: string;
  liabilityBasis?: string;
  invoiceDate?: string;
  dueDate?: string;
  freeDays?: number;
  freeStart?: string;
  freeEnd?: string;
  availabilityDate?: string;
  earliestReturnDate?: string;
  chargedFrom?: string;
  chargedTo?: string;
  currency: string;
  totalDue?: number;
  tariffRule?: string;
  tiers: RateTier[];
  contact?: string;
  disputeUrl?: string;
  disputeTimeframes?: string;
  certifiesFmcRules: boolean;
  certifiesNoFault: boolean;
}

/** What the billed party knows independently of the invoice. */
export interface Terms {
  /** Free days in the contract, if they differ from the invoice. */
  agreedFreeDays?: number;
  freeTimeBasis: DayBasis;
  /** Days the terminal was closed or refused the container. */
  closedDates: string[];
  /** Citations of required items the user has confirmed are not on the invoice. */
  confirmedMissing?: string[];
}

export type Severity = "blocker" | "money" | "check";

export interface Finding {
  code: string;
  severity: Severity;
  title: string;
  detail: string;
  citation?: string;
  amount?: number;
  /** Wording for the letter when title and detail speak to the user rather than the carrier. */
  letter?: string;
}

export interface ChargeLine {
  date: string;
  day: number;
  rate: number;
  closed: boolean;
}

export interface AuditResult {
  findings: Finding[];
  /** Per container. Empty when the invoice lacks the data to recalculate. */
  lines: ChargeLine[];
  recalculated: boolean;
  expectedFreeEnd?: string;
  expectedTotal?: number;
  overcharge?: number;
  /** Extra amount to ask for because the terminal was closed. Not part of overcharge. */
  waiverRequest: number;
  /** Earliest deadline the FMC rule allows a carrier to set for a dispute. */
  disputeBy?: string;
  /** Required items left blank in the form. Blank does not mean absent from the invoice. */
  blankFields: { label: string; citation: string }[];
}

const DAY_MS = 86_400_000;
const MAX_DAYS = 730;

export function parseDate(value?: string): number | undefined {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return undefined;
  const t = Date.parse(`${value}T00:00:00Z`);
  if (Number.isNaN(t) || new Date(t).toISOString().slice(0, 10) !== value) return undefined;
  return t;
}

export const formatDate = (t: number): string => new Date(t).toISOString().slice(0, 10);

export function addDays(value: string, days: number): string {
  const t = parseDate(value);
  if (t === undefined) throw new RangeError(`Invalid date: ${value}`);
  return formatDate(t + days * DAY_MS);
}

export function daysBetween(from: string, to: string): number {
  const a = parseDate(from);
  const b = parseDate(to);
  if (a === undefined || b === undefined) throw new RangeError("Invalid date");
  return Math.round((b - a) / DAY_MS);
}

const round2 = (n: number): number => Math.round((n + Number.EPSILON) * 100) / 100;

/** ISO 6346 check digit. */
export function isValidContainerNumber(raw: string): boolean {
  const s = raw.replace(/[\s-]/g, "").toUpperCase();
  if (!/^[A-Z]{3}[UJZ]\d{7}$/.test(s)) return false;
  let sum = 0;
  for (let i = 0; i < 10; i++) {
    const c = s.charCodeAt(i);
    let v: number;
    if (c < 58) v = c - 48;
    else {
      v = c - 55; // A = 10
      v += Math.floor((v - 1) / 10); // multiples of 11 are skipped
    }
    sum += v * 2 ** i;
  }
  return (sum % 11) % 10 === Number(s[10]);
}

/** Last free day, counting freeStart as day 1. */
export function lastFreeDay(freeStart: string, freeDays: number, basis: DayBasis, closed: string[]): string {
  if (freeDays <= 0) return addDays(freeStart, -1);
  if (basis === "calendar") return addDays(freeStart, freeDays - 1);
  const shut = new Set(closed);
  let day = freeStart;
  for (let counted = 0, guard = 0; guard < MAX_DAYS; guard++) {
    const weekday = new Date(parseDate(day)!).getUTCDay();
    if (weekday !== 0 && weekday !== 6 && !shut.has(day)) counted++;
    if (counted === freeDays) return day;
    day = addDays(day, 1);
  }
  throw new RangeError("Free time does not end within two years");
}

/** undefined when the tiers leave the day without a rate. */
export function rateForDay(tiers: RateTier[], day: number): number | undefined {
  return tiers.find((t) => day >= t.fromDay && (t.toDay === null || day <= t.toDay))?.rate;
}

const text = (v?: string): boolean => Boolean(v?.trim());
const num = (v?: number): v is number => typeof v === "number" && Number.isFinite(v);

/** Minimum contents of an invoice under 46 CFR 541.6. */
export function missingInvoiceFields(inv: Invoice): { label: string; citation: string }[] {
  const imp = inv.direction === "import";
  const required: [boolean, string, string][] = [
    [text(inv.billOfLading), "Bill of Lading number", "(a)(1)"],
    [inv.containers.some(text), "Container number", "(a)(2)"],
    [!imp || text(inv.portOfDischarge), "Port of discharge", "(a)(3)"],
    [text(inv.liabilityBasis), "Why you are the party liable for the charge", "(a)(4)"],
    [parseDate(inv.invoiceDate) !== undefined, "Invoice date", "(b)(1)"],
    [parseDate(inv.dueDate) !== undefined, "Invoice due date", "(b)(2)"],
    [num(inv.freeDays), "Allowed free time in days", "(b)(3)"],
    [parseDate(inv.freeStart) !== undefined, "Start date of free time", "(b)(4)"],
    [parseDate(inv.freeEnd) !== undefined, "End date of free time", "(b)(5)"],
    [!imp || parseDate(inv.availabilityDate) !== undefined, "Container availability date", "(b)(6)"],
    [imp || parseDate(inv.earliestReturnDate) !== undefined, "Earliest return date", "(b)(7)"],
    [
      parseDate(inv.chargedFrom) !== undefined && parseDate(inv.chargedTo) !== undefined,
      "Specific dates charged",
      "(b)(8)",
    ],
    [num(inv.totalDue), "Total amount due", "(c)(1)"],
    [text(inv.tariffRule), "Tariff name and rule, or contract section", "(c)(2)"],
    [inv.tiers.length > 0, "Specific rate or rates", "(c)(3)"],
    [text(inv.contact), "Contact for questions and disputes", "(d)(1)"],
    [text(inv.disputeUrl), "Link to a public page explaining how to dispute", "(d)(2)"],
    [text(inv.disputeTimeframes), "Time limits for requesting and resolving a dispute", "(d)(3)"],
    [inv.certifiesFmcRules, "Statement that the charges are consistent with FMC rules", "(e)(1)"],
    [inv.certifiesNoFault, "Statement that the billing party did not cause the charges", "(e)(2)"],
  ];
  return required
    .filter(([ok]) => !ok)
    .map(([, label, ref]) => ({ label, citation: `46 CFR 541.6${ref}` }));
}

export function auditInvoice(inv: Invoice, terms: Terms): AuditResult {
  const findings: Finding[] = [];
  const result: AuditResult = {
    findings,
    lines: [],
    recalculated: false,
    waiverRequest: 0,
    blankFields: [],
  };
  const containers = inv.containers.filter(text);
  const hasInvoiceDate = parseDate(inv.invoiceDate) !== undefined;
  const hasPeriod = parseDate(inv.chargedFrom) !== undefined && parseDate(inv.chargedTo) !== undefined;
  const periodOk = hasPeriod && daysBetween(inv.chargedFrom!, inv.chargedTo!) >= 0;

  if (inv.usTrade) {
    const confirmed = new Set(terms.confirmedMissing);
    result.blankFields = missingInvoiceFields(inv);
    const missing = result.blankFields.filter((m) => confirmed.has(m.citation));
    const unchecked = result.blankFields.length - missing.length;
    if (unchecked > 0) {
      findings.push({
        code: "blank-fields",
        severity: "check",
        title: `${unchecked} required ${unchecked === 1 ? "item is" : "items are"} blank in the form`,
        detail:
          "Look for them on the invoice. Fill in what you find and tick what is not there. Only ticked items go into the letter.",
        citation: "46 CFR 541.6",
      });
    }
    if (missing.length > 0) {
      findings.push({
        code: "missing-fields",
        severity: "blocker",
        title: `${missing.length} required ${missing.length === 1 ? "item is" : "items are"} missing`,
        detail:
          `Missing: ${missing.map((m) => `${m.label} (${m.citation})`).join("; ")}. ` +
          "Leaving out any required item removes the obligation to pay the charge.",
        letter:
          `The invoice leaves out required information: ${missing.map((m) => `${m.label} (${m.citation})`).join("; ")}. ` +
          "Leaving out any required item removes the obligation to pay the charge.",
        citation: "46 CFR 541.5",
      });
    }

    if (hasInvoiceDate) {
      result.disputeBy = addDays(inv.invoiceDate!, 30);
      const clockStart = inv.issuedByNvocc ? inv.upstreamInvoiceDate : periodOk ? inv.chargedTo : undefined;
      if (parseDate(clockStart) !== undefined) {
        const late = daysBetween(clockStart!, inv.invoiceDate!);
        if (late > 30) {
          findings.push({
            code: "late-invoice",
            severity: "blocker",
            title: `Invoice issued ${late} days after the ${inv.issuedByNvocc ? "carrier's invoice" : "last charge"}`,
            detail: "The limit is 30 calendar days. After that the billed party is not required to pay the charge.",
            citation: inv.issuedByNvocc ? "46 CFR 541.7(b)" : "46 CFR 541.7(a)",
          });
        }
      } else if (inv.issuedByNvocc) {
        findings.push({
          code: "upstream-date",
          severity: "check",
          title: "Ask for the date of the carrier's invoice",
          detail: "An NVOCC has 30 days from the invoice it received. Without that date the deadline can't be checked.",
          citation: "46 CFR 541.7(b)",
        });
      }
    }
  }

  for (const c of containers) {
    if (!isValidContainerNumber(c)) {
      findings.push({
        code: "container-number",
        severity: "check",
        title: `Container number ${c} looks wrong`,
        detail: "It fails the ISO 6346 format or check digit. Compare it with the Bill of Lading.",
        citation: "ISO 6346",
      });
    }
  }

  if (hasPeriod && !periodOk) {
    findings.push({
      code: "period-order",
      severity: "check",
      title: "The charge period ends before it starts",
      detail: `The invoice charges from ${inv.chargedFrom} to ${inv.chargedTo}.`,
    });
  }

  const freeDays = num(terms.agreedFreeDays) ? terms.agreedFreeDays : inv.freeDays;
  if (num(terms.agreedFreeDays) && num(inv.freeDays) && terms.agreedFreeDays > inv.freeDays) {
    findings.push({
      code: "free-days",
      severity: "money",
      title: `Invoice allows ${inv.freeDays} free days, your contract says ${terms.agreedFreeDays}`,
      detail: "The recalculation uses the contract. Attach the page that shows the agreed free time.",
      letter: `The invoice allows ${inv.freeDays} free days. Our contract provides ${terms.agreedFreeDays}.`,
    });
  }

  if (
    inv.direction === "import" &&
    parseDate(inv.freeStart) !== undefined &&
    parseDate(inv.availabilityDate) !== undefined &&
    daysBetween(inv.freeStart!, inv.availabilityDate!) > 0 &&
    inv.chargeType !== "detention"
  ) {
    findings.push({
      code: "free-before-available",
      severity: "check",
      title: "Free time started before the container was available",
      detail: `Free time runs from ${inv.freeStart}, but the container was available on ${inv.availabilityDate}. Ask for the start date to be moved.`,
    });
  }

  if (!periodOk || !num(freeDays) || freeDays < 0 || parseDate(inv.freeStart) === undefined || inv.tiers.length === 0) {
    return result;
  }
  if (daysBetween(inv.chargedFrom!, inv.chargedTo!) > MAX_DAYS) {
    findings.push({
      code: "period-length",
      severity: "check",
      title: "The charge period is longer than two years",
      detail: "Check the dates. The amount was not recalculated.",
    });
    return result;
  }

  const freeEnd = lastFreeDay(inv.freeStart!, freeDays, terms.freeTimeBasis, terms.closedDates);
  result.expectedFreeEnd = freeEnd;
  if (parseDate(inv.freeEnd) !== undefined && daysBetween(inv.freeEnd!, freeEnd) > 0) {
    findings.push({
      code: "free-end",
      severity: "money",
      title: `Free time should end on ${freeEnd}, not ${inv.freeEnd}`,
      detail: `${freeDays} ${terms.freeTimeBasis} days counted from ${inv.freeStart}.`,
    });
  }

  const firstChargeable = addDays(freeEnd, 1);
  const overlap = Math.min(
    daysBetween(inv.chargedFrom!, firstChargeable),
    daysBetween(inv.chargedFrom!, inv.chargedTo!) + 1,
  );
  if (overlap > 0) {
    findings.push({
      code: "charged-free-days",
      severity: "money",
      title: `${overlap} free ${overlap === 1 ? "day was" : "days were"} charged`,
      detail: `Charges start on ${inv.chargedFrom}. The first chargeable day is ${firstChargeable}.`,
    });
  }

  // Tier numbering runs from the end of free time, even if the invoice starts charging later.
  const shut = new Set(terms.closedDates);
  const start = overlap > 0 ? firstChargeable : inv.chargedFrom!;
  for (let date = start; daysBetween(date, inv.chargedTo!) >= 0; date = addDays(date, 1)) {
    const day = daysBetween(freeEnd, date);
    const rate = rateForDay(inv.tiers, day);
    if (rate === undefined) {
      findings.push({
        code: "rate-gap",
        severity: "check",
        title: `No rate for chargeable day ${day}`,
        detail: "The rate table has a gap, so the amount was not recalculated.",
      });
      result.lines = [];
      return result;
    }
    result.lines.push({ date, day, rate, closed: shut.has(date) });
  }

  const units = Math.max(containers.length, 1);
  result.recalculated = true;
  result.expectedTotal = round2(units * result.lines.reduce((s, l) => s + l.rate, 0));

  if (num(inv.totalDue)) {
    const diff = round2(inv.totalDue - result.expectedTotal);
    result.overcharge = Math.max(diff, 0);
    if (diff > 0) {
      findings.push({
        code: "overcharge",
        severity: "money",
        title: `Overcharged by ${money(diff, inv.currency)}`,
        detail: `Invoice total ${money(inv.totalDue, inv.currency)}. Recalculated ${money(result.expectedTotal, inv.currency)}: ${result.lines.length} days, ${units} ${units === 1 ? "container" : "containers"}.`,
        amount: diff,
      });
    } else if (diff < 0) {
      findings.push({
        code: "undercharge",
        severity: "check",
        title: `Invoice is ${money(-diff, inv.currency)} lower than the recalculation`,
        detail: "Check the dates and rates you entered before you send a dispute.",
      });
    }
  }

  const closedLines = result.lines.filter((l) => l.closed);
  if (closedLines.length > 0) {
    result.waiverRequest = round2(units * closedLines.reduce((s, l) => s + l.rate, 0));
    findings.push({
      code: "closed-days",
      severity: "money",
      title: `${closedLines.length} charged ${closedLines.length === 1 ? "day" : "days"} when the terminal was closed`,
      detail: `${closedLines.map((l) => l.date).join(", ")}. You can ask for a waiver of ${money(result.waiverRequest, inv.currency)}. The carrier decides, so this is not counted as an overcharge.`,
      citation: inv.usTrade ? "46 CFR 545.5" : undefined,
      amount: result.waiverRequest,
      letter: `The terminal was closed on ${closedLines.map((l) => l.date).join(", ")}, but the invoice charges for ${closedLines.length === 1 ? "that day" : "those days"}.`,
    });
  }
  return result;
}

export function money(amount: number, currency: string): string {
  const n = amount.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `${currency} ${n}`;
}

/** Draft dispute letter. Returns undefined when there is nothing to dispute. */
export function disputeLetter(inv: Invoice, r: AuditResult): string | undefined {
  const points = r.findings.filter((f) => f.severity !== "check");
  if (points.length === 0) return undefined;
  const blocked = points.some((f) => f.severity === "blocker");
  const asks: string[] = [];
  if (blocked) asks.push("Cancel the invoice, because the billed party is not required to pay it under the rules cited above.");
  if (r.overcharge && r.expectedTotal !== undefined) {
    asks.push(`${blocked ? "In any event, correct" : "Correct"} the total to ${money(r.expectedTotal, inv.currency)}.`);
  }
  if (r.waiverRequest > 0) {
    asks.push(`Waive ${money(r.waiverRequest, inv.currency)} for the days when the terminal was closed.`);
  }
  if (asks.length === 0) asks.push("Review the points above and send a corrected invoice.");

  const out = [
    `Subject: Dispute of ${inv.chargeType === "combined" ? "demurrage and detention" : inv.chargeType} invoice ${inv.invoiceNumber?.trim() || "[invoice number]"}`,
    "",
    `To: ${inv.billingParty?.trim() || "[billing party]"}`,
    `Bill of Lading: ${inv.billOfLading?.trim() || "[not stated on the invoice]"}`,
    `Containers: ${inv.containers.filter(text).join(", ") || "[not stated on the invoice]"}`,
    "",
    "We dispute this invoice for the following reasons:",
    "",
    ...points.map((f, i) => `${i + 1}. ${f.letter ?? `${f.title}. ${f.detail}`}${f.citation ? ` [${f.citation}]` : ""}`),
    "",
    "Please:",
    ...asks.map((a) => `- ${a}`),
  ];
  if (inv.usTrade) {
    out.push("", "Please resolve this request within 30 calendar days of receipt, as 46 CFR 541.8(b) provides.");
  }
  out.push("", "Regards,", "[name, company]");
  return out.join("\n");
}
