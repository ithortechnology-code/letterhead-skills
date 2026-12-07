// Invoices (GST tax invoice in the familiar Indian accounting-software layout). Company-agnostic.
// Source: company/invoices/<date>-<slug>.yml   Output: company/generated/invoices/<name>.html (+ .pdf)
// Issuer profiles (who the bill is FROM, with bank details) live in company/config.json → "issuers".
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';

// GST state codes (first two digits of a GSTIN).
const STATES = {
  '01': 'Jammu and Kashmir', '02': 'Himachal Pradesh', '03': 'Punjab', '04': 'Chandigarh', '05': 'Uttarakhand', '06': 'Haryana',
  '07': 'Delhi', '08': 'Rajasthan', '09': 'Uttar Pradesh', '10': 'Bihar', '11': 'Sikkim', '12': 'Arunachal Pradesh', '13': 'Nagaland',
  '14': 'Manipur', '15': 'Mizoram', '16': 'Tripura', '17': 'Meghalaya', '18': 'Assam', '19': 'West Bengal', '20': 'Jharkhand',
  '21': 'Odisha', '22': 'Chhattisgarh', '23': 'Madhya Pradesh', '24': 'Gujarat', '26': 'Dadra and Nagar Haveli and Daman and Diu',
  '27': 'Maharashtra', '29': 'Karnataka', '30': 'Goa', '31': 'Lakshadweep', '32': 'Kerala', '33': 'Tamil Nadu', '34': 'Puducherry',
  '35': 'Andaman and Nicobar Islands', '36': 'Telangana', '37': 'Andhra Pradesh', '38': 'Ladakh', '97': 'Other Territory', '99': 'Centre Jurisdiction',
};
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const GSTIN_RE = /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

const round2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;
const money = (n) => Number(n).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

// Indian numbering in words: 59000 → "Fifty Nine Thousand", 1234567.5 → "Twelve Lakh Thirty Four Thousand ... and Fifty Paise".
const ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
function under100(n) { return n < 20 ? ONES[n] : `${TENS[Math.floor(n / 10)]}${n % 10 ? ` ${ONES[n % 10]}` : ''}`; }
function under1000(n) { return [n >= 100 ? `${ONES[Math.floor(n / 100)]} Hundred` : '', under100(n % 100)].filter(Boolean).join(' '); }
function intWords(n) {
  if (n === 0) return 'Zero';
  const parts = [];
  const crore = Math.floor(n / 1e7); n %= 1e7;
  const lakh = Math.floor(n / 1e5); n %= 1e5;
  const thousand = Math.floor(n / 1e3); n %= 1e3;
  if (crore) parts.push(`${intWords(crore)} Crore`);
  if (lakh) parts.push(`${under100(lakh)} Lakh`);
  if (thousand) parts.push(`${under100(thousand)} Thousand`);
  if (n) parts.push(under1000(n));
  return parts.join(' ');
}
export function amountInWords(amount, currency = 'INR') {
  const paise = Math.round(round2(amount) * 100) % 100;
  const rupees = Math.floor(round2(amount));
  return `${currency} ${intWords(rupees)}${paise ? ` and ${under100(paise)} Paise` : ''} Only`;
}

