// One invoice as an Excel file, with one sheet that prints like the PDF and can be added to (excel-page.js). An .xlsx file is a zip of a few
// small text files, written here directly, so no library is needed.
import { invoicePage } from './excel-page.js?v=46';

const xml = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])).replace(/[\u0000-\u0008\u000B-\u001F\uFFFE\uFFFF]/g, '');
// Collects fonts, fills, borders and formats. Gives each combination a number, which is what a cell refers to.
function styleBook() {
  const fonts = [], fills = ['<fill><patternFill patternType="none"/></fill>', '<fill><patternFill patternType="gray125"/></fill>'], borders = ['<border><left/><right/><top/><bottom/><diagonal/></border>'], formats = [], xfs = [];
  const add = (list, x) => { const i = list.indexOf(x); return i < 0 ? list.push(x) - 1 : i; }, rgb = (c) => '<color rgb="FF' + c.slice(1) + '"/>';
  const font = (b, more) => add(fonts, '<font>' + (b ? '<b/>' : '') + more + '</font>');
  const format = (code) => !code || code === 'General' ? 0 : 164 + add(formats, xml(code));
  const xf = (num, f, align = '', fill = 0, border = 0) => add(xfs, '<xf numFmtId="' + num + '" fontId="' + f + '" fillId="' + fill + '" borderId="' + border + '" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment' + align + '/></xf>');
  // The workbook's own font comes first. Column widths are counted in its digits, and one of these is 6 points wide on both Windows and a Mac.
  xf(0, font(0, '<sz val="10.5"/><color rgb="FF000000"/><name val="Arial"/><family val="2"/>'));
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
const LOOKS = []; // [first, middle or last column, condition, second item or not]
const DXFS = [0, 1, 2].flatMap((col) => ['last', 'item', 'filled'].flatMap((when) => [1, 0].map((grey) => {
  LOOKS.push([col, when, grey]);
  return '<dxf>' + (grey ? '<fill><patternFill patternType="solid"><fgColor rgb="FFF4F5F4"/><bgColor rgb="FFF4F5F4"/></patternFill></fill>' : '') + '<border>' + sideLine('left', col === 0 && 'C9CFCE') + sideLine('right', col === 2 && 'C9CFCE') + sideLine('bottom', { last: 'C9CFCE', item: 'ECEEED' }[when]) + '</border></dxf>';
})));
function tableLook(parts, price, end) { // parts: the table's rows on each page
  const from = parts[0][0], next = from + 1, P = '$' + price, when = { last: '$A' + next + '&' + P + next + '=""', item: P + next + '<>""', filled: 'TRUE' }, name = (x) => String.fromCharCode(65 + x);
  return [[0, 0], [1, end - 1], [end, end]].map(([a, b], col) => '<conditionalFormatting sqref="' + parts.map(([y, y2]) => name(a) + y + ':' + name(b) + y2).join(' ') + '">' + LOOKS.map(([c, w, grey], i) => c !== col ? '' : '<cfRule type="expression" dxfId="' + i + '" priority="' + (i + 1) + '" stopIfTrue="1"><formula>' +
    xml('AND($A' + from + '&' + P + from + '<>"",' + when[w] + (grey ? ',ISEVEN(COUNT(' + P + '$' + from + ':' + P + from + '))' : '') + ')') + '</formula></cfRule>').join('') + '</conditionalFormatting>').join('');
}

// The sheet: A4, with the PDF's footer and page breaks.
function pageXml(v, { rows, breaks, logo, joined, parts, widths, price, last }) {
  const at = (x, y) => String.fromCharCode(65 + x) + y, font = '&9&"Arial,Regular"', line = '&7&"Arial,Regular"&KC9CFCE' + '_'.repeat(133), far = '\u00a0'.repeat(7); // the page's margins are narrower than the PDF's, in case a printer or an older Excel draws the columns wider
  const merges = joined.filter(([x, y, x2, y2]) => x !== x2 || y !== y2).map(([x, y, x2, y2]) => at(x, y) + ':' + at(x2, y2)).concat(rows.flatMap((r, i) => r.cells.filter((c) => c[1] > c[0] && !c.apart && !joined.some((j) => j[0] === c[0] && j[1] === i + 1)).map((c) => at(c[0], i + 1) + ':' + at(c[1], i + 1))));
  // A text of several lines. Under the last one comes a small empty line, for the space below it.
  const lines = ({ t, end }) => '<r><rPr><sz val="9.75"/><color rgb="FF555555"/><rFont val="Arial"/><family val="2"/></rPr><t xml:space="preserve">' + xml(t) + (end ? '\n' : '') + '</t></r>' + (end ? '<r><rPr><sz val="6"/><rFont val="Arial"/><family val="2"/></rPr><t xml:space="preserve">\u00a0</t></r>' : '');
  const data = rows.map((r, i) => '<row r="' + (i + 1) + '" ht="' + r.pt + '" customHeight="1"' + (r.fold ? ' hidden="1" outlineLevel="' + r.fold + '"' : '') + (r.folds ? ' collapsed="1"' : '') + '>' + [...r.cells].sort((a, b) => a[0] - b[0]).map(([x, to, value, s]) => Array.from({ length: to - x + 1 }, (_, k) => {
    const c = '<c r="' + at(x + k, i + 1) + '" s="' + s + '"';
    return k || value === '' ? c + '/>' : typeof value === 'number' ? c + '><v>' + value + '</v></c>' : value.f ? c + (value.v === '' ? ' t="str"' : '') + '><f>' + xml(value.f) + '</f><v>' + value.v + '</v></c>' : value.t ? c + ' t="inlineStr"><is>' + lines(value) + '</is></c>' : c + ' t="inlineStr"><is><t xml:space="preserve">' + xml(value) + '</t></is></c>';
  }).join('')).join('') + '</row>').join('');
  const mail = (s) => xml(s).replace(/\n/g, '&#10;'), foot = mail('&C' + line + '\n&3\u00a0\n&9\u00a0&R' + font + '&7\u00a0\n&3\u00a0\n&9Page &P of &N' + far);
  return '<sheetPr><outlinePr summaryBelow="0"/></sheetPr><sheetViews><sheetView showGridLines="0" tabSelected="1" workbookViewId="0"/></sheetViews><sheetFormatPr defaultRowHeight="15" outlineLevelRow="7"/><cols>' + widths.map((w, i) => '<col min="' + (i + 1) + '" max="' + (i + 1) + '" width="' + w / 8 + '" customWidth="1"/>').join('') + '</cols><sheetData>' + data + '</sheetData>' +
    '<mergeCells count="' + merges.length + '">' + merges.map((m) => '<mergeCell ref="' + m + '"/>').join('') + '</mergeCells>' + tableLook(parts, price, last) + '<printOptions horizontalCentered="1"/><pageMargins left="0.3" right="0.3" top="0.3125" bottom="0.63" header="0.2" footer="0.33"/><pageSetup paperSize="9" scale="100" orientation="portrait"/>' +
    '<headerFooter><oddFooter>' + foot + '</oddFooter></headerFooter>' +
    (breaks.length ? '<rowBreaks count="' + breaks.length + '" manualBreakCount="' + breaks.length + '">' + breaks.map((n) => '<brk id="' + n + '" max="16383" man="1"/>').join('') + '</rowBreaks>' : '') +
    '<ignoredErrors><ignoredError sqref="' + at(0, 1) + ':' + at(last, rows.length) + '" formula="1" formulaRange="1"/></ignoredErrors>' + (logo ? '<drawing r:id="rId1"/>' : '');
}

export function makeExcel(v, opts = {}) {
  const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n', main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main', rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships', pack = 'http://schemas.openxmlformats.org/package/2006/', art = 'http://schemas.openxmlformats.org/drawingml/2006/';
  const styles = styleBook(), page = invoicePage(v, opts, styles.page), { logo } = page, type = 'application/vnd.openxmlformats-officedocument.';
  const sheet = (x) => '<worksheet xmlns="' + main + '" xmlns:r="' + rel + '">' + x + '</worksheet>';
  const links = (...list) => '<Relationships xmlns="' + pack + 'relationships">' + list.map(([kind, target], i) => '<Relationship Id="rId' + (i + 1) + '" Type="' + rel + '/' + kind + '" Target="' + target + '"/>').join('') + '</Relationships>';
  const files = {
    '[Content_Types].xml': '<Types xmlns="' + pack + 'content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>' + (logo ? '<Default Extension="' + logo.type + '" ContentType="image/' + logo.type + '"/><Override PartName="/xl/drawings/drawing1.xml" ContentType="' + type + 'drawing+xml"/>' : '') +
      [['workbook', 'sheet.main'], ['worksheets/sheet1', 'worksheet'], ['styles', 'styles']].map(([p, t]) => '<Override PartName="/xl/' + p + '.xml" ContentType="' + type + 'spreadsheetml.' + t + '+xml"/>').join('') + '</Types>',
    '_rels/.rels': links(['officeDocument', 'xl/workbook.xml']),
    'xl/workbook.xml': '<workbook xmlns="' + main + '" xmlns:r="' + rel + '"><sheets><sheet name="Invoice" sheetId="1" r:id="rId1"/></sheets><definedNames><definedName name="_xlnm.Print_Area" localSheetId="0">Invoice!$A$1:$' + String.fromCharCode(65 + page.last) + '$' + page.rows.length + '</definedName></definedNames></workbook>',
    'xl/_rels/workbook.xml.rels': links(['worksheet', 'worksheets/sheet1.xml'], ['styles', 'styles.xml']),
    'xl/styles.xml': '<styleSheet xmlns="' + main + '">' + styles.text() + '</styleSheet>',
    'xl/worksheets/sheet1.xml': sheet(pageXml(v, page)),
    ...(logo && {
      'xl/worksheets/_rels/sheet1.xml.rels': links(['drawing', '../drawings/drawing1.xml']), 'xl/drawings/_rels/drawing1.xml.rels': links(['image', '../media/logo.' + logo.type]), ['xl/media/logo.' + logo.type]: logo.bytes,
      'xl/drawings/drawing1.xml': '<xdr:wsDr xmlns:xdr="' + art + 'spreadsheetDrawing" xmlns:a="' + art + 'main"><xdr:oneCellAnchor><xdr:from><xdr:col>0</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>1</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from><xdr:ext cx="' + logo.w * 9525 + '" cy="' + logo.h * 9525 + '"/>' +
        '<xdr:pic><xdr:nvPicPr><xdr:cNvPr id="2" name="Logo" descr="Logo"/><xdr:cNvPicPr><a:picLocks noChangeAspect="1"/></xdr:cNvPicPr></xdr:nvPicPr><xdr:blipFill><a:blip xmlns:r="' + rel + '" r:embed="rId1"/><a:stretch><a:fillRect/></a:stretch></xdr:blipFill><xdr:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="' + logo.w * 9525 + '" cy="' + logo.h * 9525 + '"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></xdr:spPr></xdr:pic><xdr:clientData/></xdr:oneCellAnchor></xdr:wsDr>',
    }),
  };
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
