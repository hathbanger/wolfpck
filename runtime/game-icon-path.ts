// Uppercase boundaries distinguish names like GiJetPack and GiJetpack on macOS.
export function gameIconFile(id: string) {
  return id.replace(/[A-Z]/g, (letter) => '-' + letter.toLowerCase()) + '.svg'
}
