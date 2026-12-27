import Foundation

/// Which owner messages continue a run, so the transcript names the sender once.
public enum SenderRun {
    public enum Turn: Equatable, Sendable {
        /// A message from the owner.
        case owner(Date?)
        /// A status row that is not a message, so it leaves the run open.
        case status
        /// Anything else ends the run.
        case other
    }

    /// Owner messages further apart than this start a new run.
    public static let gap: TimeInterval = 10 * 60

    /// The ids of owner messages that follow another one in the same run.
    public static func continuations<Item>(_ items: [Item], id: (Item) -> String, turn: (Item) -> Turn,
                                           calendar: Calendar = .autoupdatingCurrent) -> Set<String> {
        var result: Set<String> = []
        var open = false
        var last: Date?
        for item in items {
            switch turn(item) {
            case .owner(let date):
                var continues = open
                if continues, let last, let date {
                    continues = date.timeIntervalSince(last) <= gap && calendar.isDate(date, inSameDayAs: last)
                }
                if continues {
                    result.insert(id(item))
                    if let date { last = date }
                } else {
                    last = date
                }
                open = true
            case .status:
                break
            case .other:
                open = false
            }
        }
        return result
    }
}
