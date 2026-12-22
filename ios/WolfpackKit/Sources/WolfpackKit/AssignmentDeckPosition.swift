/// Keep the same assignment through live reordering. If it finishes, show the
/// card that took its place, or the new last card when the deck got shorter.
public struct AssignmentDeckPosition: Equatable, Sendable {
    public let id: String
    public let index: Int
    public let count: Int
    public let previous: String?
    public let next: String?

    public init?(_ ids: [String], selected: String?, replacing oldIDs: [String] = []) {
        guard !ids.isEmpty else { return nil }
        let current = selected.flatMap { ids.firstIndex(of: $0) ?? oldIDs.firstIndex(of: $0) } ?? 0
        index = min(current, ids.count - 1)
        count = ids.count
        id = ids[index]
        previous = index > 0 ? ids[index - 1] : nil
        next = index + 1 < count ? ids[index + 1] : nil
    }

    /// Never commit a short flick or a swipe that the owner is pulling back.
    public static func commits(distance: Double, velocity: Double, width: Double) -> Bool {
        guard width > 0, velocity > -120 else { return false }
        let threshold = min(140, max(88, width * 0.30))
        return distance >= threshold || (distance >= threshold * 0.75 && velocity >= 650)
    }
}
