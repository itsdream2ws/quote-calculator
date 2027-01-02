// One invoice as an Excel file with two sheets: one that prints like the PDF and can be added to (excel-page.js), and a plain list with the
// invoice's details once at the top, a row for each item, then the totals. An .xlsx file is a zip of a few small text files,
// written here directly, so no library is needed.
import { invoicePage, WIDTHS } from './excel-page.js?v=43';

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

// Collects fonts, fills, borders and formats. Gives each combination a number, which is what a cell refers to.
function styleBook(currency) {
  const fonts = [], fills = ['<fill><patternFill patternType="none"/></fill>', '<fill><patternFill patternType="gray125"/></fill>'], borders = ['<border><left/><right/><top/><bottom/><diagonal/></border>'], formats = [], xfs = [];
  const add = (list, x) => { const i = list.indexOf(x); return i < 0 ? list.push(x) - 1 : i; }, rgb = (c) => '<color rgb="FF' + c.slice(1) + '"/>';
  const font = (b, more = '<sz val="11"/><name val="Calibri"/>') => add(fonts, '<font>' + (b ? '<b/>' : '') + more + '</font>');
  const format = (code) => !code || code === 'General' ? 0 : 164 + add(formats, xml(code));
  const xf = (num, f, align = '', fill = 0, border = 0) => add(xfs, '<xf numFmtId="' + num + '" fontId="' + f + '" fillId="' + fill + '" borderId="' + border + '" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment' + align + '/></xf>');
  // The list's styles by number: 0 plain, 1 bold, 2 money, 3 date, 4 text, 5 bold money, 6 bold money below zero (the lakh format would drop its minus sign)
  const top = ' vertical="top"', lakh = format(currency === 'INR' ? '[>=10000000]##\\,##\\,##\\,##0.00;[>=100000]##\\,##\\,##0.00;#,##0.00' : '#,##0.00');
  xf(0, font(0), top); xf(0, font(1), top); xf(lakh, font(0), top); xf(format('dd\\ mmm\\ yyyy'), font(0), ' horizontal="left"' + top); xf(0, font(0), top + ' wrapText="1"'); xf(lakh, font(1), top); xf(4, font(1), top);
  // The printed page's styles: sizes in pixels, as in the PDF.
  const page = (o) => {
    const side = (name, c, thick) => c ? '<' + name + ' style="' + (thick ? 'medium' : 'thin') + '">' + rgb(c) + '</' + name + '>' : '<' + name + '/>';
    const border = o.bottom ? add(borders, '<border><left/><right/><top/>' + side('bottom', o.bottom, o.thick) + '<diagonal/></border>') : 0;
    return xf(format(o.num), font(o.bold, '<sz val="' + (o.size || 14) * 0.75 + '"/>' + rgb(o.color || '#000000') + '<name val="Arial"/><family val="2"/>'),
      ' horizontal="' + (o.h || 'left') + '" vertical="' + (o.v || 'center') + '"' + (o.indent ? ' indent="1"' : '') + (o.shrink ? ' shrinkToFit="1"' : '') + (o.wrap ? ' wrapText="1"' : ''), o.fill ? add(fills, '<fill><patternFill patternType="solid"><fgColor rgb="FF' + o.fill.slice(1) + '"/><bgColor indexed="64"/></patternFill></fill>') : 0, border);
  };
  const group = (name, list) => '<' + name + ' count="' + list.length + '">' + list.join('') + '</' + name + '>';
  return { page, text: () => group('numFmts', formats.map((f, i) => '<numFmt numFmtId="' + (164 + i) + '" formatCode="' + f + '"/>')) + group('fonts', fonts) + group('fills', fills) + group('borders', borders) +
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' + group('cellXfs', xfs) + '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>' + group('dxfs', DXFS) };
}

// The table's look goes by what is in a row, so that a new row gets it by itself: light grey for every second item, a line under each item
// and a darker one under the last. Each look has everything in it, because not every program combines several that apply to one cell.
const sideLine = (name, c) => c ? '<' + name + ' style="thin"><color rgb="FF' + c + '"/></' + name + '>' : '';
const LOOKS = []; // [columns, condition, number of the look]
const DXFS = ['A', 'B', 'D'].flatMap((col) => ['last', 'item', 'filled'].flatMap((when) => [1, 0].map((grey) => {
  LOOKS.push([col, when, grey]);
  return '<dxf>' + (grey ? '<fill><patternFill patternType="solid"><fgColor rgb="FFF4F5F4"/><bgColor rgb="FFF4F5F4"/></patternFill></fill>' : '') + '<border>' + sideLine('left', col === 'A' && 'C9CFCE') + sideLine('right', col === 'D' && 'C9CFCE') + sideLine('bottom', { last: 'C9CFCE', item: 'ECEEED' }[when]) + '</border></dxf>';
})));
function tableLook(from, to) {
  const next = from + 1, when = { last: '$A' + next + '&$C' + next + '=""', item: '$C' + next + '<>""', filled: 'TRUE' };
  return ['A', 'B', 'D'].map((col) => '<conditionalFormatting sqref="' + col + from + ':' + (col === 'B' ? 'C' : col) + to + '">' + LOOKS.map(([c, w, grey], i) => c !== col ? '' : '<cfRule type="expression" dxfId="' + i + '" priority="' + (i + 1) + '" stopIfTrue="1"><formula>' +
    xml('AND($A' + from + '&$C' + from + '<>"",' + when[w] + (grey ? ',ISEVEN(COUNT($C$' + from + ':$C' + from + '))' : '') + ')') + '</formula></cfRule>').join('') + '</conditionalFormatting>').join('');
}

const inkOf = (o, name = 'rFont') => (o.bold ? '<b/>' : '') + '<sz val="' + Math.round((o.size || 14) * 1.5) / 2 + '"/><color rgb="FF' + (o.color || '#000000').slice(1) + '"/><' + name + ' val="Arial"/><family val="2"/>'; // sizes in pixels, as in the PDF

// The sheet that prints like the PDF: A4, small header from page 2, page numbers, and the table's headings on every page if the items take more than one.
function pageXml(v, { rows, breaks, logo, joined, head, end }) {
  const at = (x, y) => String.fromCharCode(65 + x) + y, mark = (s, max) => xml(String(s).replace(/\s+/g, ' ').slice(0, max).replace(/&/g, '&&')), small = '&amp;9&amp;&quot;Arial,Regular&quot;', grey = small + '&amp;KC9CFCE' + '_'.repeat(100);
  const merges = joined.map(([x, y, x2, y2]) => at(x, y) + ':' + at(x2, y2)).concat(rows.flatMap((r, i) => r.cells.filter((c) => c[3] > c[0]).map((c) => at(c[0], i + 1) + ':' + at(c[3], i + 1))));
  const data = rows.map((r, i) => '<row r="' + (i + 1) + '" ht="' + r.h * 0.75 + '" customHeight="1">' + r.cells.map(([x, value, s, to]) => Array.from({ length: (to ? Math.abs(to) : x) - x + 1 }, (_, k) => {
    const c = '<c r="' + at(x + k, i + 1) + '" s="' + s + '"';
    return value === '' ? c + '/>' : typeof value === 'number' ? c + '><v>' + value + '</v></c>' : value.f ? c + (value.v === '' ? ' t="str"' : '') + '><f>' + xml(value.f) + '</f><v>' + value.v + '</v></c>' : value.rich ? c + ' t="inlineStr"><is>' + value.rich.map(([t, look]) => '<r><rPr>' + inkOf(look) + '</rPr><t xml:space="preserve">' + xml(t) + '</t></r>').join('') + '</is></c>' : cell({ t: value, s }, at(x, i + 1));
  }).join('')).join('') + '</row>').join('');
  const foot = '&amp;C' + grey + '&#10; &amp;R' + small + '&#10;Page &amp;P of &amp;N';
  return '<sheetViews><sheetView showGridLines="0" tabSelected="1" workbookViewId="0"/></sheetViews><sheetFormatPr defaultRowHeight="15"/><cols>' + WIDTHS.map((w, i) => '<col min="' + (i + 1) + '" max="' + (i + 1) + '" width="' + (w / 7).toFixed(4) + '" customWidth="1"/>').join('') + '</cols><sheetData>' + data + '</sheetData>' +
    '<mergeCells count="' + merges.length + '">' + merges.map((m) => '<mergeCell ref="' + m + '"/>').join('') + '</mergeCells>' + tableLook(head + 1, end) + '<printOptions horizontalCentered="1"/><pageMargins left="0.5" right="0.5" top="0.55" bottom="0.8" header="0.25" footer="0.36"/><pageSetup paperSize="9" orientation="portrait"/>' +
    '<headerFooter differentFirst="1"><oddHeader>&amp;L' + small + mark(v.data.company.name, 30) + '&amp;C' + '&#10;' + grey + '&amp;R' + small + mark(v.invoice_number, 30) + '</oddHeader><oddFooter>' + foot + '</oddFooter><firstFooter>' + foot + '</firstFooter></headerFooter>' +
    (breaks.length ? '<rowBreaks count="' + breaks.length + '" manualBreakCount="' + breaks.length + '">' + breaks.map((n) => '<brk id="' + n + '" max="16383" man="1"/>').join('') + '</rowBreaks>' : '') +
    '<ignoredErrors><ignoredError sqref="D' + (head + 1) + ':D' + end + '" formula="1" calculatedColumn="1"/></ignoredErrors>' + (logo ? '<drawing r:id="rId2"/>' : '') + '<tableParts count="1"><tablePart r:id="rId1"/></tableParts>';
}

export function makeExcel(v, opts = {}) {
  const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n', main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main', rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships', pack = 'http://schemas.openxmlformats.org/package/2006/', art = 'http://schemas.openxmlformats.org/drawingml/2006/';
  const styles = styleBook(v.data.currency), page = invoicePage(v, opts, styles.page), { logo } = page, type = 'application/vnd.openxmlformats-officedocument.';
  const rows = excelRows(v).map((r, y) => '<row r="' + (y + 1) + '">' + r.map((c, x) => cell(c, String.fromCharCode(65 + x) + (y + 1))).join('') + '</row>').join('');
  const sheet = (x) => '<worksheet xmlns="' + main + '" xmlns:r="' + rel + '">' + x + '</worksheet>';
  const links = (...list) => '<Relationships xmlns="' + pack + 'relationships">' + list.map(([kind, target], i) => '<Relationship Id="rId' + (i + 1) + '" Type="' + rel + '/' + kind + '" Target="' + target + '"/>').join('') + '</Relationships>';
  const files = {
    '[Content_Types].xml': '<Types xmlns="' + pack + 'content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>' + (logo ? '<Default Extension="' + logo.type + '" ContentType="image/' + logo.type + '"/><Override PartName="/xl/drawings/drawing1.xml" ContentType="' + type + 'drawing+xml"/>' : '') +
      [['tables/table1', 'table'], ['sharedStrings', 'sharedStrings'], ['workbook', 'sheet.main'], ['worksheets/sheet1', 'worksheet'], ['worksheets/sheet2', 'worksheet'], ['styles', 'styles']].map(([p, t]) => '<Override PartName="/xl/' + p + '.xml" ContentType="' + type + 'spreadsheetml.' + t + '+xml"/>').join('') + '</Types>',
    '_rels/.rels': links(['officeDocument', 'xl/workbook.xml']),
    'xl/workbook.xml': '<workbook xmlns="' + main + '" xmlns:r="' + rel + '"><sheets><sheet name="Invoice" sheetId="1" r:id="rId1"/><sheet name="Item list" sheetId="2" r:id="rId2"/></sheets><definedNames><definedName name="_xlnm.Print_Area" localSheetId="0">Invoice!$A$1:$D$' + page.rows.length + '</definedName><definedName name="_xlnm.Print_Titles" localSheetId="0">Invoice!$' + (page.head - 1) + ':$' + (page.head - (page.repeat ? 0 : 1)) + '</definedName></definedNames></workbook>',
    'xl/_rels/workbook.xml.rels': links(['worksheet', 'worksheets/sheet1.xml'], ['worksheet', 'worksheets/sheet2.xml'], ['styles', 'styles.xml'], ['sharedStrings', 'sharedStrings.xml']),
    'xl/styles.xml': '<styleSheet xmlns="' + main + '">' + styles.text() + '</styleSheet>',
    'xl/worksheets/sheet1.xml': sheet(pageXml(v, page)),
    'xl/worksheets/sheet2.xml': sheet('<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr><sheetViews><sheetView workbookViewId="0"><pane ySplit="' + TOP_ROWS + '" topLeftCell="A' + (TOP_ROWS + 1) + '" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>' + COLUMNS.map(([, w], i) => '<col min="' + (i + 1) + '" max="' + (i + 1) + '" width="' + w + '" customWidth="1"/>').join('') + '</cols><sheetData>' + rows + '</sheetData><pageMargins left="0.4" right="0.4" top="0.6" bottom="0.6" header="0.3" footer="0.3"/><pageSetup paperSize="9" orientation="landscape" fitToHeight="0"/>'),
    'xl/tables/table1.xml': '<table xmlns="' + main + '" id="1" name="Items" displayName="Items" ref="A' + page.head + ':D' + page.end + '" totalsRowShown="0"><tableColumns count="4"><tableColumn id="1" name="Description"/><tableColumn id="2" name="Qty"/><tableColumn id="3" name="Price"/><tableColumn id="4" name="Amount"><calculatedColumnFormula>' + xml(page.newRow) + '</calculatedColumnFormula></tableColumn></tableColumns></table>',
    'xl/worksheets/_rels/sheet1.xml.rels': links(['table', '../tables/table1.xml'], ...(logo ? [['drawing', '../drawings/drawing1.xml']] : [])),
    ...(logo && {
      'xl/drawings/_rels/drawing1.xml.rels': links(['image', '../media/logo.' + logo.type]), ['xl/media/logo.' + logo.type]: logo.bytes,
      'xl/drawings/drawing1.xml': '<xdr:wsDr xmlns:xdr="' + art + 'spreadsheetDrawing" xmlns:a="' + art + 'main"><xdr:oneCellAnchor><xdr:from><xdr:col>0</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>0</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from><xdr:ext cx="' + logo.w * 9525 + '" cy="' + logo.h * 9525 + '"/>' +
        '<xdr:pic><xdr:nvPicPr><xdr:cNvPr id="2" name="Logo" descr="Logo"/><xdr:cNvPicPr><a:picLocks noChangeAspect="1"/></xdr:cNvPicPr></xdr:nvPicPr><xdr:blipFill><a:blip xmlns:r="' + rel + '" r:embed="rId1"/><a:stretch><a:fillRect/></a:stretch></xdr:blipFill><xdr:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="' + logo.w * 9525 + '" cy="' + logo.h * 9525 + '"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></xdr:spPr></xdr:pic><xdr:clientData/></xdr:oneCellAnchor></xdr:wsDr>',
    }),
  };
  const texts = []; // a table's headings have to be in the workbook's shared list of texts
  for (const n of [1, 2]) files['xl/worksheets/sheet' + n + '.xml'] = files['xl/worksheets/sheet' + n + '.xml'].replace(/ t="inlineStr"><is>(.*?)<\/is>/gs, (_, t) => ' t="s"><v>' + (texts.push(t) - 1) + '</v>');
  files['xl/sharedStrings.xml'] = '<sst xmlns="' + main + '" count="' + texts.length + '" uniqueCount="' + texts.length + '">' + texts.map((t) => '<si>' + t + '</si>').join('') + '</sst>';
  return zip(Object.entries(files).map(([name, x]) => [name, typeof x === 'string' ? head + x : x]));
}

function crc32(b) { let c = -1; for (const x of b) { c ^= x; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (c & 1 ? 0xEDB88320 : 0); } return (c ^ -1) >>> 0; }
function zip(files) { // stored as they are, not compressed: an invoice is only a few kilobytes
  const utf8 = new TextEncoder(), out = [], index = []; let at = 0;
  const nums = (...list) => { const b = new DataView(new ArrayBuffer(list.reduce((s, [size]) => s + size, 0))); let i = 0; for (const [size, n] of list) { if (size === 2) b.setUint16(i, n, true); else b.setUint32(i, n, true); i += size; } return new Uint8Array(b.buffer); };
  for (const [name, text] of files) {
    const n = utf8.encode(name), b = typeof text === 'string' ? utf8.encode(text) : text, about = [[2, 20], [2, 0x800], [2, 0], [2, 0], [2, 0x21], [4, crc32(b)], [4, b.length], [4, b.length], [2, n.length], [2, 0]];
    out.push(nums([4, 0x04034b50], ...about), n, b);
    index.push(nums([4, 0x02014b50], [2, 20], ...about, [2, 0], [2, 0], [2, 0], [4, 0], [4, at]), n);
    at += 30 + n.length + b.length;
  }
  const size = index.reduce((s, b) => s + b.length, 0);
  return new Blob([...out, ...index, nums([4, 0x06054b50], [2, 0], [2, 0], [2, files.length], [2, files.length], [4, size], [4, at], [2, 0])], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}
