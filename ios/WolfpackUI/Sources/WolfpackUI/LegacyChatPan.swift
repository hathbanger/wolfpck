import SwiftUI
import UIKit

extension EnvironmentValues {
    @Entry var chatGesturesCovered = false
}

/// iOS 17 SwiftUI drags can consume a scroll before their direction is known.
/// Filter touches and direction during UIKit recognition so vertical scrolling can start normally.
struct LegacyChatPan: ViewModifier {
    enum Start {
        case anywhere, leading, trailing, interior, transcriptMenu, transcriptReply

        func contains(_ x: CGFloat, width: CGFloat) -> Bool {
            switch self {
            case .anywhere: true
            case .leading: ChatSwipe.startsAtLeft(x)
            case .trailing: ChatSwipe.startsAtRight(x, width: width)
            case .interior: ChatSwipe.startsInInterior(x, width: width)
            case .transcriptMenu: ChatSwipe.startsInMenuHalf(x, width: width)
            case .transcriptReply: ChatSwipe.startsInReplyHalf(x, width: width)
            }
        }
    }

    @Environment(\.chatGesturesCovered) private var covered
    let enabled: Bool
    let start: Start
    let movesRight: Bool
    var changed: (CGFloat) -> Void = { _ in }
    var held: (() -> Void)? = nil
    let ended: (_ distance: CGFloat, _ velocity: CGFloat) -> Void

    func body(content: Content) -> some View {
        content.background {
            if enabled && !covered {
                Attachment(start: start, sign: movesRight ? 1 : -1, changed: changed, held: held, ended: ended)
                    .allowsHitTesting(false)
                    .accessibilityHidden(true)
            }
        }
    }

    private struct Attachment: UIViewRepresentable {
        let start: Start
        let sign: CGFloat
        let changed: (CGFloat) -> Void
        let held: (() -> Void)?
        let ended: (CGFloat, CGFloat) -> Void

        func makeUIView(context: Context) -> PanAnchor {
            PanAnchor()
        }

        func updateUIView(_ view: PanAnchor, context: Context) {
            view.attachment = self
        }

        static func dismantleUIView(_ view: PanAnchor, coordinator: ()) {
            view.attachment = nil
        }
    }

    private final class PanAnchor: UIView, UIGestureRecognizerDelegate {
        var attachment: Attachment? {
            didSet {
                if attachment == nil || oldValue == nil || (attachment?.held == nil) != (oldValue?.held == nil) {
                    attach()
                }
            }
        }
        private var origin = CGPoint.zero
        private lazy var pan: UIPanGestureRecognizer = {
            let recognizer = UIPanGestureRecognizer(target: self, action: #selector(handlePan))
            recognizer.delegate = self
            recognizer.maximumNumberOfTouches = 1
            recognizer.cancelsTouchesInView = false
            return recognizer
        }()
        private lazy var longPress: UILongPressGestureRecognizer = {
            let recognizer = UILongPressGestureRecognizer(target: self, action: #selector(handleHold))
            recognizer.delegate = self
            return recognizer
        }()

        override func didMoveToWindow() {
            super.didMoveToWindow()
            attach()
        }

        private func attach() {
            guard attachment != nil, let window else {
                move(pan, to: nil)
                move(longPress, to: nil)
                return
            }
            // A bubble belongs to its transcript. Edge gestures include the header and composer.
            let scroll = sequence(first: self as UIView, next: { $0.superview })
                .compactMap { $0 as? UIScrollView }.first
            let view = scroll ?? window
            move(pan, to: view)
            move(longPress, to: attachment?.held != nil ? view : nil)
        }

        private func move(_ recognizer: UIGestureRecognizer, to view: UIView?) {
            guard recognizer.view !== view else { return }
            recognizer.view?.removeGestureRecognizer(recognizer)
            view?.addGestureRecognizer(recognizer)
        }

        func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
            guard let attachment, let window, bounds.contains(touch.location(in: self)) else { return false }
            if gestureRecognizer === longPress { return attachment.held != nil }
            let startView: UIView
            switch attachment.start {
            case .transcriptMenu:
                startView = self // The menu anchor covers the transcript viewport, not the composer.
            case .transcriptReply:
                guard let scroll = gestureRecognizer.view as? UIScrollView else { return false }
                startView = scroll // A reply starts on the bubble but splits at the viewport midpoint.
            default:
                startView = window
            }
            let x = touch.location(in: startView).x - startView.bounds.minX
            guard attachment.start.contains(x, width: startView.bounds.width) else { return false }
            origin = touch.location(in: window)
            return true
        }

        override func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
            guard let attachment, let window else { return false }
            if gestureRecognizer === longPress { return true }
            let point = pan.location(in: window)
            return ChatSwipe.isHorizontal((point.x - origin.x) * attachment.sign, vertical: point.y - origin.y)
        }

        func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer,
                               shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool {
            gestureRecognizer === pan && (other.view as? UIScrollView)?.panGestureRecognizer === other
        }

        @objc private func handleHold() {
            if longPress.state == .began { attachment?.held?() }
        }

        @objc private func handlePan() {
            guard let attachment, let window else { return }
            let point = pan.location(in: window)
            let movement = (point.x - origin.x) * attachment.sign
            let distance = ChatSwipe.isHorizontal(movement, vertical: point.y - origin.y) ? movement : 0
            switch pan.state {
            case .began, .changed:
                attachment.changed(distance)
            case .ended:
                attachment.changed(0)
                if distance > 0 { attachment.ended(distance, pan.velocity(in: window).x * attachment.sign) }
            case .cancelled, .failed:
                attachment.changed(0)
            default:
                break
            }
        }
    }
}
