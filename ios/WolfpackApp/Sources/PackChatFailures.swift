import WolfpackKit
import WolfpackUI

struct PackChatFailures {
    struct Item {
        let entry: WolfpackChatEntry
        let anchor: String?
    }

    let tasks: [String: Item]
    let replies: [String: Item]

    init(snapshot: PackSnapshot, thread: String? = nil) {
        let cancelled = Set((snapshot.raw[.roots]?.array ?? []).compactMap { root in
            root["cancelled"]?.number == 1 || root["cancelled"]?.bool == true ? root["id"]?.string : nil
        })
        let recoverableTasks = snapshot.tasks.filter {
            (thread == nil || $0.thread == thread) && !cancelled.contains($0.root)
                && ["blocked", "interrupted"].contains($0.state)
        }
        let recoverableReplies = (snapshot.raw[.conversationTurns]?.array ?? []).filter {
            (thread == nil || $0["thread"]?.string == thread) && ["failed", "stopped"].contains($0["state"]?.string ?? "")
        }
        if recoverableTasks.isEmpty && recoverableReplies.isEmpty {
            tasks = [:]
            replies = [:]
            return
        }
        let taskIDs = Set(recoverableTasks.map(\.id))
        let replyIDs = Set(recoverableReplies.compactMap { $0["id"]?.string })
        var taskErrors: [String: ChatEvent] = [:]
        var replyErrors: [String: ChatEvent] = [:]
        var taskRequests: [String: ChatEvent] = [:]
        var ownerMessages: [String: ChatEvent] = [:]
        for event in snapshot.events where event.hidden != 1 && (thread == nil || event.thread == thread) {
            if event.isOwner && ["text", "upload"].contains(event.kind) {
                if replyIDs.contains(event.id) { ownerMessages[event.id] = event }
                if let task = event.task, taskIDs.contains(task), taskRequests[task] == nil { taskRequests[task] = event }
            }
            guard event.kind == "error" else { continue }
            if let reply = event.body["conversationTurn"]?.string, replyIDs.contains(reply) { replyErrors[reply] = event }
            else if let task = event.task, taskIDs.contains(task) { taskErrors[task] = event }
        }

        let activityByTask = Dictionary((snapshot.raw[.conversationWork]?.array ?? []).compactMap { row -> (String, JSONValue)? in
            row["id"]?.string.map { ($0, row) }
        }, uniquingKeysWith: { first, _ in first })
        tasks = Dictionary(uniqueKeysWithValues: recoverableTasks.map { task in
            let error = task.state == "blocked" ? taskErrors[task.id] : nil
            let request = taskRequests[task.id]
            let title = error?.body["providerLimit"]?.string == "antigravity" ? "Gemini quota reached"
                : task.state == "blocked" ? "Task blocked" : "Task interrupted"
            let summary = request == nil ? String(task.input.split(whereSeparator: \.isWhitespace).joined(separator: " ").prefix(150)) : nil
            let activity = activityByTask[task.id]
            let retry = activity?["canRetry"]
            let canResume = retry?.bool ?? retry?.number.map { $0 != 0 } ?? true
            let detail = activity?["updateKind"]?.string == "interrupted"
                ? activity?["updatePayload"]?["detail"]?.string : nil
            let failure = WolfpackChatFailure(title: title, detail: error?.text ?? detail ?? summary,
                                              recovery: .init(kind: canResume ? .task : .confirm, id: task.id, attempt: task.epoch,
                                                              state: canResume ? nil : task.state))
            let entry = WolfpackChatEntry(id: error?.id ?? "recovery-" + task.id,
                                          content: .failure(failure), timestamp: error?.date ?? request?.date)
            return (task.id, Item(entry: entry, anchor: error?.id ?? request?.id))
        })
        replies = Dictionary(uniqueKeysWithValues: recoverableReplies.compactMap { turn in
            guard let id = turn["id"]?.string, let request = ownerMessages[id],
                  turn["thread"]?.string == request.thread else { return nil }
            let state = turn["state"]?.string
            let error = state == "failed" ? replyErrors[id] : nil
            let attempt = turn["queued"]?.number.flatMap { Int(exactly: $0) }
            let failure = WolfpackChatFailure(title: state == "failed" ? "Reply interrupted" : "Reply stopped",
                                              detail: error?.text,
                                              recovery: .init(kind: .reply, id: id, attempt: attempt))
            let entry = WolfpackChatEntry(id: error?.id ?? "recovery-" + id,
                                          content: .failure(failure), timestamp: error?.date ?? request.date)
            return (id, Item(entry: entry, anchor: error?.id ?? id))
        })
    }
}
