---
name: new-invoice
description: Create, revise or rebuild an invoice (GST tax invoice, or a plain invoice for someone not registered under GST) in the familiar Indian accounting-software layout, from the company or from another configured issuer such as a partner or consultant. Auto-numbers, works out CGST + SGST or IGST, writes the amount in words, adds bank details, and builds HTML (print / Save as PDF) and PDF. Use whenever the user wants a bill, invoice or tax invoice.
---

# Make an invoice

Requires a finished setup (`company/config.json`). If it is missing, run the `setup-letterhead` skill first.
Commands follow the same rules as the `new-letter` skill (in plugin mode: `node "${CLAUDE_PLUGIN_ROOT}/dist/letterhead.mjs" --new-invoice ...`
and `... --invoice <file>`).

## Issuers (who the bill is from)
Issuer profiles live in `company/config.json` → `issuers` (private; never in the engine repo). The key `company` inherits name,
address, GSTIN, email and phone from `company`; any field can be overridden. Other keys are people or firms that bill in their
own name. Set the default with `"invoice": { "defaultIssuer": "company" }`.

```json
"issuers": {
  "company": { "numbering": "INV/{FY}/{NNN}", "bank": { "bank": "...", "account": "...", "branch": "...", "ifsc": "..." } },
  "consultant": {
    "name": "Full Name", "address": "Line 1\nCity PIN", "state": "Maharashtra", "pan": "...", "gstin": "",
    "email": "", "phone": "", "numbering": "FN/{FYS}/{NN}", "signatory": "consultant",
    "bank": { "holder": "Full Name", "bank": "...", "account": "...", "ifsc": "...", "type": "Savings A/c", "upi": "..." }
  }
}
```
Other optional issuer fields: `stateCode` (default: from the GSTIN), `gstRate` (default 18), `logo` (`true` = company logo, or a path),
`signature` (or `signatory` → key in `signatories`), `signLabel`, `invoiceTitle`, `declaration`, `footer`, `bank.swift`, `bank.showSwift`.

**Collecting issuer details.** Ask in one message for whatever is missing: legal name as it should appear, address, state,
PAN, GSTIN (or "not registered"), email/phone (optional), bank (holder, bank, account, IFSC, branch, account type, UPI),
the numbering style (show the tokens below), and whether a signature image may be used. Never invent any of it.
Tell the user plainly: someone **not registered under GST must not charge GST**. Their bill is a plain "Invoice" with no tax lines,
and the build does this automatically when the issuer has no GSTIN. Say it is general guidance to confirm with their CA.

## Numbering
`numbering` tokens: `{N}` counter, `{NN}`/`{NNN}` zero-padded, `{FY}` 2026-27, `{FYS}` 26-27, `{YYYY}`, `{YY}`, `{MON}` Nov, `{MM}` 11.
The counter is per issuer and per financial year, and restarts when the text around it changes (e.g. `B2b/{MON}/{N}` gives
B2b/Nov/1, B2b/Nov/2, then B2b/Dec/1). GST invoice numbers must be unique in the FY and at most 16 characters; the build warns otherwise.
If the user already issued invoices elsewhere this year, ask for the last number so the series continues (create the earlier
invoice files, or start the first new one by hand with the next number).

## Flow
1. **Understand.** Need: issuer (default from config), buyer (name, address, GSTIN/PAN or "unregistered", state), items
   (description, HSN/SAC, amount, or qty + rate + unit; GST rate if not 18%), date (default today). Ask once for what's missing.
2. **Scaffold:** `npm run new-invoice -- <short-slug> --issuer <key> [--date YYYY-MM-DD]`. Creates `company/invoices/<date>-<slug>.yml`
   with the next number. Never type numbers by hand unless continuing a series from elsewhere.
3. **Fill the YAML** (buyer, consignee `same` or a block, items, optional `fields` such as `buyers_order_no`, `payment_terms`,
   `notes`). Quote values with a colon. `place_of_supply` only if it differs from the buyer's state.
4. **Signing:** `sign: false` by default (space for a hand signature). `sign: true` only when the user asks; `seal: true` only for
   the company issuer (the seal belongs to the company).
5. **Build:** `npm run invoice -- company/invoices/<file>.yml --open`. It prints the number, total, the tax type (CGST + SGST
   when the buyer is in the issuer's state, IGST otherwise) and the page count, and warns about anything doubtful. Fix every `!`.
6. **Check it:** render the PDF as a viewer shows it (macOS: `sips --resampleWidth 1400 file.pdf -s format png --out x.png`),
   check the numbers add up, and tell the user the path: `company/generated/invoices/<name>.html` (+ `.pdf`, and the list in
   `company/generated/invoices/index.html`).
7. **Approval:** when the user says it is final, `npm run approve -- <name>` copies it into `company/approved/invoices/`.
   An approved invoice is never edited: corrections need a credit/debit note or a new invoice (say so; `--force` only if they insist).
8. Offer to commit inside `company/` (its own private repo). Only when asked.

## Rules
- **Never invent** GSTINs, PANs, bank details, amounts, rates or HSN/SAC codes. If unsure of a code, ask or leave `[HSN]` and say so.
- Bank details and PAN are sensitive: they stay in `company/` only. Never copy them into the engine, examples or a public repo.
- The tax maths: CGST and SGST are each half the GST rate on the taxable value; IGST is the full rate. Totals are rounded to the
  rupee with a Round Off line unless `round_off: false`.
- Everything about tax law is general guidance; the user should confirm with their CA.
