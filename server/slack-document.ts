import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { TextDecoder } from 'node:util'
import { scrub } from '../runtime/credential-redaction.ts'
import { readPdfText } from './slack-pdf.ts'
import { slackAttachmentTextLimit } from '../runtime/slack-attachments.ts'

const slackDocumentChars = slackAttachmentTextLimit

// Read only known OOXML parts from memory. Shapes and their connector IDs preserve diagram
// relationships without starting an office app or opening embedded objects and external links.
const officeReader = String.raw`
import io, re, sys, zipfile
import xml.etree.ElementTree as ET

archive = zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read()))
parts = archive.infolist()
if len(parts) > 4000:
    raise ValueError("Too many archive parts")
names = {part.filename:part for part in parts}
budget = 6 * 1024 * 1024

def read(name):
    global budget
    size = names[name].file_size
    if size > min(budget, 1500000):
        raise ValueError("Office XML is too large")
    budget -= size
    data = archive.read(names[name])
    if re.search(br'<!\s*(DOCTYPE|ENTITY)', data.replace(b'\x00', b''), re.I):
        raise ValueError("XML declarations are unsupported")
    return ET.fromstring(data)

def tag(node):
    return node.tag.rsplit('}', 1)[-1]

def words(node):
    return ' '.join(x.text for x in node.iter() if tag(x) == 't' and x.text)

def ordered(pattern):
    return sorted((n for n in names if re.fullmatch(pattern, n)), key=lambda n:int(re.search(r'(\d+)\.xml$', n)[1]))

def bbox(node):
    value = next((x for x in node if tag(x) in ('spPr','xfrm')), None)
    if value is None:
        return ''
    fields = [x for x in value.iter() if tag(x) in ('off','ext')]
    return ','.join(str(round(int(x.attrib[k])/914400,1)) for x in fields for k in ('x','y','cx','cy') if k in x.attrib)

def slides_in_order():
    slides = ordered(r'ppt/slides/slide[1-9]\d*\.xml')
    if not {'ppt/presentation.xml','ppt/_rels/presentation.xml.rels'} <= names.keys():
        return slides
    rels = {x.attrib['Id']: 'ppt/'+x.attrib['Target'] for x in read('ppt/_rels/presentation.xml.rels')
            if x.attrib.get('TargetMode') != 'External' and 'Id' in x.attrib and 'Target' in x.attrib}
    ids = [x.attrib.get('{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id')
           for x in read('ppt/presentation.xml').iter() if tag(x) == 'sldId']
    return [rels[i] for i in ids if rels.get(i) in slides] if ids else slides

kind = sys.argv[1]
if kind == 'pptx':
    slides = slides_in_order()
    if not slides:
        raise ValueError("No PowerPoint slides")
    print(f'PowerPoint slide structure, {len(slides)} slides. Shape coordinates are x,y,width,height in inches. Icons and embedded pictures are not rendered.')
    for i, name in enumerate(slides[:30],1):
        print(f'\nSlide {i}')
        root = read(name)
        for node in root.iter():
            if tag(node) not in ('sp','cxnSp','pic','graphicFrame'):
                continue
            props = next((x.attrib for x in node.iter() if tag(x) == 'cNvPr'), {})
            label = words(node).strip()
            edges = [tag(x) + '=' + x.attrib.get('id','?') for x in node.iter() if tag(x) in ('stCxn','endCxn')]
            geometry = next((x.attrib.get('prst','') for x in node.iter() if tag(x) == 'prstGeom'), '')
            arrows = [tag(x) + '=' + x.attrib['type'] for x in node.iter() if tag(x) in ('headEnd','tailEnd') and x.attrib.get('type') not in (None,'none')]
            path = geometry == 'line' or 'Arrow' in geometry or 'Connector' in geometry or edges or arrows
            if label or path:
                print(' '.join(s for s in ('shape '+props.get('id','?'), bbox(node), geometry if path else '', ' '.join(edges+arrows), label) if s))
            elif tag(node) == 'pic' and (props.get('descr') or props.get('title')):
                print('Picture description: '+(props.get('descr') or props['title']))
    if len(slides) > 30:
        print('[Slide extraction limited to 30 slides]')
elif kind == 'docx':
    root = read('word/document.xml')
    for node in root.iter():
        if tag(node) == 'p':
            print(words(node))
else:
    strings = []
    if 'xl/sharedStrings.xml' in names:
        strings = [words(x) for x in read('xl/sharedStrings.xml') if tag(x) == 'si']
    for i, name in enumerate(ordered(r'xl/worksheets/sheet[1-9]\d*\.xml')[:12],1):
        print(f'\nSheet {i}')
        for row in read(name).iter():
            if tag(row) != 'row':
                continue
            values = []
            for cell in row:
                if tag(cell) != 'c':
                    continue
                value = next((x.text for x in cell if tag(x) == 'v'), None)
                if value is not None and cell.attrib.get('t') == 's':
                    value = strings[int(value)]
                values.append(cell.attrib.get('r','?')+'='+ (value or words(cell)))
            print(' '.join(values))
`

