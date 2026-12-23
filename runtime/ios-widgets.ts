import { commandCenterHome, packAlphaContacts } from './command-center-home.ts'
import { mobileWork } from './mobile-work.ts'
import type { Pack } from './store.ts'

const short = (value: string) => value.replace(/\s+/g, ' ').trim().slice(0, 140)

/** Home Screen summary. It is readable without Face ID, so it carries titles and names but never message text. */
export async function iosWidgetSummary(projects: readonly Pack[]) {
  const home = await commandCenterHome(projects, false, true, true)
  const decisions = mobileWork(projects, home.deck.items).decisions
  const contacts = new Map(projects.map((p) => [p.id, packAlphaContacts(p)]))
  const face = (pack: string, match: { member?: string; name?: string }) => {
    const found = contacts
      .get(pack)
      ?.contacts.find((c) => (match.member ? c.member === match.member : c.name === match.name))
    return { color: found?.color ?? null, glasses: found?.glasses ?? false }
  }
  return {
    at: Date.now(),
    needs: {
      count: decisions.length,
      items: [...decisions]
        .sort((a, b) => b.at - a.at)
        .slice(0, 6)
        .map(({ id, pack, packName, agent, thread, event, title, at }) => ({
          id,
          pack,
          packName,
          agent,
          thread,
          event,
          title: short(title),
          at,
          ...face(pack, { name: agent }),
        })),
    },
    work: {
      running: home.packs.reduce((sum, p) => sum + p.running, 0),
      queued: home.packs.reduce((sum, p) => sum + p.queued, 0),
      items: home.work.slice(0, 6).map((row) => ({
        id: String(row.id),
        pack: row.pack,
        packName: row.packName,
        agent: String(row.agent),
        thread: String(row.thread),
        title: short(row.title),
        at: row.at,
        queued: row.state === 'queued',
        ...face(row.pack, { member: row.avatarKey }),
      })),
    },
    chats: (home.recentChats ?? []).slice(0, 8).map((chat) => ({
      pack: chat.pack,
      packName: chat.packName,
      thread: chat.thread,
      title: chat.title,
      at: chat.at,
      group: chat.isGroup,
      color: chat.color ?? null,
      glasses: chat.glasses ?? false,
    })),
    packs: home.packs
      .map((p) => ({
        id: p.id,
        name: String(p.name),
        colorTheme: p.colorTheme ?? null,
        paused: p.paused,
        running: p.running,
        queued: p.queued,
        needs: decisions.filter((item) => item.pack === p.id).length,
        thread: contacts.get(p.id)?.alpha?.thread ?? null,
      }))
      .sort((a, b) => a.name.localeCompare(b.name)),
  }
}
