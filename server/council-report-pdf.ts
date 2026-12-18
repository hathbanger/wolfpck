import PDFDocument from 'pdfkit'
import { buffer } from 'node:stream/consumers'
import { fromMarkdown } from 'mdast-util-from-markdown'
import type { Nodes } from 'mdast'

function reportText(node: Nodes): string {
  if (node.type==='link') return reportContents(node)+' ('+node.url+')'
  if (node.type==='break') return '\n'
  if ('value' in node && node.type!=='html') return node.value
  return reportContents(node)
}

function reportContents(node: Nodes) {
  return 'children' in node ? node.children.map(reportText).join(node.type==='listItem' ? '\n' : '') : ''
}

export async function councilReportPdf(markdown: string) {
  const {children} = fromMarkdown(markdown)
  const title = children[0]?.type==='heading' ? reportText(children[0]) : 'Council report'
  const document = new PDFDocument({size:'A4',margin:52,info:{Title:title}})
  const output = buffer(document)
  const body = () => document.font('Helvetica').fontSize(11).fillColor('#202939')
  for (const [index,node] of children.entries()) {
    if (node.type==='heading') {
      document.font('Helvetica-Bold').fontSize(index===0 ? 23 : node.depth===2 ? 15 : 12)
        .fillColor('#17263c').text(reportText(node),{lineGap:3}).moveDown(0.5)
    } else if (node.type==='list') {
      body()
      for (const [position,item] of node.children.entries()) {
        const marker = node.ordered ? String((node.start ?? 1)+position)+'. ' : '• '
        document.text(marker+reportText(item),{indent:8,lineGap:3}).moveDown(0.25)
      }
      document.moveDown(0.5)
    } else if (node.type==='code') {
      document.font('Courier').fontSize(9).fillColor('#294259').text(node.value,{lineGap:2}).moveDown()
    } else {
      const text = reportText(node)
      const reading = /^Temperature: (\d+(?: → \d+)*) \/ 100$/.exec(text)
      if (reading) {
        const final = Number(reading[1].split(' → ').at(-1))
        if (document.y+52>document.page.height-document.page.margins.bottom) document.addPage()
        body().font('Helvetica-Bold').text(text.replaceAll(' → ',' to ')).moveDown(0.35)
        const x = document.x, y = document.y, width = 216
        document.save().roundedRect(x,y,width,8,4).fill('#e8edf5')
        if (final>0 && final<=100)
          document.roundedRect(x,y,width*final/100,8,4).fill(final>=67 ? '#c06438' : final>=34 ? '#8a651e' : '#3168a8')
        document.restore()
        document.y = y+20
      } else if (text) body().text(text,{lineGap:3}).moveDown()
    }
  }
  document.end()
  return output
}
