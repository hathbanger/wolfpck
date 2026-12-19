import { readFileSync } from 'node:fs'
import { canaryProofTarget } from '../runtime/workshop/skill-canary.ts'
if (process.argv.length !== 3) throw Error('Usage: node scripts/skill-canary-target.ts comparison.json')
console.log(canaryProofTarget(JSON.parse(readFileSync(process.argv[2], 'utf8'))))
