import CoreGraphics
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
    private var followed: [(size: CGSize, at: Date)] = []

    /// A lazy transcript estimates rows it hasn't drawn, so scrolling can change its height and call for another
    /// scroll. Follow the same layout only twice in a second, which ends that back-and-forth before it can freeze the app.
    mutating func accepts(contentHeight: CGFloat, viewportHeight: CGFloat, at now: Date) -> Bool {
        let size = CGSize(width: viewportHeight, height: contentHeight)
        followed.removeAll { now.timeIntervalSince($0.at) > 1 }
        guard followed.filter({ $0.size == size }).count < 2 else { return false }
        followed.append((size, now))
        return true
    }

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
