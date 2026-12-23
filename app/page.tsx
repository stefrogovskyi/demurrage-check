"use client";

import { useMemo, useState, type ReactNode } from "react";
import { auditInvoice, disputeLetter, money, type Invoice, type RateTier, type Terms } from "../lib/audit";
import { extractInvoice } from "../lib/extract";

type Form = Record<string, string>;
interface TierRow {
  from: string;
  to: string;
  rate: string;
}

const EMPTY: Form = {
  usTrade: "yes",
  direction: "import",
  chargeType: "demurrage",
  issuer: "carrier",
  currency: "USD",
  basis: "calendar",
  certRules: "no",
  certFault: "no",
};
const EMPTY_TIERS: TierRow[] = [{ from: "1", to: "", rate: "" }];

// Fictional invoice. The container number is the worked example from ISO 6346.
const SAMPLE: Form = {
  ...EMPTY,
  billingParty: "Example Ocean Line",
  invoiceNumber: "INV-2027-118",
  billOfLading: "EXMP123456",
  containers: "CSQU3054383",
  portOfDischarge: "Port of Example",
  liabilityBasis: "Consignee on the Bill of Lading",
  invoiceDate: "2027-03-20",
  dueDate: "2027-04-20",
  freeDays: "5",
  freeStart: "2027-03-01",
  freeEnd: "2027-03-05",
  availabilityDate: "2027-03-01",
  chargedFrom: "2027-03-06",
  chargedTo: "2027-03-14",
  totalDue: "1400",
  tariffRule: "Example tariff, rule 12",
  contact: "billing@example.com",
  disputeTimeframes: "30 days to request, 30 days to resolve",
  certRules: "yes",
  certFault: "yes",
  agreedFreeDays: "7",
  closedDates: "2027-03-10",
};
const SAMPLE_ABSENT = ["46 CFR 541.6(d)(2)"];
const SAMPLE_TIERS: TierRow[] = [
  { from: "1", to: "4", rate: "100" },
  { from: "5", to: "", rate: "200" },
];

const toNumber = (v?: string): number | undefined => {
  const s = v?.trim().replace(/,/g, "");
  if (!s) return undefined;
  const n = Number(s);
  return Number.isFinite(n) && n >= 0 ? n : undefined;
};
const split = (v?: string): string[] => (v ?? "").split(/[\s,;]+/).filter(Boolean);

function toInvoice(f: Form, rows: TierRow[]): Invoice {
  const tiers: RateTier[] = rows.flatMap((r) => {
    const fromDay = toNumber(r.from);
    const rate = toNumber(r.rate);
    return fromDay === undefined || rate === undefined ? [] : [{ fromDay, toDay: toNumber(r.to) ?? null, rate }];
  });
  return {
    usTrade: f.usTrade === "yes",
    direction: f.direction as Invoice["direction"],
    chargeType: f.chargeType as Invoice["chargeType"],
    issuedByNvocc: f.issuer === "nvocc",
    upstreamInvoiceDate: f.upstreamInvoiceDate,
    billingParty: f.billingParty,
    invoiceNumber: f.invoiceNumber,
    billOfLading: f.billOfLading,
    containers: split(f.containers),
    portOfDischarge: f.portOfDischarge,
    liabilityBasis: f.liabilityBasis,
    invoiceDate: f.invoiceDate,
    dueDate: f.dueDate,
    freeDays: toNumber(f.freeDays),
    freeStart: f.freeStart,
    freeEnd: f.freeEnd,
    availabilityDate: f.availabilityDate,
    earliestReturnDate: f.earliestReturnDate,
    chargedFrom: f.chargedFrom,
    chargedTo: f.chargedTo,
    currency: f.currency,
    totalDue: toNumber(f.totalDue),
    tariffRule: f.tariffRule,
    tiers,
    contact: f.contact,
    disputeUrl: f.disputeUrl,
    disputeTimeframes: f.disputeTimeframes,
    certifiesFmcRules: f.certRules === "yes",
    certifiesNoFault: f.certFault === "yes",
  };
}

async function readPdf(file: File): Promise<string> {
  const pdfjs = await import("pdfjs-dist");
  pdfjs.GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/build/pdf.worker.min.mjs", import.meta.url).toString();
  const task = pdfjs.getDocument({ data: await file.arrayBuffer() });
  try {
    const doc = await task.promise;
    const pages: string[] = [];
    for (let i = 1; i <= Math.min(doc.numPages, 10); i++) {
      const content = await (await doc.getPage(i)).getTextContent();
      pages.push(content.items.map((it) => ("str" in it ? it.str + (it.hasEOL ? "\n" : " ") : "")).join(""));
    }
    return pages.join("\n");
  } finally {
    await task.destroy();
  }
}

