import { resolve } from 'node:path'
import { codeGarden, gardenText } from '../runtime/code-garden.ts'

const args = process.argv.slice(2)
const root = resolve(args.find((a) => !a.startsWith('--')) ?? process.cwd())
const report = await codeGarden(root)
process.stdout.write((args.includes('--json') ? JSON.stringify(report, null, 2) : gardenText(report)) + '\n')
