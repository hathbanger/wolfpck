const { writeFileSync } = require('node:fs')
const { join } = require('node:path')

const marker = '.wolfpack-profile-import-v1'
const format = 'wolfpack-electron-profile-v1\n'

function recordImportSupport(profile) {
  try { writeFileSync(join(profile, marker), format, { flag: 'wx', mode: 0o600 }) }
  catch (error) { if (error.code !== 'EEXIST') throw error }
}

module.exports = { marker, format, recordImportSupport }
