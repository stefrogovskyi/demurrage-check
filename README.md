# Demurrage Check

Check a demurrage or detention invoice before you pay it.

**Live app:** https://demurrage-check.amplify.app

When a container stays too long at a terminal, or comes back late, the importer or exporter gets a bill for every extra day. Checking that bill means counting free days, applying a tiered rate table and knowing which details the invoice must contain. Demurrage Check does that work and drafts the dispute letter.

Built for the AWS Amplify your Ideas Competition.

## What it does

1. Reads a text PDF invoice in the browser and fills in the fields it recognizes. You add the rates. You can also type everything or load the made-up sample.
2. Counts free time in calendar or working days, applies the rate tiers and compares the result with the billed amount.
3. For US shipments, checks the invoice against the FMC billing rules in 46 CFR Part 541: required contents (541.6) and the 30-day limit for issuing the invoice (541.7).
4. Checks container numbers against the ISO 6346 check digit.
5. Drafts a dispute letter, with the rule cited where one applies.

## Design choices

- **The invoice stays in the browser.** There is no upload, database or account. The Content Security Policy limits connections to the app's own origin.
- **Uncertain values stay blank.** A date such as 03/06/2027 can be read two ways, so the app asks you to enter it.
- **A blank field is not an accusation.** The letter says an item is missing only after you tick that it is not on the invoice.
- **Closed days are a separate request.** Days when the terminal was closed are listed as a waiver request and are not counted as an overcharge.

## Run it locally

Tested with Node.js 24.

```bash
npm ci
npm run dev
```

Open http://localhost:3000 and choose **Try a sample**.

```bash
npm test           # unit tests
npm run typecheck
npm run build
```

## Deploy to AWS Amplify

You need an AWS account, configured credentials and an AWS CLI version that includes the `amplifygen3` commands.

```bash
aws amplifygen3 app list   # confirms that your credentials work
aws amplifygen3 create     # creates the app and its IAM roles, first time only
aws amplifygen3 deploy     # deploys to preview and prints the URL
```

The app name and build settings are in `amplify.jsonc`. Change `name` if you already have an app called `demurrage-check`.

## Project layout

| Path | Purpose |
| --- | --- |
| `app/page.tsx` | Form, results and letter |
| `lib/extract.ts` | Turns invoice text into form values |
| `lib/audit.ts` | Day count, recalculation, rule checks and letter text |
| `tests/` | Unit tests for both modules |
| `next.config.ts` | Security headers |

`lib/audit.ts` and `lib/extract.ts` have no network calls or storage, so you can reuse them outside this app.

## Limits

- Scanned PDFs have no text to read. Enter those values by hand.
- PDF files can be up to 10 MB. Only the first 10 pages are read.
- Rate tables are not read from the PDF. Enter the rates by hand.
- The legal checks cover US shipments only. The recalculation works for any country.
- Working days skip Saturdays, Sundays and the closed dates you enter. Public holidays are not built in.
- This is a checking tool, not legal advice. Read the letter before you send it.

## License

The code is MIT. See [LICENSE](LICENSE). The licence does not cover the Navo name or logo (`public/navo.svg`, `app/icon.svg`).

The live app uses the Ranade and Switzer typefaces from [Fontshare](https://www.fontshare.com). Their licence does not allow redistribution, so the files are not in this repository. Without them the app falls back to the system font. To use them, download both and put `Ranade-Variable.woff2` and `Switzer-Variable.woff2` in `public/fonts/`.
