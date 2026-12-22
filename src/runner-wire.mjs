import { record, requireRunner, RunnerError } from './runner-contract.mjs'

// One bounded JSON object per line. Reject invalid UTF-8, partial frames,
// extra responses, and peers that try to hold an unbounded unterminated line.
export async function* frames(stream,max,limit) {
  const buffer = Buffer.allocUnsafe(max)
  let size = 0, n = 0
  const decoder = new TextDecoder('utf-8',{fatal:true})
  for await (const chunk of stream.iterator({destroyOnReturn:false})) {
    let offset = 0
    while (offset<chunk.length) {
      const lf = chunk.indexOf(10,offset)
      const end = lf<0 ? chunk.length : lf
      requireRunner(n<limit && size+end-offset<=max)
      buffer.set(chunk.subarray(offset,end),size)
      size += end-offset
      if (lf<0) break
      let message
      try { message = JSON.parse(decoder.decode(buffer.subarray(0,size))) }
      catch { throw new RunnerError('protocol') }
      requireRunner(record(message))
      yield message
      n++
      size = 0
      offset = end+1
    }
  }
  requireRunner(!size)
}
export async function nextFrame(reader) {
  const {value,done} = await reader.next()
  requireRunner(!done,'connection')
  return value
}
export function encode(data,max) {
  const json = JSON.stringify(data)
  requireRunner(Buffer.byteLength(json)<=max)
  return json+'\n'
}
