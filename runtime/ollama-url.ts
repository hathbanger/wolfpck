// Local Ollama, or a loopback stand-in for proofs that must not depend on a real model.
const override = process.env.WOLFPACK_OLLAMA_URL ?? ''
export const ollamaOrigin = /^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(override) ? override : 'http://127.0.0.1:11434'
