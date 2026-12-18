import Foundation
import WolfpackKit
import WolfpackUI

enum PackChatGroups {
    static func groups(in snapshot: PackSnapshot, members: [WolfpackMember]) -> [WolfpackChatGroup] {
        let people = Dictionary(uniqueKeysWithValues: members.map { ($0.id, $0) })
        let threads = Dictionary(uniqueKeysWithValues: snapshot.threads.map { ($0.id, $0) })
        let councils = Set(snapshot.raw["councils"]?.array?.compactMap { $0["id"]?.string } ?? [])
        let rooms = snapshot.groupRooms
        return snapshot.raw["groups"]?.array?.compactMap { row in
            guard let id = row["id"]?.string, !councils.contains(id),
                  let thread = threads[id], thread.peer == nil,
                  let encoded = row["members"]?.string,
                  let ids = try? JSONDecoder().decode([String].self, from: Data(encoded.utf8)),
                  (2...8).contains(ids.count), Set(ids).count == ids.count, ids.first == thread.owner else { return nil }
            let roster = ids.compactMap { people[$0] }
            guard roster.count == ids.count else { return nil }
            return WolfpackChatGroup(id: id, members: roster, title: row["title"]?.string ?? "", format: rooms.format(id), guests: rooms.guests(in: id))
        }.reversed() ?? []
    }
}
