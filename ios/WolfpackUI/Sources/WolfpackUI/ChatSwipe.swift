import Foundation

/// Start positions are measured in the full chat, not relative to a message bubble.
enum ChatSwipe {
    static let space = "wolfpack-chat-swipes"
    static let edgeWidth: CGFloat = 32
    static let edgeCommitDistance: CGFloat = 68

    static var usesLegacyPan: Bool {
        if #available(iOS 18, *) { return false }
        return true
    }

    static func startsAtLeft(_ x: CGFloat) -> Bool {
        x >= 0 && x < edgeWidth
    }

    static func startsAtRight(_ x: CGFloat, width: CGFloat) -> Bool {
        width > 2 * edgeWidth && x > width - edgeWidth && x <= width
    }

    static func startsInInterior(_ x: CGFloat, width: CGFloat) -> Bool {
        width > 2 * edgeWidth && x >= edgeWidth && x <= width - edgeWidth
    }

    static func startsInMenuHalf(_ x: CGFloat, width: CGFloat) -> Bool {
        x >= 0 && x < width / 2
    }

    static func startsInReplyHalf(_ x: CGFloat, width: CGFloat) -> Bool {
        x >= width / 2 && startsInInterior(x, width: width)
    }

    static func isHorizontal(_ distance: CGFloat, vertical: CGFloat) -> Bool {
        distance > abs(vertical) * 1.5
    }
}
