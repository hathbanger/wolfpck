import type { Build } from './version'

export function versionRefresh<Update>(sources: {
  readBuild: () => Promise<Build>
  readUpdate: () => Promise<Update>
  setBuild: (build: Build) => void
  setUpdate: (update: Update) => void
}) {
  let alive = true
  let buildRead: Promise<void> | undefined
  let updateRead: Promise<void> | undefined
  let updateRevision = 0
  let changingUpdate = false

  return {
    refresh() {
      if (!alive) return
      // The reads are independent: an unavailable update service must not delay the build.
      buildRead ??= sources.readBuild().then(build => {
        if (alive) sources.setBuild(build)
      }).catch(() => {}).finally(() => { buildRead = undefined })
      if (!changingUpdate && !updateRead) {
        const revision = updateRevision
        updateRead = sources.readUpdate().then(update => {
          if (alive && revision === updateRevision) sources.setUpdate(update)
        }).catch(() => {}).finally(() => { updateRead = undefined })
      }
    },
    async changeUpdate(command: () => Promise<Update>) {
      // A passive status read started before Check now / Update server is no longer current.
      const revision = ++updateRevision
      changingUpdate = true
      try {
        const update = await command()
        if (alive && revision === updateRevision) sources.setUpdate(update)
      } finally {
        if (revision === updateRevision) changingUpdate = false
      }
    },
    dispose() { alive = false },
  }
}
