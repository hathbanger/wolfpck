import WolfpackKit
import WolfpackUI

enum PackChatSearch {
    static func messages(in snapshot: PackSnapshot, members: [WolfpackMember]) -> [WolfpackPackChatSearch.Message] {
        let people = Dictionary(uniqueKeysWithValues: members.map { ($0.id, $0) })
        let chats = Dictionary(uniqueKeysWithValues: personalThreads(in: snapshot).values.compactMap { thread in
            people[thread.owner].map { (thread.id, $0) }
        })
        let groups = Dictionary(uniqueKeysWithValues: PackChatGroups.groups(in: snapshot, members: members).map { ($0.id, $0) })
        let cards = Dictionary(snapshot.cards.compactMap { card in card["id"]?.string.map { ($0, card) } },
                               uniquingKeysWith: { first, _ in first })
        let tasks = Dictionary(snapshot.tasks.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        let cancelled = PackOwnerQuestion.cancelledRoots(in: snapshot)
        var messages: [WolfpackPackChatSearch.Message] = []
        for event in snapshot.events {
            if Task.isCancelled { return [] }
            guard event.hidden != 1, chats[event.thread] != nil || groups[event.thread] != nil else { continue }
            let sender: String
            let text: String
            switch event.kind {
            case "text":
                guard let author = event.isOwner ? "You" : people[event.author]?.name ?? event.outsideAgentName,
                      let body = event.text, !body.isEmpty else { continue }
                sender = author
                text = body
            case "upload":
                guard let names = event.body["files"]?.array?.compactMap({ file -> String? in
                    guard file["hash"]?.string != nil, file["type"]?.string != nil else { return nil }
                    return file["name"]?.string
                }), !names.isEmpty else { continue }
                sender = "You"
                text = names.joined(separator: " ")
            case "card":
                guard let card = event.body["id"]?.string.flatMap({ cards[$0] }),
                      let task = event.task.flatMap({ tasks[$0] }),
                      let design = PackDesignDecision(card: card, event: event, task: task,
                                                      rootCancelled: cancelled.contains(task.root)),
                      let name = people[event.author]?.name else { continue }
                sender = name
                text = design.searchableText
            default:
                continue
            }
            if let group = groups[event.thread] {
                messages.append(.init(id: event.id, thread: event.thread, group: group, sender: sender,
                                      text: text, timestamp: event.date))
            } else if let chat = chats[event.thread] {
                messages.append(.init(id: event.id, thread: event.thread, chat: chat, sender: sender,
                                      text: text, timestamp: event.date))
            }
        }
        return messages
    }

    static func messages(matching matches: [ChatHistoryMatch], in snapshot: PackSnapshot,
                         members: [WolfpackMember]) -> [WolfpackPackChatSearch.Message] {
        let people = Dictionary(uniqueKeysWithValues: members.map { ($0.id, $0) })
        let chats = Dictionary(uniqueKeysWithValues: personalThreads(in: snapshot).values.compactMap { thread in
            people[thread.owner].map { (thread.id, $0) }
        })
        let groups = Dictionary(uniqueKeysWithValues: PackChatGroups.groups(in: snapshot, members: members).map { ($0.id, $0) })
        return matches.reversed().compactMap { match in
            let author = match.author.map { $0 == "owner" ? "You" : people[$0]?.name }
            if let group = groups[match.thread] {
                return .init(id: match.id, thread: match.thread, group: group, sender: (author ?? nil) ?? (group.title.isEmpty ? group.members.map(\.name).joined(separator: ", ") : group.title),
                             text: match.text, timestamp: match.date)
            }
            guard let chat = chats[match.thread] else { return nil }
            return .init(id: match.id, thread: match.thread, chat: chat, sender: (author ?? nil) ?? chat.name,
                         text: match.text, timestamp: match.date)
        }
    }
}