const SEVERITY = { blocker: "May cancel the invoice", money: "Changes the amount", check: "Check this" } as const;

export default function Home() {
  const [form, setForm] = useState<Form>(EMPTY);
  const [tiers, setTiers] = useState<TierRow[]>(EMPTY_TIERS);
  const [absent, setAbsent] = useState<string[]>([]);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);

  const set = (key: string) => (e: { target: { value: string } }) => {
    setCopied(false);
    setForm((f) => ({ ...f, [key]: e.target.value }));
  };
  const started = Boolean(form.containers || form.invoiceDate || form.totalDue || form.chargedFrom);

  const { invoice, result, letter } = useMemo(() => {
    const invoice = toInvoice(form, tiers);
    const terms: Terms = {
      agreedFreeDays: toNumber(form.agreedFreeDays),
      freeTimeBasis: form.basis as Terms["freeTimeBasis"],
      closedDates: split(form.closedDates),
      confirmedMissing: absent,
    };
    const result = auditInvoice(invoice, terms);
    return { invoice, result, letter: disputeLetter(invoice, result) };
  }, [form, tiers, absent]);

  async function onFile(file?: File) {
    if (!file) return;
    setBusy(true);
    setNote("");
    try {
      if (file.size > 10_000_000) throw new Error("The file is larger than 10 MB.");
      const text = await readPdf(file);
      if (text.trim().length < 20) throw new Error("This PDF is a scan with no text. Enter the details by hand.");
      const found = extractInvoice(text);
      const fields: Form = { ...found.fields };
      if (found.containers.length) fields.containers = found.containers.join(", ");
      // A new invoice replaces the old one, so nothing from the previous file is left behind.
      setForm({ ...EMPTY, ...fields });
      setAbsent([]);
      setCopied(false);
      setTiers(EMPTY_TIERS);
      const count = Object.keys(fields).length;
      setNote(
        `Read ${count} ${count === 1 ? "field" : "fields"} from ${file.name}. Check them against the invoice, then add the rates.` +
          (found.ambiguous.length ? ` Left blank because the date can be read two ways: ${found.ambiguous.join(", ")}.` : ""),
      );
    } catch (e) {
      const own = e instanceof Error && /^(The file|This PDF)/.test(e.message);
      setNote(own ? (e as Error).message : "This file could not be read as a PDF. Enter the details by hand.");
    } finally {
      setBusy(false);
    }
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(letter ?? "");
      setCopied(true);
    } catch {
      setNote("The browser blocked copying. Select the letter and copy it by hand.");
    }
  }

  const input = (key: string, label: string, type = "text", hint?: string) => (
    <Field label={label} hint={hint}>
      <input
        type={type}
        inputMode={type === "number" ? "decimal" : undefined}
        min={type === "number" ? 0 : undefined}
        step={type === "number" ? "any" : undefined}
        value={form[key] ?? ""}
        onChange={set(key)}
      />
    </Field>
  );
  const select = (key: string, label: string, options: [string, string][]) => (
    <Field label={label}>
      <select value={form[key]} onChange={set(key)}>
        {options.map(([v, t]) => (
          <option key={v} value={v}>
            {t}
          </option>
        ))}
      </select>
    </Field>
  );
  const found: [string, string][] = [["no", "Not checked"], ["yes", "Yes"]];

  return (
    <main>
      <header>
        <div className="brand">
          <a href="https://navo24.com" rel="noreferrer">
            <img src="/navo.svg" alt="Navo" width={100} height={22} />
          </a>
          <span>Demurrage Check</span>
        </div>
        <h1>Check a demurrage or detention invoice before you pay it</h1>
        <p>
          Recalculates the days and the amount, checks US invoices against the FMC billing rules, and drafts the dispute
          letter. Your invoice stays in this browser.
        </p>
        <div className="actions">
          <label className="button primary">
            {busy ? "Reading…" : "Open a PDF invoice"}
            <input
              className="sr"
              type="file"
              accept="application/pdf"
              disabled={busy}
              onChange={(e) => {
                void onFile(e.target.files?.[0]);
                e.target.value = "";
              }}
            />
          </label>
          <button
            type="button"
            onClick={() => {
              setForm(SAMPLE);
              setAbsent(SAMPLE_ABSENT);
              setCopied(false);
              setTiers(SAMPLE_TIERS);
              setNote("This is a made-up invoice. Change any value to see the result update.");
            }}
          >
            Try a sample
          </button>
          <button
            type="button"
            onClick={() => {
              setForm(EMPTY);
              setAbsent([]);
              setCopied(false);
              setTiers(EMPTY_TIERS);
              setNote("");
            }}
          >
            Clear
          </button>
        </div>
        <p role="status" className="note">
          {note}
        </p>
      </header>

      <div className="columns">
        <form onSubmit={(e) => e.preventDefault()}>
          <fieldset>
            <legend>Shipment</legend>
            {select("usTrade", "US shipment", [["yes", "Yes"], ["no", "No"]])}
            {select("direction", "Direction", [["import", "Import"], ["export", "Export"]])}
            {select("chargeType", "Charge", [
              ["demurrage", "Demurrage"],
              ["detention", "Detention"],
              ["combined", "Both"],
            ])}
            {input("billOfLading", "Bill of Lading")}
            <div className="wide">{input("containers", "Container numbers", "text", "Separate with commas")}</div>
            {form.direction === "import" && input("portOfDischarge", "Port of discharge")}
          </fieldset>

          <fieldset>
            <legend>Invoice</legend>
            {input("billingParty", "Issued by")}
            {input("invoiceNumber", "Invoice number")}
            {input("invoiceDate", "Invoice date", "date")}
            {input("dueDate", "Due date", "date")}
            {select("issuer", "Issuer type", [
              ["carrier", "Carrier or terminal"],
              ["nvocc", "NVOCC"],
            ])}
            {form.issuer === "nvocc" && input("upstreamInvoiceDate", "Date of the carrier's invoice", "date")}
            {input("totalDue", "Total due", "number")}
            {select("currency", "Currency", ["USD", "EUR", "GBP"].map((c) => [c, c]))}
          </fieldset>

          <fieldset>
            <legend>Free time and charges</legend>
            {input("freeDays", "Free days on the invoice", "number")}
            {input("freeStart", "Free time starts", "date")}
            {input("freeEnd", "Free time ends", "date")}
            {form.direction === "import"
              ? input("availabilityDate", "Container available", "date")
              : input("earliestReturnDate", "Earliest return date", "date")}
            {input("chargedFrom", "Charged from", "date")}
            {input("chargedTo", "Charged to", "date")}
          </fieldset>

          <fieldset>
            <legend>Daily rates per container</legend>
            <div className="wide">
              {tiers.map((row, i) => {
                const change = (key: keyof TierRow) => (e: { target: { value: string } }) =>
                  setTiers((all) => all.map((r, j) => (j === i ? { ...r, [key]: e.target.value } : r)));
                return (
                  <div className="tier" key={i}>
                    <Field label="From day">
                      <input type="number" min={1} value={row.from} onChange={change("from")} />
                    </Field>
                    <Field label="To day">
                      <input type="number" min={1} placeholder="onwards" value={row.to} onChange={change("to")} />
                    </Field>
                    <Field label="Rate">
                      <input type="number" min={0} step="any" value={row.rate} onChange={change("rate")} />
                    </Field>
                    <button
                      type="button"
                      aria-label={`Remove rate ${i + 1}`}
                      disabled={tiers.length === 1}
                      onClick={() => setTiers((all) => all.filter((_, j) => j !== i))}
                    >
                      ×
                    </button>
                  </div>
                );
              })}
              <small>Day 1 is the first day after free time.</small>
              <button type="button" onClick={() => setTiers((all) => [...all, { from: "", to: "", rate: "" }])}>
                Add a rate
              </button>
            </div>
          </fieldset>

          <fieldset>
            <legend>What you know</legend>
            {input("agreedFreeDays", "Free days in your contract", "number", "Leave blank if the same")}
            {select("basis", "Free days are counted in", [
              ["calendar", "Calendar days"],
              ["working", "Working days (Mon-Fri)"],
            ])}
            <div className="wide">
              {input("closedDates", "Days the terminal was closed", "text", "Like 2027-03-10, separate with commas")}
            </div>
          </fieldset>

          {form.usTrade === "yes" && (
            <fieldset>
              <legend>What the invoice states (US rules)</legend>
              {input("liabilityBasis", "Why you are liable")}
              {input("tariffRule", "Tariff rule or contract section")}
              {input("contact", "Dispute contact")}
              {input("disputeUrl", "Link to dispute instructions")}
              {input("disputeTimeframes", "Dispute time limits")}
              {select("certRules", "States the charges follow FMC rules", found)}
              {select("certFault", "States the issuer did not cause them", found)}
              {started && result.blankFields.length > 0 && (
                <div className="wide absent">
                  <strong>Still blank. Tick what is not on the invoice:</strong>
                  {result.blankFields.map((m) => (
                    <label key={m.citation}>
                      <input
                        type="checkbox"
                        checked={absent.includes(m.citation)}
                        onChange={(e) => {
                          const on = e.target.checked;
                          setCopied(false);
                          setAbsent((all) => (on ? [...all, m.citation] : all.filter((c) => c !== m.citation)));
                        }}
                      />
                      {m.label}
                    </label>
                  ))}
                </div>
              )}
            </fieldset>
          )}
        </form>

        <section className="result" aria-label="Result">
          {!started ? (
            <p className="empty">Open an invoice, try the sample, or fill in the form. The result appears here.</p>
          ) : (
            <>
              <dl>
                <Stat
                  label="Invoice total"
                  value={invoice.totalDue === undefined ? "Not entered" : money(invoice.totalDue, invoice.currency)}
                />
                <Stat
                  label="Recalculated"
                  value={
                    result.expectedTotal === undefined ? "Needs dates and rates" : money(result.expectedTotal, invoice.currency)
                  }
                />
                {result.overcharge ? <Stat strong label="Overcharged" value={money(result.overcharge, invoice.currency)} /> : null}
                {result.disputeBy && <Stat label="Dispute by" value={result.disputeBy} />}
              </dl>
              {result.disputeBy && (
                <small>
                  30 days from the invoice date, the shortest time US rules let a carrier set. The invoice may allow longer.
                </small>
              )}

              <h2>Findings</h2>
              {result.findings.length === 0 ? (
                <p>{result.recalculated ? "No problems found in what you entered." : "Add dates and rates to finish the check."}</p>
              ) : (
                <ul className="findings">
                  {result.findings.map((f) => (
                    <li key={f.code + f.title} className={f.severity}>
                      <span className="tag">{SEVERITY[f.severity]}</span>
                      <strong>{keepDates(f.title)}</strong>
                      <p>{keepDates(f.detail)}</p>
                      {f.citation && <small>{f.citation}</small>}
                    </li>
                  ))}
                </ul>
              )}

              {result.lines.length > 0 && (
                <details>
                  <summary>Day by day, per container</summary>
                  <table>
                    <thead>
                      <tr>
                        <th scope="col">Date</th>
                        <th scope="col">Day</th>
                        <th scope="col">Rate</th>
                      </tr>
                    </thead>
                    <tbody>
                      {result.lines.map((l) => (
                        <tr key={l.date}>
                          <td>
                            {l.date}
                            {l.closed && " (closed)"}
                          </td>
                          <td>{l.day}</td>
                          <td>{money(l.rate, invoice.currency)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </details>
              )}

              {letter && (
                <>
                  <h2>Dispute letter</h2>
                  <pre>{letter}</pre>
                  <button type="button" className="primary" onClick={() => void copy()}>
                    {copied ? "Copied" : "Copy the letter"}
                  </button>
                </>
              )}
            </>
          )}
        </section>
      </div>

      <footer>
        Based on{" "}
        <a href="https://www.ecfr.gov/current/title-46/chapter-IV/subchapter-B/part-541" rel="noreferrer">
          46 CFR Part 541
        </a>
        . This is a calculation aid, not legal advice. Read the letter before you send it.
      </footer>
    </main>
  );
}

// Keeps a date such as 2027-03-05 on one line.
const keepDates = (text: string): ReactNode[] =>
  text.split(/(\d{4}-\d{2}-\d{2})/).map((part, i) => (i % 2 ? <span className="date" key={i}>{part}</span> : part));

function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="field">
      <span>{label}</span>
      {children}
      {hint && <small>{hint}</small>}
    </label>
  );
}

function Stat({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className={strong ? "stat strong" : "stat"}>
      <dt>{label}</dt>
      <dd className={/\d/.test(value) ? undefined : "pending"}>{value}</dd>
    </div>
  );
}