export function makeInvoices(ctx) {
  const { getConfig, COMPANY, OUT, APPROVED, esc, nl2br, assetUri, blendCls, fontFaces, sealSvg, findChrome, toPdf, openFile, rel, CSS_DIR, financialYear } = ctx;
  const INVOICES = path.join(COMPANY, 'invoices');
  const INV_OUT = path.join(OUT, 'invoices');
  const INV_APPROVED = path.join(APPROVED, 'invoices');

  const read = (file) => YAML.parse(fs.readFileSync(file, 'utf8')) || {};
  const toDate = (d) => { const x = d ? new Date(d) : new Date(); return Number.isNaN(x.getTime()) ? new Date() : x; };
  const tallyDate = (d) => { const x = toDate(d); return `${String(x.getDate()).padStart(2, '0')}-${MONTHS[x.getMonth()]}-${String(x.getFullYear()).slice(2)}`; };

  // ---- issuers ----
  // "company" (or any issuer with "from": "company") inherits name/address/GSTIN/email/phone from config.company.
  function issuers() {
    const config = getConfig();
    const c = config.company || {};
    const base = { name: c.name, address: c.address, gstin: c.registrations?.GSTIN, email: c.email, phone: c.phone, signatory: 'default' };
    const list = config.issuers && Object.keys(config.issuers).length ? config.issuers : { company: {} };
    return Object.fromEntries(Object.entries(list).map(([k, v]) => [k, k === 'company' || v.from === 'company' ? { ...base, ...v } : { ...v }]));
  }
  function defaultIssuerKey() { const all = issuers(); const d = getConfig().invoice?.defaultIssuer; return d && all[d] ? d : Object.keys(all)[0]; }
  function getIssuer(key) {
    const all = issuers();
    const k = key || defaultIssuerKey();
    if (!all[k]) throw new Error(`Unknown issuer "${k}". Configured issuers: ${Object.keys(all).join(', ')} (company/config.json → "issuers")`);
    const iss = { key: k, ...all[k] };
    iss.gstin = iss.gstin ? String(iss.gstin).toUpperCase().trim() : '';
    iss.stateCode = String(iss.stateCode || (iss.gstin ? iss.gstin.slice(0, 2) : '') || '');
    iss.state = iss.state || STATES[iss.stateCode] || '';
    return iss;
  }

  // ---- numbering ----
  // Pattern tokens: {N} counter, {NN}/{NNN} zero-padded counter, {FY} 2026-27, {FYS} 26-27, {YYYY}, {YY}, {MON} Nov, {MM} 11.
  // The counter restarts whenever the text around it changes (e.g. a new month with {MON}) and every financial year.
  function pattern(iss) { return iss.numbering || getConfig().invoice?.numbering || 'INV/{FY}/{NNN}'; }
  function fill(pat, d, nText) {
    const x = toDate(d); const fy = financialYear(x);
    return pat.replace(/\{FY\}/g, fy).replace(/\{FYS\}/g, fy.slice(2)).replace(/\{YYYY\}/g, String(x.getFullYear())).replace(/\{YY\}/g, String(x.getFullYear()).slice(2))
      .replace(/\{MON\}/g, MONTHS[x.getMonth()]).replace(/\{MM\}/g, String(x.getMonth() + 1).padStart(2, '0')).replace(/\{(N+)\}/g, (m, ns) => (nText === undefined ? m : String(nText).padStart(ns.length === 1 ? 0 : ns.length, '0')));
  }
  function counterOf(iss, d, number) {
    const pat = fill(pattern(iss), d);
    const m = pat.match(/\{N+\}/);
    if (!m) return null;
    const pre = pat.slice(0, m.index), post = pat.slice(m.index + m[0].length);
    const s = String(number || '');
    if (!s.startsWith(pre) || !s.endsWith(post)) return null;
    const mid = s.slice(pre.length, s.length - post.length);
    return /^\d+$/.test(mid) ? +mid : null;
  }
  function invoiceFiles() { return fs.existsSync(INVOICES) ? fs.readdirSync(INVOICES).filter((f) => /\.ya?ml$/i.test(f)).map((f) => path.join(INVOICES, f)) : []; }
  function nextNumber(iss, d) {
    const fy = financialYear(toDate(d));
    let max = 0;
    for (const f of invoiceFiles()) {
      const inv = read(f);
      if ((inv.issuer || defaultIssuerKey()) !== iss.key || financialYear(toDate(inv.date)) !== fy) continue;
      const n = counterOf(iss, d, inv.number);
      if (n) max = Math.max(max, n);
    }
    return fill(pattern(iss), d, max + 1);
  }

  function scaffold(slug, issuerKey, dateArg) {
    const iss = getIssuer(issuerKey);
    const date = dateArg ? toDate(dateArg).toISOString().slice(0, 10) : new Date().toISOString().slice(0, 10);
    const file = path.join(INVOICES, `${date}-${String(slug).replace(/[^a-z0-9-]+/gi, '-').toLowerCase()}.yml`);
    if (fs.existsSync(file)) throw new Error(`${rel(file)} already exists`);
    fs.mkdirSync(INVOICES, { recursive: true });
    const number = nextNumber(iss, date);
    fs.writeFileSync(file, `# Invoice source. Edit, then build: npm run invoice -- ${path.relative(path.dirname(COMPANY), file)} --open
issuer: ${iss.key}            # who the bill is from (company/config.json → issuers)
number: ${JSON.stringify(number)}     # auto; keep unique within the financial year
date: ${date}
buyer:                    # Bill to
  name: Buyer Name
  address: |
    Address line
    City
  gstin: ""               # blank for an unregistered buyer
  pan: ""
  state: ""               # filled from the GSTIN when blank
consignee: same           # Ship to: "same" as buyer, or a block like buyer
# place_of_supply: "23"   # state code or name; default = buyer's state. Same state as issuer = CGST + SGST, else IGST
items:
  - description: Professional Services
    hsn: "9983"
    amount: 0             # taxable value; or give qty + rate (+ unit)
    # qty: 1
    # rate: 0
    # unit: Nos
    # gst: 18             # % for this item; default from the issuer (gstRate) or 18
# fields:                 # optional header boxes, shown as in the usual tax-invoice layout
#   buyers_order_no: ""
#   order_date: ""
#   payment_terms: ""
#   delivery_note: ""
#   dispatch_doc_no: ""
#   dispatched_through: ""
#   destination: ""
#   terms_of_delivery: ""
# notes: ""               # extra line under the bank details, e.g. period of service
round_off: true           # round the total to the nearest rupee (shows a Round Off line)
sign: false               # true = place the signatory's signature image
seal: false               # true = company round seal (company issuers only)
`);
    console.log(`✓ created ${rel(file)}  (${number}, from ${iss.name})`);
    return file;
  }

  // ---- totals ----
  function compute(inv, iss) {
    const registered = !!iss.gstin && inv.gst !== false;
    const buyer = inv.buyer || {};
    const bg = String(buyer.gstin || '').toUpperCase().trim();
    let pos = inv.place_of_supply != null ? String(inv.place_of_supply) : '';
    if (pos && !/^\d+$/.test(pos)) pos = Object.keys(STATES).find((k) => STATES[k].toLowerCase() === pos.toLowerCase()) || '';
    pos = pos ? pos.padStart(2, '0') : String(buyer.stateCode || (bg ? bg.slice(0, 2) : '') || '') || (Object.keys(STATES).find((k) => STATES[k].toLowerCase() === String(buyer.state || '').toLowerCase()) || '');
    const assumed = !pos;
    if (!pos) pos = iss.stateCode;
    const inter = registered && pos && iss.stateCode && pos !== iss.stateCode;
    const defRate = inv.gst_rate ?? iss.gstRate ?? 18;
    const items = (inv.items || []).map((it, i) => {
      const qty = it.qty != null ? Number(it.qty) : null;
      const rate = it.rate != null ? Number(it.rate) : null;
      const amount = round2(it.amount != null ? Number(it.amount) : (qty ?? 0) * (rate ?? 0));
      return { sl: i + 1, ...it, qty, rate, amount, gst: registered ? Number(it.gst ?? defRate) : 0 };
    });
    const taxable = round2(items.reduce((s, it) => s + it.amount, 0));
    const hsn = new Map();
    for (const it of items) {
      const key = `${it.hsn || ''}|${it.gst}`;
      const row = hsn.get(key) || { hsn: it.hsn || '', rate: it.gst, taxable: 0 };
      row.taxable = round2(row.taxable + it.amount);
      hsn.set(key, row);
    }
    const hsnRows = [...hsn.values()].map((r) => inter
      ? { ...r, igst: round2(r.taxable * r.rate / 100) }
      : { ...r, cgst: round2(r.taxable * r.rate / 200), sgst: round2(r.taxable * r.rate / 200) });
    const sum = (k) => round2(hsnRows.reduce((s, r) => s + (r[k] || 0), 0));
    const tax = inter ? { igst: sum('igst') } : { cgst: sum('cgst'), sgst: sum('sgst') };
    const totalTax = round2((tax.igst || 0) + (tax.cgst || 0) + (tax.sgst || 0));
    const gross = round2(taxable + totalTax);
    const total = inv.round_off === false ? gross : Math.round(gross);
    return { registered, inter, pos, assumed, items, taxable, hsnRows, tax, totalTax, roundOff: round2(total - gross), total };
  }

  // ---- render ----
  const CSS = `
@page { size: 210mm 297mm; margin: 10mm 12mm; }
:root{--pw:210mm;--ph:297mm;--mt:10mm;--mb:10mm;--ml:12mm;--mr:12mm;}
*{box-sizing:border-box}
body{margin:0;font:9pt/1.25 Carlito, Calibri, Arial, sans-serif;color:#000;-webkit-print-color-adjust:exact;print-color-adjust:exact}
@media screen{.sheet{padding:var(--mt) var(--mr) var(--mb) var(--ml)!important}}
.inv-title{text-align:center;font-weight:700;font-size:13pt;margin:0 0 1mm}
.inv{width:calc(100% - 1mm);border-collapse:collapse;border:1px solid #000;table-layout:fixed}
.inv td,.inv th{border:1px solid #000;padding:1mm 1.5mm;vertical-align:top;text-align:left;font-weight:400}
.lbl{font-size:8pt}
.party b.nm{font-size:10.5pt}
.party .kv{display:grid;grid-template-columns:22mm 1fr;column-gap:1mm}
.logo{height:12mm;max-width:28mm;object-fit:contain;float:right;margin-left:2mm}
.meta td{height:7.5mm}
.meta .v{font-weight:700}
.items th{text-align:center;font-size:8.5pt}
.items td{border-top:0;border-bottom:0}
.items tr.last td{border-bottom:1px solid #000}
.items .num{text-align:right;white-space:nowrap}
.items .desc{font-weight:700;padding-left:6mm}
.items .tax{text-align:right;font-weight:700;font-style:italic}
.items tr.tot td{border-top:1px solid #000;font-weight:700}
.items tr.tot .big{font-size:11.5pt}
.items tr.fill td{height:var(--fill,40mm)}
.words td{border-top:0}
.hsn th{text-align:center;font-size:8pt;padding:.5mm 1mm}
.hsn td{text-align:right;padding:.5mm 1mm;font-size:8.5pt}
.hsn td:first-child{text-align:left}
.hsn tr.tot td{font-weight:700}
.bank .kv{display:grid;grid-template-columns:30mm 1fr}
.bank b{font-weight:700}
.signrow td{height:22mm;position:relative}
.for{text-align:right;font-weight:700}
.auth{position:absolute;right:1.5mm;bottom:1mm}
.sigimg{position:absolute;right:6mm;bottom:5mm;max-height:15mm;max-width:45mm;object-fit:contain}
.sealimg{position:absolute;right:58mm;bottom:1.5mm;width:18mm;height:18mm}
.sealimg svg{width:100%;height:100%}
.blend{mix-blend-mode:multiply}
.foot{text-align:center;font-size:8.5pt;margin-top:1.5mm}
.items tr, .hsn tr, .bank, .signrow{break-inside:avoid}
`;

  function partyHtml(label, p) {
    if (!p) return '';
    const gstin = String(p.gstin || '').toUpperCase();
    const code = String(p.stateCode || (gstin ? gstin.slice(0, 2) : '') || '');
    const state = p.state || STATES[code] || '';
    const kv = [['GSTIN/UIN', gstin], ['PAN/IT No', p.pan], ['State Name', state ? `${state}${code ? `, Code : ${code}` : ''}` : ''], ['Contact', p.contact], ['E-Mail', p.email]]
      .filter(([, v]) => v).map(([k, v]) => `<span>${esc(k)}</span><span>: ${esc(v)}</span>`).join('');
    return `<div class="lbl">${esc(label)}</div><b class="nm">${esc(p.name || '')}</b><div>${nl2br(p.address || '')}</div>${kv ? `<div class="kv">${kv}</div>` : ''}`;
  }

  function renderHtml(inv, iss, pdfName) {
    const config = getConfig();
    const t = compute(inv, iss);
    const f = inv.fields || {};
    const hasQty = t.items.some((it) => it.qty != null);
    const title = inv.title || iss.invoiceTitle || (t.registered ? 'Tax Invoice' : 'Invoice');
    const logo = iss.logo ? assetUri(iss.logo === true ? config.logo : iss.logo) : null;
    const isCompany = iss.key === 'company' || iss.from === 'company' || iss.type === 'company';
    const consignee = !inv.consignee || inv.consignee === 'same' ? inv.buyer : inv.consignee;
    const person = { ...(config.signatories?.[iss.signatory || 'default'] || {}) };
    let sig = '';
    if (inv.sign) {
      const u = assetUri(iss.signature || person.signature);
      if (u) sig = `<img class="sigimg${blendCls(u)}" src="${u}" alt="">`; else console.warn('  ! sign: true but no signature image found for this issuer');
    }
    let seal = '';
    if (inv.seal) {
      if (iss.key === 'company' || iss.from === 'company') seal = `<div class="sealimg">${sealSvg({ topText: config.company.name, ...config.seal })}</div>`;
      else console.warn('  ! seal: true is only for the company issuer (the seal belongs to the company); skipped');
    }

    const issuerKv = [['GSTIN/UIN', iss.gstin], ['PAN/IT No', iss.pan], ['State Name', iss.state ? `${iss.state}${iss.stateCode ? `, Code : ${iss.stateCode}` : ''}` : ''], ['E-Mail', iss.email], ['Phone', iss.phone]]
      .filter(([, v]) => v).map(([k, v]) => `<div>${esc(k)}: ${esc(v)}</div>`).join('');
    const box = (label, value) => `<td><div class="lbl">${esc(label)}</div><div class="v">${esc(value || '')}</div></td>`;

    // item rows: each item, then tax lines (right-aligned, like accounting software), then Round Off
    const cols = hasQty ? 7 : 4;
    const itemRows = t.items.map((it) => `<tr><td class="num" style="text-align:center">${it.sl}</td><td class="desc">${esc(it.description || '')}${it.details ? `<div style="font-weight:400;font-style:italic">${nl2br(it.details)}</div>` : ''}</td><td>${esc(it.hsn || '')}</td>${hasQty ? `<td class="num">${it.qty != null ? `${esc(it.qty)} ${esc(it.unit || '')}` : ''}</td><td class="num">${it.rate != null ? money(it.rate) : ''}</td><td>${esc(it.unit || '')}</td>` : ''}<td class="num"><b>${money(it.amount)}</b></td></tr>`).join('');
    const taxLine = (label, amt) => `<tr><td></td><td class="tax">${esc(label)}</td><td></td>${hasQty ? '<td></td><td></td><td></td>' : ''}<td class="num"><b>${money(amt)}</b></td></tr>`;
    const taxRows = !t.registered ? '' : t.inter ? taxLine('IGST', t.tax.igst) : taxLine('CGST', t.tax.cgst) + taxLine('SGST', t.tax.sgst);
    const roundRow = t.roundOff ? taxLine('Round Off', t.roundOff) : '';
    const fillH = Math.max(6, 48 - (t.items.length * 7 + (t.inter ? 1 : 2) * 5));
    const fillRow = `<tr class="fill" style="--fill:${fillH}mm"><td></td><td></td><td></td>${hasQty ? '<td></td><td></td><td></td>' : ''}<td></td></tr>`;
    const colgroup = hasQty
      ? '<col style="width:8mm"><col><col style="width:18mm"><col style="width:20mm"><col style="width:20mm"><col style="width:12mm"><col style="width:28mm">'
      : '<col style="width:8mm"><col><col style="width:22mm"><col style="width:30mm">';

    const hsnHead = t.inter
      ? '<tr><th rowspan="2">HSN/SAC</th><th rowspan="2">Taxable Value</th><th colspan="2">IGST</th><th rowspan="2">Total Tax Amount</th></tr><tr><th>Rate</th><th>Amount</th></tr>'
      : '<tr><th rowspan="2">HSN/SAC</th><th rowspan="2">Taxable Value</th><th colspan="2">CGST</th><th colspan="2">SGST/UTGST</th><th rowspan="2">Total Tax Amount</th></tr><tr><th>Rate</th><th>Amount</th><th>Rate</th><th>Amount</th></tr>';
    const hsnBody = t.hsnRows.map((r) => t.inter
      ? `<tr><td>${esc(r.hsn)}</td><td>${money(r.taxable)}</td><td>${r.rate}%</td><td>${money(r.igst)}</td><td>${money(r.igst)}</td></tr>`
      : `<tr><td>${esc(r.hsn)}</td><td>${money(r.taxable)}</td><td>${r.rate / 2}%</td><td>${money(r.cgst)}</td><td>${r.rate / 2}%</td><td>${money(r.sgst)}</td><td>${money(r.cgst + r.sgst)}</td></tr>`).join('');
    const hsnTot = t.inter
      ? `<tr class="tot"><td style="text-align:right">Total</td><td>${money(t.taxable)}</td><td></td><td>${money(t.tax.igst)}</td><td>${money(t.totalTax)}</td></tr>`
      : `<tr class="tot"><td style="text-align:right">Total</td><td>${money(t.taxable)}</td><td></td><td>${money(t.tax.cgst)}</td><td></td><td>${money(t.tax.sgst)}</td><td>${money(t.totalTax)}</td></tr>`;

    const b = iss.bank || {};
    const bankKv = [["A/c Holder's Name", b.holder || iss.name], ['Bank Name', b.bank], ['A/c No.', b.account], ['A/c Type', b.type], ['Branch & IFS Code', [b.branch, b.ifsc].filter(Boolean).join(' & ')], ['SWIFT Code', b.swift], ['UPI ID', b.upi]]
      .filter(([k, v]) => v || k === 'SWIFT Code' && b.showSwift).map(([k, v]) => `<span>${esc(k)}</span><span>: <b>${esc(v || '')}</b></span>`).join('');
    const hasBank = b.bank || b.account;

    const docTitle = `${inv.number || 'Invoice'} - ${inv.buyer?.name || ''}`.replace(/[\\/:*?"<>|]+/g, '-');
    const screenCss = fs.readFileSync(path.join(CSS_DIR, 'screen.css'), 'utf8');
    return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(docTitle)}</title>
<style>${fontFaces()}\n${screenCss}\n${CSS}</style></head>
<body>
  <div class="toolbar">
    <div class="tb-title">${esc(title)} ${esc(inv.number || '')} · ${esc(inv.buyer?.name || '')}</div>
    <div class="tb-tip">Print settings: Paper size A4, Margins Default, Scale 100%, Headers and footers OFF.</div>
    ${pdfName ? `<a class="btn" href="${esc(pdfName)}" download>Download PDF</a>` : ''}
    <button type="button" onclick="window.print()">Print / Save as PDF</button>
  </div>
  <div class="sheet">
  <div class="inv-title">${esc(title)}</div>
  <table class="inv"><colgroup><col style="width:52%"><col style="width:24%"><col style="width:24%"></colgroup>
    <tr>
      <td rowspan="5" class="party">${logo ? `<img class="logo" src="${logo}" alt="">` : ''}<b class="nm">${esc(iss.name || '')}</b><div>${nl2br(iss.address || '')}</div>${issuerKv}</td>
      ${box('Invoice No.', inv.number)}${box('Dated', tallyDate(inv.date))}
    </tr>
    <tr class="meta">${box('Delivery Note', f.delivery_note)}${box('Mode/Terms of Payment', f.payment_terms)}</tr>
    <tr class="meta">${box("Buyer's Order No.", f.buyers_order_no)}${box('Dated', f.order_date)}</tr>
    <tr class="meta">${box('Dispatch Doc No.', f.dispatch_doc_no)}${box('Delivery Note Date', f.delivery_note_date)}</tr>
    <tr class="meta">${box('Dispatched through', f.dispatched_through)}${box('Destination', f.destination)}</tr>
    <tr>
      <td class="party">${partyHtml('Consignee (Ship to)', consignee)}</td>
      <td colspan="2" rowspan="2"><div class="lbl">Terms of Delivery</div><div>${nl2br(f.terms_of_delivery || '')}</div></td>
    </tr>
    <tr><td class="party">${partyHtml('Buyer (Bill to)', inv.buyer)}</td></tr>
  </table>
  <table class="inv items" style="border-top:0"><colgroup>${colgroup}</colgroup>
    <tr><th>Sl<br>No.</th><th>Particulars</th><th>HSN/SAC</th>${hasQty ? '<th>Quantity</th><th>Rate</th><th>per</th>' : ''}<th>Amount</th></tr>
    ${itemRows}${taxRows}${roundRow}${fillRow}
    <tr class="tot"><td></td><td style="text-align:right">Total</td><td></td>${hasQty ? '<td></td><td></td><td></td>' : ''}<td class="num big">₹ ${money(t.total)}</td></tr>
  </table>
  <table class="inv words" style="border-top:0"><tr><td><div style="display:flex;justify-content:space-between"><span class="lbl">Amount Chargeable (in words)</span><i>E. &amp; O.E</i></div><b style="font-size:10.5pt">${esc(amountInWords(t.total))}</b></td></tr></table>
  ${t.registered ? `<table class="inv hsn" style="border-top:0">${hsnHead}${hsnBody}${hsnTot}</table>` : ''}
  <table class="inv bank" style="border-top:0"><tr><td>
    ${t.registered ? `<div>Tax Amount (in words) : <b>${esc(amountInWords(t.totalTax))}</b></div>` : ''}
    ${hasBank ? `<div>${esc(iss.bankLabel || (iss.key === 'company' || iss.from === 'company' ? "Company's Bank Details" : 'Bank Details'))}</div><div class="kv">${bankKv}</div>` : ''}
    ${inv.notes ? `<div style="margin-top:1mm">${nl2br(inv.notes)}</div>` : ''}
    ${iss.declaration || inv.declaration ? `<div style="margin-top:1mm"><u>Declaration</u><br>${nl2br(inv.declaration || iss.declaration)}</div>` : ''}
  </td></tr></table>
  <table class="inv" style="border-top:0"><colgroup><col style="width:45%"><col></colgroup><tr class="signrow">
    <td><span class="lbl">Customer's Seal and Signature</span></td>
    <td><div class="for">${isCompany ? `for ${esc(iss.name || '')}` : esc(iss.name || '')}</div>${seal}${sig}<div class="auth">${esc(iss.signLabel || (isCompany ? 'Authorised Signatory' : 'Signature'))}</div></td>
  </tr></table>
  <div class="foot">${esc(iss.footer || 'This is a Computer Generated Invoice')}</div>
  </div>
</body></html>`;
  }

  function check(inv, iss, file) {
    const warn = (m) => console.warn(`  ! ${m}`);
    const t = compute(inv, iss);
    if (!inv.number) warn('no invoice number');
    else if (String(inv.number).length > 16) warn(`invoice number "${inv.number}" is over 16 characters (GST rules allow at most 16)`);
    if (!iss.gstin) warn(`issuer "${iss.key}" has no GSTIN, so this is an "Invoice" without GST. A person not registered under GST must not charge GST.`);
    else if (!GSTIN_RE.test(iss.gstin)) warn(`issuer GSTIN "${iss.gstin}" does not look valid`);
    const bg = String(inv.buyer?.gstin || '').toUpperCase();
    if (bg && !GSTIN_RE.test(bg)) warn(`buyer GSTIN "${bg}" does not look valid`);
    if (t.registered && t.assumed) warn('buyer state unknown (no GSTIN, state or place_of_supply): assumed same state as the issuer (CGST + SGST)');
    if (!(inv.items || []).length) warn('no items');
    if (t.items.some((it) => !it.amount)) warn('an item has a zero amount');
    if (!iss.bank?.account) warn(`issuer "${iss.key}" has no bank details (company/config.json → issuers.${iss.key}.bank)`);
    const blob = JSON.stringify({ inv, iss });
    if (/\[[^\]\n]{2,40}\]/.test(blob) || /Buyer Name|Address line/.test(blob)) warn('placeholder text is still present ([...] or the template text)');
    // duplicate numbers for the same issuer in the same FY
    const fy = financialYear(toDate(inv.date));
    for (const other of invoiceFiles()) {
      if (path.resolve(other) === path.resolve(file)) continue;
      const o = read(other);
      if ((o.issuer || defaultIssuerKey()) === iss.key && String(o.number) === String(inv.number) && financialYear(toDate(o.date)) === fy) warn(`number ${inv.number} is also used by ${path.basename(other)}`);
    }
    return t;
  }

  function build(file, { open = false, pdf = true } = {}) {
    const inv = read(file);
    const iss = getIssuer(inv.issuer);
    const name = path.basename(file).replace(/\.ya?ml$/i, '');
    fs.mkdirSync(INV_OUT, { recursive: true });
    const htmlFile = path.join(INV_OUT, `${name}.html`);
    const pdfFile = path.join(INV_OUT, `${name}.pdf`);
    const chrome = pdf ? findChrome() : null;
    const t = check(inv, iss, file);
    fs.writeFileSync(htmlFile, renderHtml(inv, iss, chrome ? `${name}.pdf` : null));
    console.log(`✓ ${rel(htmlFile)}  (${inv.number}, ₹ ${money(t.total)}${t.registered ? `, ${t.inter ? 'IGST' : 'CGST + SGST'}` : ', no GST'})`);
    if (chrome) {
      toPdf(chrome, htmlFile, pdfFile);
      const counts = [...fs.readFileSync(pdfFile).toString('latin1').matchAll(/\/Type\s*\/Pages[^>]*?\/Count\s+(\d+)/g)].map((m) => +m[1]);
      const pages = counts.length ? Math.max(...counts) : null;
      console.log(`✓ ${rel(pdfFile)}${pages ? ` (${pages} page${pages === 1 ? '' : 's'})` : ''}`);
    } else if (pdf) console.log('  (no Chrome/Edge found, so no PDF copy was made. Open the HTML and use the Print button.)');
    buildIndex();
    if (open) openFile(htmlFile);
  }

  function rows(dir, onlyApproved) {
    return invoiceFiles().map((f) => {
      const inv = read(f); const name = path.basename(f).replace(/\.ya?ml$/i, '');
      let total = ''; let from = inv.issuer || '';
      try { const iss = getIssuer(inv.issuer); from = iss.name; total = money(compute(inv, iss).total); } catch { /* shown blank */ }
      return { name, number: inv.number || '', date: inv.date ? String(inv.date).slice(0, 10) : '', from, to: inv.buyer?.name || '', total,
        html: fs.existsSync(path.join(dir, `${name}.html`)), pdf: fs.existsSync(path.join(dir, `${name}.pdf`)), approved: fs.existsSync(path.join(INV_APPROVED, `${name}.yml`)) };
    }).filter((r) => (onlyApproved ? r.approved : true)).sort((a, b) => (b.date + b.number).localeCompare(a.date + a.number));
  }
  function writeIdx(dir, title, list, showStatus) {
    fs.mkdirSync(dir, { recursive: true });
    const link = (ok, href, label) => (ok ? `<a href="${esc(href)}">${label}</a>` : '');
    fs.writeFileSync(path.join(dir, 'index.html'), `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(title)}</title>
<style>body{font:15px/1.5 -apple-system,'Segoe UI',Roboto,sans-serif;margin:0;background:#f4f5f7;color:#1f2328} main{max-width:1100px;margin:0 auto;padding:32px 20px} h1{font-size:20px} table{width:100%;border-collapse:collapse;background:#fff;border:1px solid #dde1e7} th,td{text-align:left;padding:9px 12px;border-bottom:1px solid #eceef2} th{background:#fafbfc;font-size:12px;text-transform:uppercase;color:#5b6472} td.r{text-align:right} a{color:#0b5fff;text-decoration:none;margin-right:10px} .ok{color:#137333;font-weight:600} .draft{color:#8a6d00}</style></head><body><main>
<h1>${esc(title)}</h1><table><thead><tr><th>Number</th><th>Date</th><th>From</th><th>To</th><th>Total (₹)</th>${showStatus ? '<th>Status</th>' : ''}<th>Open</th></tr></thead><tbody>
${list.map((r) => `<tr><td>${esc(r.number)}</td><td>${esc(r.date)}</td><td>${esc(r.from)}</td><td>${esc(r.to)}</td><td class="r">${esc(r.total)}</td>${showStatus ? `<td>${r.approved ? '<span class="ok">Approved</span>' : '<span class="draft">Draft</span>'}</td>` : ''}<td>${link(r.html, `${r.name}.html`, 'View / Print')}${link(r.pdf, `${r.name}.pdf`, 'PDF')}</td></tr>`).join('') || '<tr><td colspan="7">No invoices yet.</td></tr>'}
</tbody></table></main></body></html>`);
  }
  function buildIndex() {
    writeIdx(INV_OUT, 'Generated invoices', rows(INV_OUT, false), true);
    if (fs.existsSync(INV_APPROVED)) writeIdx(INV_APPROVED, 'Approved invoices', rows(INV_APPROVED, true), false);
  }

  function has(base) { return ['yml', 'yaml'].some((e) => fs.existsSync(path.join(INVOICES, `${base}.${e}`))); }
  function approve(base, force) {
    const src = ['yml', 'yaml'].map((e) => path.join(INVOICES, `${base}.${e}`)).find((p) => fs.existsSync(p));
    const inv = read(src);
    if (/\[[^\]\n]{2,40}\]|Buyer Name|Address line/.test(JSON.stringify(inv))) throw new Error('This invoice still has placeholder text. Fill it in before approving.');
    if (!force && fs.existsSync(path.join(INV_APPROVED, `${base}.yml`))) throw new Error(`${base} is already approved. Approved invoices are final: issue a credit note or a new invoice for changes (or add --force to replace it).`);
    build(src, { pdf: true });
    fs.mkdirSync(INV_APPROVED, { recursive: true });
    fs.copyFileSync(src, path.join(INV_APPROVED, `${base}.yml`));
    for (const ext of ['html', 'pdf']) {
      const from = path.join(INV_OUT, `${base}.${ext}`);
      if (fs.existsSync(from)) fs.copyFileSync(from, path.join(INV_APPROVED, `${base}.${ext}`));
    }
    buildIndex();
    console.log(`✓ approved: ${rel(path.join(INV_APPROVED, base))}.pdf`);
  }

  function doctor(ok, warn, bad) {
    let all;
    try { all = issuers(); } catch (e) { bad(`issuers: ${e.message}`); return; }
    for (const k of Object.keys(all)) {
      let iss; try { iss = getIssuer(k); } catch (e) { bad(e.message); continue; }
      const parts = [iss.gstin ? 'GSTIN' : 'no GSTIN (invoices without GST)', iss.bank?.account ? 'bank details' : 'no bank details'];
      if (iss.gstin && !GSTIN_RE.test(iss.gstin)) warn(`issuer "${k}": GSTIN "${iss.gstin}" does not look valid`);
      if (/\[[^\]\n]{2,40}\]/.test(JSON.stringify(iss))) warn(`issuer "${k}" still has [placeholders] to fill in`);
      ok(`invoice issuer "${k}": ${iss.name || '(no name)'} · ${parts.join(' · ')} · numbering ${pattern(iss)}`);
    }
  }

  return { scaffold, build, approve, has, buildIndex, doctor, files: invoiceFiles, INVOICES };
}
