import Foundation

/// The rendered fraction is the only position. A drag takes over from the last displayed
/// spring sample, not the semantic route or the spring's destination.
struct PushMenuMotion {
    private(set) var progress: CGFloat
    private var drag: Drag?
    private var spring: Spring?

    init(open: Bool = false) { progress = open ? 1 : 0 }

    var isMoving: Bool { drag != nil || spring != nil }
    var isSettling: Bool { spring != nil }

    mutating func begin(translation: CGFloat, width: CGFloat) {
        let origin = spring != nil ? translation : 0
        spring = nil
        drag = Drag(progress: progress, translation: origin)
        track(translation: translation, width: width)
    }

    mutating func track(translation: CGFloat, width: CGFloat) {
        guard let drag, width > 0 else { return }
        progress = Self.clamp(drag.progress + (translation - drag.translation) / width)
    }

    /// Returns nil for a stale UIKit callback after a programmatic navigation or cancellation.
    mutating func release(translation: CGFloat, velocity: CGFloat, width: CGFloat) -> Bool? {
        guard let drag, width > 0 else { return nil }
        track(translation: translation, width: width)
        let wasOpen = drag.progress >= 0.5
        let distance = wasOpen ? drag.progress - progress : progress - drag.progress
        let speed = wasOpen ? -velocity : velocity
        let projected = progress + velocity * 0.16 / width
        let crossesHalf = wasOpen ? projected <= 0.5 : projected >= 0.5
        if distance >= 0.12 && speed >= 750 && crossesHalf { return !wasOpen }
        return progress == 0.5 ? !wasOpen : progress > 0.5
    }

    /// Returns an endpoint only when it is on screen and safe to commit semantically.
    mutating func settle(open: Bool, velocity: CGFloat, width: CGFloat, now: TimeInterval, reduceMotion: Bool) -> Bool? {
        drag = nil
        let target: CGFloat = open ? 1 : 0
        if reduceMotion || progress == target {
            self = Self(open: open)
            return open
        }
        var speed = width > 0 ? min(4, max(-4, velocity / width)) : 0
        if (progress == 0 && speed < 0) || (progress == 1 && speed > 0) { speed = 0 }
        spring = Spring(started: now, origin: progress, target: target, velocity: speed)
        return nil
    }

    mutating func tick(at now: TimeInterval, reduceMotion: Bool = false) -> Bool? {
        guard let spring else { return nil }
        let elapsed = max(0, now - spring.started)
        let start = spring.origin - spring.target
        let frequency = 2 * Double.pi / 0.3
        let decay = 0.85 * frequency
        let angular = sqrt(frequency * frequency - decay * decay)
        let coefficient = (Double(spring.velocity) + decay * Double(start)) / angular
        let angle = angular * elapsed
        let displacement = exp(-decay * elapsed) * (Double(start) * cos(angle) + coefficient * sin(angle))
        if reduceMotion || abs(displacement) < 0.001 || displacement * Double(start) <= 0 || elapsed >= 0.5 {
            let open = spring.target == 1
            self = Self(open: open)
            return open
        }
        progress = Self.clamp(spring.target + CGFloat(displacement))
        return nil
    }

    private static func clamp(_ value: CGFloat) -> CGFloat { min(1, max(0, value)) }

    private struct Drag {
        let progress: CGFloat
        let translation: CGFloat
    }

    private struct Spring {
        let started: TimeInterval
        let origin: CGFloat
        let target: CGFloat
        let velocity: CGFloat
    }
}
