import Foundation

/// Display provenance only. Nothing here changes a task, owner turn, or delivery.
public enum PersonalChatProvenance {
    public static func isOperational(_ event: ChatEvent, origin: ChatEvent? = nil) -> Bool {
        OperatorLane.label(event.body) != nil || event.body["addedInstruction"]?.bool == true
            || event.body["routine"]?.string != nil
            || (!event.isOwner && origin.map { isOperational($0) } == true)
    }

    public static func isHumanRequest(_ event: ChatEvent) -> Bool {
        event.isOwner && event.hidden != 1 && !isOperational(event)
            && ((event.kind == "text" && event.text?.isEmpty == false) || event.kind == "upload")
    }

    public static func latestRequest(in events: [ChatEvent]) -> ChatEvent? {
        events.last(where: isHumanRequest)
    }

    /// Keep a failed current human request beside its message. Older recovery
    /// controls belong in work, while their original human messages stay visible.
    public static func groupsReplyRecovery(_ request: ChatEvent, latestHumanRequest: String?) -> Bool {
        isOperational(request) || request.id != latestHumanRequest
    }

    /// Place active work after the member's visible acknowledgement of this
    /// exact request, or beside the request until the acknowledgement arrives.
    public static func activityAnchor(for request: ChatEvent, acknowledgement: ChatEvent?, member: String) -> String {
        guard let acknowledgement, acknowledgement.author == member,
              acknowledgement.thread == request.thread, acknowledgement.kind == "text",
              acknowledgement.hidden != 1, acknowledgement.text?.isEmpty == false,
              acknowledgement.body["acknowledgment"]?.bool == true,
              acknowledgement.body["conversationTurn"]?.string == request.id,
              acknowledgement.at >= request.at,
              !isOperational(acknowledgement, origin: request) else { return request.id }
        return acknowledgement.id
    }

    public static func ownsActivity(_ event: ChatEvent, task: WorkTask, origin: String?) -> Bool {
        isHumanRequest(event) && task.parent == nil && event.thread == task.thread
            && (event.task ?? event.body["steeredTask"]?.string) == task.id
            && (origin == nil || origin == event.id)
    }
}
