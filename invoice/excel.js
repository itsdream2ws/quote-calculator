// One invoice as a plain Excel file: the invoice's details once at the top, a row for each item, then the totals. An .xlsx file is a zip of a few small text files,
// written here directly, so no library is needed.
const COLUMNS = [['Item', 42], ['Notes', 42], ['Quantity', 13], ['Price', 14], ['Discount %', 11], ['Discount', 14], ['Amount', 14]];
const xml = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])).replace(/[\u0000-\u0008\u000B-\u001F\uFFFE\uFFFF]/g, '');
const day = (iso) => /^\d{4}-\d{2}-\d{2}$/.test(iso || '') ? { n: Date.parse(iso) / 864e5 + 25569, s: 3 } : ''; // Excel counts days from 1900
const cash = (n, s = 2) => ({ n: Number(n) || 0, s });

// Text stays text, even if it starts with "=", so nothing typed on an invoice can run as a formula.
function cell(v, at) {
  if (v === '' || v == null) return '';
  return typeof v === 'object' ? '<c r="' + at + '" s="' + v.s + '"' + (v.t == null ? '><v>' + v.n + '</v>' : ' t="inlineStr"><is><t xml:space="preserve">' + xml(v.t) + '</t></is>') + '</c>'
    : cell({ t: v, s: 4 }, at);
}

const TOP_ROWS = 4; // stay in view while scrolling
export function excelRows(v) {
  const d = v.data, bold = (t) => ({ t, s: 1 }), total = (name, n, s = 5) => [bold(name), '', '', '', '', '', cash(n, s)];
  const unit = d.currency === 'INR' ? '₹' : d.currency;
  const top = [['Invoice number', v.invoice_number], ['Client', v.client_name], ['Invoice date', day(d.date)], ['Due date', day(d.dueDate)]].filter(([, value]) => value);
  return [top.map(([name]) => bold(name)), top.map(([, value]) => value), [], // TOP_ROWS counts these and the headings
    COLUMNS.map(([name]) => bold(/^(Price|Discount|Amount)$/.test(name) ? name + ' (' + unit + ')' : name)),
    ...d.items.map((l) => [l.description, l.note, { n: Number(l.qty), s: 0 }, cash(l.unitPrice), l.discountPercent ? { n: l.discountPercent, s: 0 } : '', l.discount ? cash(l.discount) : '', cash(l.amount)]),
    ...(d.discount || d.tax ? [total('Subtotal', d.subtotal)] : []), ...(d.discount ? [total('Discount on the whole invoice', -d.discount, 6)] : []),
    ...(d.tax ? [total((d.taxLabel || 'GST') + ' ' + d.taxRate + '%', d.tax)] : []), total('Total', d.total)];
}

export function makeExcel(v) {
  const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n', main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main', rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships', pack = 'http://schemas.openxmlformats.org/package/2006/';
  const font = (b) => '<font>' + b + '<sz val="11"/><name val="Calibri"/></font>', xf = (num, f, more = '') => '<xf numFmtId="' + num + '" fontId="' + f + '" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1" applyAlignment="1"><alignment vertical="top"' + more + '/></xf>';
  const lakh = v.data.currency === 'INR' ? '[&gt;=10000000]##\\,##\\,##\\,##0.00;[&gt;=100000]##\\,##\\,##0.00;#,##0.00' : '#,##0.00';
  const rows = excelRows(v).map((r, y) => '<row r="' + (y + 1) + '">' + r.map((c, x) => cell(c, String.fromCharCode(65 + x) + (y + 1))).join('') + '</row>').join('');
  const files = {
    '[Content_Types].xml': '<Types xmlns="' + pack + 'content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>' +
      [['workbook', 'sheet.main'], ['worksheets/sheet1', 'worksheet'], ['styles', 'styles']].map(([p, t]) => '<Override PartName="/xl/' + p + '.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.' + t + '+xml"/>').join('') + '</Types>',
    '_rels/.rels': '<Relationships xmlns="' + pack + 'relationships"><Relationship Id="rId1" Type="' + rel + '/officeDocument" Target="xl/workbook.xml"/></Relationships>',
    'xl/workbook.xml': '<workbook xmlns="' + main + '" xmlns:r="' + rel + '"><sheets><sheet name="Invoice" sheetId="1" r:id="rId1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships xmlns="' + pack + 'relationships"><Relationship Id="rId1" Type="' + rel + '/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="' + rel + '/styles" Target="styles.xml"/></Relationships>',
    // Styles by number: 0 plain, 1 bold, 2 money, 3 date, 4 text, 5 bold money, 6 bold money below zero (the lakh format would drop its minus sign)
    'xl/styles.xml': '<styleSheet xmlns="' + main + '"><numFmts count="2"><numFmt numFmtId="164" formatCode="' + lakh + '"/><numFmt numFmtId="165" formatCode="dd\\ mmm\\ yyyy"/></numFmts><fonts count="2">' + font('') + font('<b/>') + '</fonts>' +
      '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
      '<cellXfs count="7">' + xf(0, 0) + xf(0, 1) + xf(164, 0) + xf(165, 0, ' horizontal="left"') + xf(0, 0, ' wrapText="1"') + xf(164, 1) + xf(4, 1) + '</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>',
    'xl/worksheets/sheet1.xml': '<worksheet xmlns="' + main + '"><sheetViews><sheetView workbookViewId="0"><pane ySplit="' + TOP_ROWS + '" topLeftCell="A' + (TOP_ROWS + 1) + '" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>' + COLUMNS.map(([, w], i) => '<col min="' + (i + 1) + '" max="' + (i + 1) + '" width="' + w + '" customWidth="1"/>').join('') + '</cols><sheetData>' + rows + '</sheetData></worksheet>',
  };
  return zip(Object.entries(files).map(([name, text]) => [name, head + text]));
}

function crc32(b) { let c = -1; for (const x of b) { c ^= x; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (c & 1 ? 0xEDB88320 : 0); } return (c ^ -1) >>> 0; }
function zip(files) { // stored as they are, not compressed: an invoice is only a few kilobytes
  const utf8 = new TextEncoder(), out = [], index = []; let at = 0;
  const nums = (...list) => { const b = new DataView(new ArrayBuffer(list.reduce((s, [size]) => s + size, 0))); let i = 0; for (const [size, n] of list) { if (size === 2) b.setUint16(i, n, true); else b.setUint32(i, n, true); i += size; } return new Uint8Array(b.buffer); };
  for (const [name, text] of files) {
    const n = utf8.encode(name), b = utf8.encode(text), about = [[2, 20], [2, 0x800], [2, 0], [2, 0], [2, 0x21], [4, crc32(b)], [4, b.length], [4, b.length], [2, n.length], [2, 0]];
    out.push(nums([4, 0x04034b50], ...about), n, b);
    index.push(nums([4, 0x02014b50], [2, 20], ...about, [2, 0], [2, 0], [2, 0], [4, 0], [4, at]), n);
    at += 30 + n.length + b.length;
  }
  const size = index.reduce((s, b) => s + b.length, 0);
  return new Blob([...out, ...index, nums([4, 0x06054b50], [2, 0], [2, 0], [2, files.length], [2, files.length], [4, size], [4, at], [2, 0])], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}
