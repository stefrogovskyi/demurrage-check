// Best-effort reading of invoice text into form fields. Runs in the browser.
// Anything uncertain is left blank for the user to fill in: a wrong date is worse than a missing one.

export interface Extracted {
  fields: Record<string, string>;
  containers: string[];
  /** Labels whose date could be read two ways, such as 03/06/2027. */
  ambiguous: string[];
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const pad = (n: number): string => String(n).padStart(2, "0");

function iso(y: number, m: number, d: number): string | undefined {
  const t = new Date(Date.UTC(y, m - 1, d));
  if (t.getUTCFullYear() !== y || t.getUTCMonth() !== m - 1 || t.getUTCDate() !== d) return undefined;
  return `${y}-${pad(m)}-${pad(d)}`;
}

export function readDate(raw: string): { value?: string; ambiguous?: boolean } {
  let m = /(\d{4})-(\d{1,2})-(\d{1,2})/.exec(raw);
  if (m) return { value: iso(+m[1], +m[2], +m[3]) };
  m = /(\d{1,2})[\s-]+([a-z]{3})[a-z]*\.?,?[\s-]+(\d{4})/i.exec(raw);
  if (m) return { value: iso(+m[3], MONTHS.indexOf(m[2].toLowerCase()) + 1, +m[1]) };
  m = /([a-z]{3})[a-z]*\.?\s+(\d{1,2}),?\s+(\d{4})/i.exec(raw);
  if (m) return { value: iso(+m[3], MONTHS.indexOf(m[1].toLowerCase()) + 1, +m[2]) };
  m = /(\d{1,2})[/.](\d{1,2})[/.](\d{4})/.exec(raw);
  if (m) {
    const [a, b, y] = [+m[1], +m[2], +m[3]];
    if (a > 12) return { value: iso(y, b, a) };
    if (b > 12) return { value: iso(y, a, b) };
    if (a === b) return { value: iso(y, a, b) };
    return { ambiguous: true };
  }
  return {};
}

const DATE_LABELS: [string, string, RegExp][] = [
  ["invoiceDate", "Invoice date", /(?:invoice|issue) date\s*[:#]?\s*(.{6,24})/i],
  ["dueDate", "Due date", /(?:payment )?due (?:date|by)\s*[:#]?\s*(.{6,24})/i],
  ["freeStart", "Free time start", /free (?:time|days?) (?:start(?:s|ed)?|from|begins?)(?: date)?\s*[:#]?\s*(.{6,24})/i],
  ["freeEnd", "Free time end", /(?:free (?:time|days?) (?:ends?|expir\w+|until|to)(?: date)?|last free day)\s*[:#]?\s*(.{6,24})/i],
  ["availabilityDate", "Container available", /(?:container )?availab(?:le|ility)(?: date| on)?\s*[:#]?\s*(.{6,24})/i],
  ["earliestReturnDate", "Earliest return date", /earliest return(?: date)?\s*[:#]?\s*(.{6,24})/i],
  ["chargedFrom", "Charged from", /charge[ds]? (?:from|start)(?: date)?\s*[:#]?\s*(.{6,24})/i],
  ["chargedTo", "Charged to", /charge[ds]? (?:to|until|end)(?: date)?\s*[:#]?\s*(.{6,24})/i],
];

const TEXT_LABELS: [string, RegExp][] = [
  ["invoiceNumber", /invoice (?:no\.?|number|#)\s*[:#]?\s*([A-Z0-9][A-Z0-9/-]{2,})/i],
  ["billOfLading", /(?:bill of lading|b\/l|bol)(?: (?:no\.?|number))?\s*[:#]?\s*([A-Z0-9]{6,})/i],
  ["portOfDischarge", /(?:port of discharge|discharge port|pod)\s*[:#]?\s*([^\n]{3,60})/i],
  ["tariffRule", /(?:tariff|rule)(?: (?:no\.?|rule|reference))?\s*:\s*([^\n]{3,100})/i],
];

export function extractInvoice(source: string): Extracted {
  const text = source.replace(/\r/g, "").replace(/[ \t\u00a0]+/g, " ");
  const fields: Record<string, string> = {};
  const ambiguous: string[] = [];

  for (const [key, label, re] of DATE_LABELS) {
    const hit = re.exec(text);
    if (!hit) continue;
    const d = readDate(hit[1]);
    if (d.value) fields[key] = d.value;
    else if (d.ambiguous) ambiguous.push(label);
  }
  for (const [key, re] of TEXT_LABELS) {
    const hit = re.exec(text);
    if (hit) fields[key] = hit[1].trim();
  }

  const free = /(?:free (?:time|days)(?: allowed)?|allowed free time)\s*:?\s*(\d{1,3})(?: (?:calendar |working )?days?)?(?=\s|$)/i.exec(text);
  if (free) fields.freeDays = free[1];

  const total = /(?:total (?:amount )?due|amount due|invoice total)\s*:?\s*(USD|EUR|GBP|\$|€|£)?\s*(\d[\d,]*(?:\.\d{2})?)(?![\d.,]*\d)/i.exec(text);
  if (total) {
    fields.totalDue = total[2].replace(/,/g, "");
    const symbol = total[1]?.toUpperCase();
    const currency = symbol && ({ $: "USD", "€": "EUR", "£": "GBP" }[symbol] ?? symbol);
    if (currency) fields.currency = currency;
  }

  const email = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/.exec(text);
  if (email) fields.contact = email[0];
  const url = /https?:\/\/[^\s)>\]]+/.exec(text);
  if (url) fields.disputeUrl = url[0].replace(/[.,;]+$/, "");

  const containers = [...new Set([...text.matchAll(/\b([A-Z]{3}[UJZ]) ?(\d{6})[ -]?(\d)\b/g)].map((m) => m[1] + m[2] + m[3]))];
  return { fields, containers, ambiguous };
}