function extract(command: string, args: string[], input: Buffer, signal: AbortSignal) {
  return new Promise<{text:string;truncated:boolean}>((resolve,reject) => {
    const child = spawn(command,args,{
      cwd:'/', env:{LANG:'C.UTF-8',PYTHONIOENCODING:'utf-8'},
      stdio:['pipe','pipe','ignore'], signal:AbortSignal.any([signal,AbortSignal.timeout(6000)]),
    })
    const chunks: Buffer[] = []
    const maxBytes = slackDocumentChars * 4
    let size = 0
    let truncated = false
    child.stdout.on('data',(chunk:Buffer) => {
      if (truncated) return
      chunks.push(chunk.subarray(0,maxBytes-size))
      size += chunk.length
      if (size>maxBytes) {
        truncated = true
        child.kill()
      }
    })
    child.stdin.on('error',()=>{})
    child.on('error',reject)
    child.on('close',code => code===0 || truncated
      ? resolve({text:Buffer.concat(chunks).toString('utf8'),truncated})
      : reject(Error('Document could not be decoded.')))
    child.stdin.end(input)
  })
}

const officeTypes: Record<string,string> = {
  'application/vnd.openxmlformats-officedocument.presentationml.presentation':'pptx',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document':'docx',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet':'xlsx',
}
const textTypes = new Set(['application/json','application/xml','application/javascript','application/yaml','application/x-yaml'])

export async function readSlackDocument(name: string, mime: string, bytes: Buffer, signal: AbortSignal) {
  const office = officeTypes[mime] ?? (/^application\/(octet-stream|zip)$/.test(mime)
    ? /\.(pptx|docx|xlsx)$/i.exec(name)?.[1]?.toLowerCase() : undefined)
  const pdf = mime==='application/pdf' || mime==='application/octet-stream' && /\.pdf$/i.test(name)
  const textFile = mime.startsWith('text/') || textTypes.has(mime) ||
    mime==='application/octet-stream' && /\.(txt|md|csv|tsv|json|yaml|yml|log)$/i.test(name)
  if (!office && !pdf && !textFile) return {status:'This file type cannot be read from Slack yet.'}
  let source: {text:string;truncated:boolean}
  if (office) {
    source = await extract('/usr/bin/python3',['-I','-c',officeReader,office],bytes,signal)
  } else if (pdf) {
    const executable = ['/opt/homebrew/bin/pdftotext','/usr/local/bin/pdftotext','/usr/bin/pdftotext'].find(existsSync)
    source = executable ? await extract(executable,['-layout','-enc','UTF-8','-','-'],bytes,signal).catch(()=>{
      signal.throwIfAborted()
      return readPdfText(bytes,slackDocumentChars,signal)
    }) : await readPdfText(bytes,slackDocumentChars,signal)
  } else {
    source = {text:new TextDecoder('utf-8',{fatal:true}).decode(bytes),truncated:false}
  }
  const clean = scrub(source.text.trim())
  if (!clean || clean.includes('\0')) return {status:'No readable text or diagram structure was found in the file.'}
  return {text:clean.slice(0,slackDocumentChars),truncated:source.truncated || clean.length>slackDocumentChars}
}
