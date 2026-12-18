import { parentPort, Worker, workerData } from 'node:worker_threads'

type Extracted = {text:string;truncated:boolean}

if (parentPort && workerData?.slackPdf) {
  const {bytes,limit}: {bytes:Uint8Array;limit:number} = workerData.slackPdf
  const {extractText,getDocumentProxy} = await import('unpdf')
  const pdf = await getDocumentProxy(bytes)
  let text = '', page = 1
  // Limit both parsing time and accumulated output, including blank pages.
  for (;page<=Math.min(pdf.numPages,100) && text.length<=limit;page++) {
    const result = await extractText(pdf,{pages:[page],mergePages:true})
    text += (page===1 ? '' : '\n\n')+result.text
  }
  parentPort.postMessage({text:text.slice(0,limit),truncated:text.length>limit || page<=pdf.numPages})
}

export async function readPdfText(bytes:Buffer,limit:number,signal:AbortSignal):Promise<Extracted> {
  const guard = AbortSignal.any([signal,AbortSignal.timeout(6000)])
  guard.throwIfAborted()
  const worker = new Worker(new URL('./slack-pdf.ts',import.meta.url),{
    execArgv:[],workerData:{slackPdf:{bytes:new Uint8Array(bytes),limit}},
    resourceLimits:{maxOldGenerationSizeMb:128},
  })
  let abort:(()=>void)|undefined
  try {
    return await new Promise<Extracted>((resolve,reject)=>{
      abort = ()=>reject(guard.reason)
      guard.addEventListener('abort',abort,{once:true})
      worker.once('message',resolve)
      worker.once('error',reject)
      worker.once('exit',()=>reject(Error('PDF extraction stopped.')))
      if (guard.aborted) abort()
    })
  } finally {
    if (abort) guard.removeEventListener('abort',abort)
    await worker.terminate()
  }
}
