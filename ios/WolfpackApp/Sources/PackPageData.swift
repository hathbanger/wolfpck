import WolfpackKit
import WolfpackUI

extension PackPageView {
    /// Everything the page can say from the snapshot the phone already has.
    struct Pulse {
        let working: [WolfpackMember]
        let waiting: Set<String>
        let needs: [PackInbox.Item]
        let queued: Int
        let latest: String?
        let team: PackPage.Reading
        let work: PackPage.Reading
        let inbox: PackPage.Reading
        let councils: PackPage.Reading

        init(_ snapshot: PackSnapshot, members: [WolfpackMember]) {
            let grouped = PackWorkItem.grouped(snapshot: snapshot, members: members)
            let active = grouped[.active] ?? []
            let attention = grouped[.attention] ?? []
            let queued = grouped[.queued]?.count ?? 0
            let busy = Set(active.map(\.member.id))
            let working = members.filter { busy.contains($0.id) }
            let items = PackInbox.items(in: snapshot)
            let needs = items.filter { $0.category == .decision }
            let updates = items.filter { $0.category == .update }
            let waiting = Set(needs.map(\.member)).union(attention.map(\.member.id))
            let total = active.count + attention.count + queued
            self.working = working
            self.waiting = waiting
            self.needs = needs
            self.queued = queued
            latest = active.first?.title
            team = .init(count: members.count,
                         caption: members.isEmpty ? "No wolves yet" : "\(working.count) working · \(waiting.count) waiting",
                         lines: active.map { "\($0.member.name) · \($0.title)" })
            work = .init(count: total,
                         caption: PackPage.workCaption(active: active.count, waiting: attention.count, queued: queued),
                         lines: (attention + active).map(\.title), attention: !attention.isEmpty)
            inbox = .init(count: needs.count + updates.count,
                          caption: needs.isEmpty && updates.isEmpty ? "Nothing new" : "\(needs.count) to decide",
                          lines: (needs + updates).map(\.title), attention: !needs.isEmpty)
            councils = PackPage.councils(PackCouncils(snapshot: snapshot))
        }
    }
}
