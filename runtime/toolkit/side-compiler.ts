import { constants, promises as fs } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { KitError } from './contracts.ts'

// Stage Wolfpack's own native compiler and its standard library in the command sandbox.
// Never execute a compiler provided by the project under review or fall back to a PATH shim.
export async function stageCompiler(scratch: string, workspace: string) {
  try {
    const pkg = fileURLToPath(
      import.meta.resolve(`@typescript/typescript-${process.platform}-${process.arch}/package.json`),
    )
    const lib = await fs.realpath(join(dirname(pkg), 'lib'))
    if (lib === workspace || lib.startsWith(workspace + '/')) throw Error('Compiler inside the checkout')
    const destination = join(scratch, 'compiler')
    await fs.cp(lib, destination, {
      recursive: true,
      mode: constants.COPYFILE_FICLONE,
      filter: async (path) =>
        path === lib || ((path === join(lib, 'tsc') || path.endsWith('.d.ts')) && (await fs.lstat(path)).isFile()),
    })
    const tsc = join(destination, 'tsc')
    await fs.access(tsc, constants.X_OK)
    return tsc
  } catch {
    throw new KitError('setup_required', 'This host has no independent TypeScript compiler for managed checks.')
  }
}
