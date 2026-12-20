import Foundation

/// Keeps bottom-follow corrections serialized while a native scroll animation is settling.
struct TranscriptFollowMotion {
    enum Move: Equatable {
        case none
        case immediate
        case animated(Int)
    }

    private var generation = 0
    private var active: Int?
    private var pending = false

    var isAnimating: Bool { active != nil }
    private(set) var isJumpingToLatest = false

    mutating func request(animated: Bool, jumpingToLatest: Bool = false) -> Move {
        guard animated else {
            cancel()
            return .immediate
        }
        guard active == nil else {
            pending = true
            return .none
        }
        generation += 1
        active = generation
        isJumpingToLatest = jumpingToLatest
        return .animated(generation)
    }

    mutating func complete(_ token: Int) -> Move {
        guard active == token else { return .none }
        active = nil
        isJumpingToLatest = false
        guard pending else { return .none }
        pending = false
        return request(animated: true)
    }

    mutating func cancel() {
        active = nil
        pending = false
        isJumpingToLatest = false
    }
}
