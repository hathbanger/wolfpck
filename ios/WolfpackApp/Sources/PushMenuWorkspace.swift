import SwiftUI
import UIKit
import WolfpackUI

enum PushMenuRoute { case home, chat, menu }

struct PushMenuRequest: Equatable {
    enum Destination: Equatable { case open, close, synchronize }
    let destination: Destination
    private let id = UUID()
}

/// The two surfaces share a seam, not a drawer width. Only this view samples animation frames.
struct PushMenuWorkspace<Menu: View, Chat: View>: View {
    let route: PushMenuRoute
    let allowsDrag: Bool
    let request: PushMenuRequest?
    @Binding var inMotion: Bool
    let setMenuOpen: (Bool) -> Void
    let gestureBegan: () -> Void
    let menuBottomSurface: Color?
    let menu: Menu
    let chat: Chat

    @State private var motion = PushMenuMotion()
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        GeometryReader { proxy in
            let width = proxy.size.width
            let height = proxy.size.height
            let home = route == .home
            let reveal = motion.progress * width
            let visibleMenuWidth = home ? width : max(0, min(width, reveal))
            let menuInteractive = home || (route == .menu && !motion.isMoving)
            let chatInteractive = route == .chat && !motion.isMoving

            ZStack(alignment: .topLeading) {
                // The window recognizer can re-grab while neither surface accepts new taps.
                Color.clear.contentShape(Rectangle()).accessibilityHidden(true)
                menu
                    .frame(width: width, height: height)
                    .offset(x: home ? 0 : reveal - width)
                    .allowsHitTesting(menuInteractive)
                    .accessibilityHidden(!menuInteractive)

                if !home {
                    chat
                        .frame(width: width, height: height)
                        .offset(x: reveal)
                        .allowsHitTesting(chatInteractive)
                        .accessibilityHidden(!chatInteractive)
                }
            }
            .frame(width: width, height: height, alignment: .topLeading)
            .clipped()
            .background(alignment: .bottomLeading) {
                // The panes are clipped to the interactive viewport. Paint the menu's
                // home-indicator area outside that clip, following the same moving seam.
                if let menuBottomSurface, visibleMenuWidth > 0 {
                    Color.clear.frame(width: visibleMenuWidth, height: 1)
                        .background { menuBottomSurface.ignoresSafeArea(.container, edges: .bottom) }
                        .allowsHitTesting(false)
                        .accessibilityHidden(true)
                }
            }
            // Once Chats is open, sideways swipes belong to its lists. Only a tap opens a chat;
            // a finger can still catch the surfaces while they settle.
            .modifier(WolfpackNavigationPan(enabled: allowsDrag && !home && width > 0 && (route == .chat || motion.isMoving),
                                            opening: motion.isSettling ? nil : route == .chat) { value in
                motion.begin(translation: value, width: width)
                inMotion = true
                gestureBegan()
            } changed: { value in
                motion.track(translation: value, width: width)
            } ended: { value, velocity in
                guard let open = motion.release(translation: value, velocity: velocity, width: width) else { return }
                settle(open: open, velocity: velocity, width: width)
            } cancelled: {
                if motion.isMoving && !motion.isSettling { settle(open: route == .menu, width: width) }
            })
            .background {
                PushMenuDisplayLink(active: motion.isSettling) { timestamp in
                    if let open = motion.tick(at: timestamp, reduceMotion: reduceMotion) { commit(open) }
                }
                .allowsHitTesting(false)
                .accessibilityHidden(true)
            }
            .onChange(of: request) { _, request in
                switch request?.destination {
                case .open: if route == .chat { settle(open: true, width: width) }
                case .close: if route == .menu { settle(open: false, width: width) }
                case .synchronize: synchronize()
                case nil: break
                }
            }
        }
        .onAppear(perform: synchronize)
        .onChange(of: route) { synchronize() }
        .onChange(of: allowsDrag) { _, allowed in
            guard !allowed else { return }
            // A released pan or accepted menu selection already has an endpoint.
            // Commit it if the scene goes inactive; cancel only a still-tracking pan.
            if let endpoint = motion.tick(at: CACurrentMediaTime(), reduceMotion: true) {
                commit(endpoint)
            } else {
                synchronize()
            }
        }
        .onChange(of: reduceMotion) { _, reduced in
            if reduced, let open = motion.tick(at: CACurrentMediaTime(), reduceMotion: true) { commit(open) }
        }
    }

    private func settle(open: Bool, velocity: CGFloat = 0, width: CGFloat) {
        inMotion = true
        if let endpoint = motion.settle(open: open, velocity: velocity, width: width,
                                        now: CACurrentMediaTime(), reduceMotion: reduceMotion || !allowsDrag) { commit(endpoint) }
    }

    private func commit(_ open: Bool) {
        if open != (route == .menu) { setMenuOpen(open) }
        inMotion = false
    }

    private func synchronize() {
        motion = PushMenuMotion(open: route == .menu)
        inMotion = false
    }
}

/// No implicit SwiftUI animation: the screen and the next finger sample read the same value.
private struct PushMenuDisplayLink: UIViewRepresentable {
    let active: Bool
    let tick: (TimeInterval) -> Void

    func makeUIView(context: Context) -> Clock { Clock() }
    func updateUIView(_ view: Clock, context: Context) { view.configure(active: active, tick: tick) }
    static func dismantleUIView(_ view: Clock, coordinator: ()) { view.configure(active: false, tick: nil) }

    final class Clock: UIView {
        private var link: CADisplayLink?
        private var tick: ((TimeInterval) -> Void)?

        func configure(active: Bool, tick: ((TimeInterval) -> Void)?) {
            self.tick = active ? tick : nil
            updateLink()
        }

        override func didMoveToWindow() {
            super.didMoveToWindow()
            updateLink()
        }

        private func updateLink() {
            if window != nil && tick != nil {
                guard link == nil else { return }
                let link = CADisplayLink(target: self, selector: #selector(frame(_:)))
                link.add(to: .main, forMode: .common)
                self.link = link
            } else {
                link?.invalidate()
                link = nil
            }
        }

        @objc private func frame(_ link: CADisplayLink) { tick?(link.targetTimestamp) }
    }
}
