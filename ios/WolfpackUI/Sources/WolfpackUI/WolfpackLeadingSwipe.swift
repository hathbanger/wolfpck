import SwiftUI

/// A completed rightward swipe starting at the left screen edge.
public struct WolfpackLeadingSwipe: ViewModifier {
    let enabled: Bool
    let action: () -> Void

    public init(enabled: Bool = true, action: @escaping () -> Void) {
        self.enabled = enabled
        self.action = action
    }

    public func body(content: Content) -> some View {
        content.modifier(LegacyChatPan(enabled: enabled, start: .leading, movesRight: true) { distance, _ in
            if distance >= ChatSwipe.edgeCommitDistance { action() }
        })
    }
}
