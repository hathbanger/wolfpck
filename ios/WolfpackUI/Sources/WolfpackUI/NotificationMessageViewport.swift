import CoreGraphics
import Foundation

/// Lazy transcript rows can be laid out before they are on screen.
enum NotificationMessageViewport {
    static func visibleRequest(_ request: UUID?, row: CGRect, viewport: CGRect?) -> UUID? {
        guard let viewport, !row.isEmpty, !viewport.isEmpty, !row.intersection(viewport).isEmpty else { return nil }
        return request
    }
}
