import SwiftUI
import UIKit

/// The window is a stationary coordinate space while both SwiftUI surfaces move.
public struct WolfpackNavigationPan: ViewModifier {
    let enabled: Bool
    let opening: Bool?
    let began: (CGFloat) -> Void
    let changed: (CGFloat) -> Void
    let ended: (CGFloat, CGFloat) -> Void
    let cancelled: () -> Void

    public init(enabled: Bool, opening: Bool?, began: @escaping (CGFloat) -> Void,
                changed: @escaping (CGFloat) -> Void,
                ended: @escaping (CGFloat, CGFloat) -> Void, cancelled: @escaping () -> Void) {
        self.enabled = enabled
        self.opening = opening
        self.began = began
        self.changed = changed
        self.ended = ended
        self.cancelled = cancelled
    }

    public func body(content: Content) -> some View {
        content.background {
            Attachment(config: self)
                .allowsHitTesting(false)
                .accessibilityHidden(true)
        }
    }

    private struct Attachment: UIViewRepresentable {
        let config: WolfpackNavigationPan
        func makeUIView(context: Context) -> PanAnchor { PanAnchor() }
        func updateUIView(_ view: PanAnchor, context: Context) { view.config = config }
        static func dismantleUIView(_ view: PanAnchor, coordinator: ()) { view.config = nil }
    }

    private final class PanAnchor: UIView, UIGestureRecognizerDelegate {
        var config: WolfpackNavigationPan? {
            didSet {
                if config?.enabled != oldValue?.enabled { attach() }
            }
        }
        private var origin = CGPoint.zero
        private var canOpen = false
        private var canClose = false
        private lazy var pan: UIPanGestureRecognizer = {
            let recognizer = UIPanGestureRecognizer(target: self, action: #selector(handlePan))
            recognizer.delegate = self
            recognizer.maximumNumberOfTouches = 1
            return recognizer
        }()

        override func didMoveToWindow() {
            super.didMoveToWindow()
            attach()
        }

        private func attach() {
            let target = config?.enabled == true ? window : nil
            guard pan.view !== target else { return }
            pan.view?.removeGestureRecognizer(pan)
            target?.addGestureRecognizer(pan)
        }

        func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
            guard let config, config.enabled, let window, bounds.contains(touch.location(in: self)) else { return false }
            // While settling, either direction can take over. Keep reply exclusions directional.
            canOpen = config.opening != false && !NavigationPanExclusion.blocks(touch, opening: true, in: window)
            canClose = config.opening != true && !NavigationPanExclusion.blocks(touch, opening: false, in: window)
            guard canOpen || canClose else { return false }
            if let hit = touch.view {
                for view in sequence(first: hit, next: { $0.superview }) {
                    if view is any UITextInput || view is UISlider { return false }
                    if let scroll = view as? UIScrollView, scroll.isScrollEnabled,
                       scroll.alwaysBounceHorizontal || scroll.contentSize.width > scroll.bounds.width + 1 {
                        return false
                    }
                }
            }
            origin = touch.location(in: window)
            return true
        }

        override func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
            guard let window else { return false }
            let point = pan.location(in: window)
            let dx = point.x - origin.x
            let dy = point.y - origin.y
            return (canOpen && ChatSwipe.isHorizontal(dx, vertical: dy))
                || (canClose && ChatSwipe.isHorizontal(-dx, vertical: dy))
        }

        func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer,
                               shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool {
            // UIKit scroll and SwiftUI's bubble drags can begin before their direction resolves.
            // Our own direction filter and the explicit exclusions decide whether navigation moves.
            true
        }

        @objc private func handlePan() {
            guard let config, let window else { return }
            let distance = pan.location(in: window).x - origin.x
            switch pan.state {
            case .began:
                config.began(distance)
            case .changed:
                config.changed(distance)
            case .ended:
                config.ended(distance, pan.velocity(in: window).x)
            case .cancelled, .failed:
                config.cancelled()
            default:
                break
            }
        }
    }
}

/// Opt-out regions for SwiftUI controls that do not expose their own UIKit hit view.
struct NavigationPanExclusion: UIViewRepresentable {
    var openingOnly = false

    func makeUIView(context: Context) -> Marker { Marker() }
    func updateUIView(_ view: Marker, context: Context) { view.openingOnly = openingOnly }

    @MainActor private static let markers = NSHashTable<Marker>.weakObjects()

    @MainActor static func blocks(_ touch: UITouch, opening: Bool, in window: UIWindow) -> Bool {
        markers.allObjects.contains { marker in
            guard marker.window === window, !marker.openingOnly || opening,
                  marker.bounds.contains(touch.location(in: marker)) else { return false }
            // Lazy scroll content can remain attached after it leaves the viewport.
            return !sequence(first: marker as UIView, next: { $0.superview }).contains {
                $0.isHidden || ($0.clipsToBounds && !$0.bounds.contains(touch.location(in: $0)))
            }
        }
    }

    final class Marker: UIView {
        var openingOnly = false
        override func didMoveToWindow() {
            super.didMoveToWindow()
            if window == nil { NavigationPanExclusion.markers.remove(self) }
            else { NavigationPanExclusion.markers.add(self) }
        }
    }
}
