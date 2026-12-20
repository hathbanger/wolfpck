import SwiftUI

/// Presents a Pack surface at the edge of the workspace while keeping the current chat in place.
public struct WolfpackPanel<Panel: View>: ViewModifier {
    @Binding private var isPresented: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @GestureState private var reveal: CGFloat = 0
    @GestureState private var retreat: CGFloat = 0
    @State private var legacyReveal: CGFloat = 0
    @State private var legacyRetreat: CGFloat = 0

    private let edge: Edge
    private let maxWidth: CGFloat
    private let inset: CGFloat
    private let palette: WolfpackPalette
    private let edgeSwipe: Bool
    private let openingReveal: CGFloat?
    private let panel: () -> Panel

    public init(
        isPresented: Binding<Bool>, palette: WolfpackPalette, edge: Edge = .leading,
        maxWidth: CGFloat = 360, inset: CGFloat = 40, edgeSwipe: Bool = false,
        openingReveal: CGFloat? = nil, @ViewBuilder panel: @escaping () -> Panel
    ) {
        _isPresented = isPresented
        self.palette = palette
        self.edge = edge
        self.maxWidth = maxWidth
        self.inset = inset
        self.edgeSwipe = edgeSwipe
        self.openingReveal = openingReveal
        self.panel = panel
    }

    // A caller can drive the reveal from its own touch region without changing swipe-to-close.
    private var opensFromScreenEdge: Bool { edgeSwipe && openingReveal == nil }

    public func body(content: Content) -> some View {
        content
            .modifier(LegacyChatPan(enabled: opensFromScreenEdge && ChatSwipe.usesLegacyPan && !isPresented,
                                    start: .leading, movesRight: true,
                                    changed: { legacyReveal = $0 },
                                    ended: { distance, _ in
                if distance >= ChatSwipe.edgeCommitDistance { isPresented = true }
            }))
            .allowsHitTesting(!isPresented)
            .accessibilityHidden(isPresented)
            .transformEnvironment(\.chatGesturesCovered) { $0 = $0 || isPresented }
            .overlay {
                GeometryReader { geometry in
                    let width = min(maxWidth, max(0, geometry.size.width - inset))
                    let opening = openingReveal ?? max(reveal, legacyReveal)
                    let exposed = max(0, min(width, isPresented ? width + retreat - legacyRetreat : opening))
                    if isPresented || opening > 0 {
                        backdrop(visibility: exposed / max(width, 1))
                        panel()
                            .frame(width: width)
                            .frame(maxHeight: .infinity)
                            .background(palette.rail.ignoresSafeArea())
                            .overlay(alignment: edge == .leading ? .trailing : .leading) {
                                Rectangle().fill(palette.line).frame(width: 1).ignoresSafeArea(edges: .vertical)
                            }
                            .modifier(LegacyChatPan(enabled: edgeSwipe && ChatSwipe.usesLegacyPan && isPresented,
                                                    start: .anywhere, movesRight: false,
                                                    changed: { legacyRetreat = $0 },
                                                    ended: { distance, velocity in
                                if distance > 68 || distance + velocity * 0.15 > 120 { isPresented = false }
                            }))
                            .offset(x: reduceMotion ? 0 : (width - exposed) * (edge == .leading ? -1 : 1))
                            .frame(maxWidth: .infinity, alignment: edge == .leading ? .leading : .trailing)
                            .simultaneousGesture(closingSwipe, including: edgeSwipe && !ChatSwipe.usesLegacyPan ? .all : .subviews)
                            .accessibilityAction(.escape) { isPresented = false }
                            .transition(reduceMotion ? .opacity : .move(edge: edge))
                    }
                }
                .background {
                    if isPresented {
                        NavigationPanExclusion().allowsHitTesting(false).accessibilityHidden(true)
                    }
                }
                .allowsHitTesting(isPresented)
                .accessibilityHidden(!isPresented)
                .animation(reduceMotion ? .easeOut(duration: 0.12) : .spring(response: 0.34, dampingFraction: 0.86),
                           value: isPresented)
            }
            .simultaneousGesture(openingSwipe, including: opensFromScreenEdge && !ChatSwipe.usesLegacyPan ? .all : .subviews)
    }

    private func backdrop(visibility: CGFloat) -> some View {
        Color.black.opacity((palette.dark ? 0.46 : 0.22) * visibility)
            .ignoresSafeArea()
            .onTapGesture { isPresented = false }
            .accessibilityHidden(true)
    }

    private var openingSwipe: some Gesture {
        DragGesture(minimumDistance: 14)
            .updating($reveal) { value, state, _ in
                if opensFromEdge(value) { state = value.translation.width }
            }
            .onEnded { value in
                if opensFromEdge(value) && value.translation.width >= ChatSwipe.edgeCommitDistance {
                    isPresented = true
                }
            }
    }

    private func opensFromEdge(_ value: DragGesture.Value) -> Bool {
        !isPresented && ChatSwipe.startsAtLeft(value.startLocation.x)
            && ChatSwipe.isHorizontal(value.translation.width, vertical: value.translation.height)
    }

    private var closingSwipe: some Gesture {
        DragGesture(minimumDistance: 14)
            .updating($retreat) { value, state, _ in
                if -value.translation.width > abs(value.translation.height) * 1.5 { state = value.translation.width }
            }
            .onEnded { value in
                if -value.translation.width > abs(value.translation.height) * 1.5
                    && (value.translation.width < -68 || value.predictedEndTranslation.width < -120) {
                    isPresented = false
                }
            }
    }
}
