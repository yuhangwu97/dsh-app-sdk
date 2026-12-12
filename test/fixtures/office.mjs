import { strToU8, zipSync } from 'fflate'

const ns = 'http://schemas.openxmlformats.org'
const rel = ns + '/officeDocument/2006/relationships'
const relationships = (body) =>
  `<Relationships xmlns="${ns}/package/2006/relationships">${body}</Relationships>`
const part = (path, kind) =>
  `<Override PartName="/${path}" ContentType="application/vnd.openxmlformats-officedocument.${kind}+xml"/>`

function archive(main, types, files) {
  const contents = {
    '[Content_Types].xml': `<Types xmlns="${ns}/package/2006/content-types">
      <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
      <Default Extension="xml" ContentType="application/xml"/>
      ${types}
    </Types>`,
    '_rels/.rels': relationships(
      `<Relationship Id="main" Type="${rel}/officeDocument" Target="${main}"/>`,
    ),
    ...files,
  }
  return zipSync(Object.fromEntries(Object.entries(contents).map(([path, xml]) => [path, strToU8(xml)])))
}

export function docx(text) {
  const path = 'word/document.xml'
  const paragraphs = text.split('\n').map((line) => {
    const value = line.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    return `<w:p><w:r><w:t xml:space="preserve">${value}</w:t></w:r></w:p>`
  })
  return archive(path, part(path, 'wordprocessingml.document.main'), {
    [path]: `<w:document xmlns:w="${ns}/wordprocessingml/2006/main">
      <w:body>${paragraphs.join('')}</w:body>
    </w:document>`,
  })
}

export function xlsx() {
  const main = 'xl/workbook.xml'
  const worksheet = 'xl/worksheets/sheet2.xml'
  const hidden = 'xl/worksheets/sheet1.xml'
  const shared = 'xl/sharedStrings.xml'
  const schema = ns + '/spreadsheetml/2006/main'
  const types = [
    part(main, 'spreadsheetml.sheet.main'),
    part(worksheet, 'spreadsheetml.worksheet'),
    part(hidden, 'spreadsheetml.worksheet'),
    part(shared, 'spreadsheetml.sharedStrings'),
  ].join('')
  return archive(main, types, {
    [main]: `<workbook xmlns="${schema}" xmlns:r="${rel}"><sheets>
      <sheet name="课程表" sheetId="1" r:id="visible"/>
      <sheet name="草稿" sheetId="2" state="hidden" r:id="hidden"/>
    </sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': relationships(`
      <Relationship Id="hidden" Type="${rel}/worksheet" Target="worksheets/sheet1.xml"/>
      <Relationship Id="visible" Type="${rel}/worksheet" Target="/xl/worksheets/sheet2.xml"/>
      <Relationship Id="strings" Type="${rel}/sharedStrings" Target="sharedStrings.xml"/>`),
    [shared]: `<sst xmlns="${schema}"><si><r><t>实验</t></r><r><t>报告</t></r></si></sst>`,
    [worksheet]: `<worksheet xmlns="${schema}"><sheetData>
      <row r="1">
        <c r="A1" t="s"><v>0</v></c>
        <c r="C1" t="inlineStr"><is><t>周五</t></is></c>
        <c r="D1"><v>7</v></c>
        <c r="E1" t="b"><v>1</v></c>
        <c r="F1"><f>SUM(D1,2)</f><v>9</v></c>
      </row>
      <row r="2" hidden="1"><c r="A2"><v>123</v></c></row>
      <row r="3"><c r="A3" t="b"><v>0</v></c></row>
    </sheetData></worksheet>`,
    [hidden]: `<worksheet xmlns="${schema}"><sheetData>
      <row r="1"><c r="A1" t="inlineStr"><is><t>draft</t></is></c></row>
    </sheetData></worksheet>`,
  })
}
