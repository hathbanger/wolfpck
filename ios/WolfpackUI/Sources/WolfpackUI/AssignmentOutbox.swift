import SwiftUI
import WolfpackKit

enum DeckAction: Equatable {
    case workshop, cancel, deny

    var retryTitle: String {
        switch self {
        case .workshop: "Retry handoff"
        case .cancel: "Retry cancellation"
        case .deny: "Retry denial"
        }
    }

    var title: String {
        switch self {
        case .workshop: "Workshop"
        case .cancel: "Cancel"
        case .deny: "Deny"
        }
    }
}

struct AssignmentVersion: Hashable {
    let id: String
    let attempt: AssignmentStop?
    let workshop: WorkshopAttempt?
    let input: String?
    let revision: Int?
    let status: WolfpackProgress.Status?
    let failed: Bool
}

extension WolfpackChatWorkItem {
    var version: AssignmentVersion {
        .init(id: id, attempt: stop, workshop: workshop, input: destination, revision: revision,
              status: progress?.status, failed: failure != nil)
    }
}

/// Owned above chat navigation. A late reply can only finish its own attempt.
/// Retry uses the live card's controls, never a saved closure or array index.
@MainActor @Observable public final class AssignmentOutbox {
    struct Failure: Equatable {
        let action: DeckAction
        let message: String
    }
    private enum State {
        case sending(UUID), sent, failed(Failure)
    }
    private var states: [AssignmentVersion: State] = [:]

    public init() {}

    func failure(_ key: AssignmentVersion) -> Failure? {
        if case .failed(let failure) = states[key] { return failure }
        return nil
    }

    func visible(_ key: AssignmentVersion) -> Bool {
        states[key] == nil || failure(key) != nil
    }

    func sending(_ key: AssignmentVersion) -> Bool {
        if case .sending = states[key] { return true }
        return false
    }

    func retire(_ old: [AssignmentVersion], keeping current: [AssignmentVersion]) {
        guard !states.isEmpty else { return }
        let live = Set(current)
        for key in old where !live.contains(key) { states[key] = nil }
    }

    func confirm(_ key: AssignmentVersion) { states[key] = .sent }

    func submit(_ action: DeckAction, for key: AssignmentVersion,
                run: @escaping @MainActor () async throws -> Void) {
        guard visible(key) else { return }
        let token = UUID()
        states[key] = .sending(token)
        Task {
            let result: State
            do {
                try await run()
                result = .sent
            } catch {
                result = .failed(.init(action: action, message: error.localizedDescription))
            }
            guard case .sending(token) = states[key] else { return }
            states[key] = result
        }
    }
}
