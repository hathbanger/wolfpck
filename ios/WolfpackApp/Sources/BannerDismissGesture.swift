import SwiftUI

struct BannerDismissGesture: ViewModifier {
    let dismiss: () -> Void

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @GestureState private var offset: CGFloat = 0

    func body(content: Content) -> some View {
        content
            .contentShape(RoundedRectangle(cornerRadius: 12))
            .highPriorityGesture(
                DragGesture(minimumDistance: 12, coordinateSpace: .global)
                    .updating($offset) { value, offset, _ in
                        let movement = value.translation
                        if isUpward(movement) { offset = max(-32, movement.height * 0.65) }
                    }
                    .onEnded { value in
                        guard isUpward(value.translation), value.translation.height <= -28 else { return }
                        withAnimation(reduceMotion ? nil : .easeOut(duration: 0.16)) {
                            dismiss()
                        }
                    }
            )
            .offset(y: reduceMotion ? 0 : offset)
            .transition(reduceMotion ? .identity : .offset(y: -24).combined(with: .opacity))
    }

    private func isUpward(_ movement: CGSize) -> Bool {
        -movement.height > abs(movement.width) * 1.5
    }
}
