async function* serverEvents(stream) {
  const decoder = new TextDecoder()
  let buffer = ''
  for await (const chunk of stream) {
    buffer += decoder.decode(chunk, { stream: true })
    let end
    while ((end = buffer.indexOf('\n\n')) >= 0) {
      const lines = buffer.slice(0, end).split('\n')
      buffer = buffer.slice(end + 2)
      const data = lines.find(line => line.startsWith('data: '))
      if (data) {
        const id = lines.find(line => line.startsWith('id: '))?.slice(4)
        yield { event: JSON.parse(data.slice(6)), id }
      }
    }
  }
}

module.exports = { serverEvents }
