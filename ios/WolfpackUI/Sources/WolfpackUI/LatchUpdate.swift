import SwiftUI

/// A lead relays Latch's permission updates as "Latch · …". The card names Latch, so the text drops the prefix.
struct LatchUpdate: Equatable {
    let text: String

    init?(_ message: String) {
        guard message.hasPrefix("Latch · ") else { return nil }
        let rest = message.dropFirst("Latch · ".count).trimmingCharacters(in: .whitespacesAndNewlines)
        guard !rest.isEmpty else { return nil }
        text = rest
    }
}

struct LatchHeader: View {
    let palette: WolfpackPalette

    var body: some View {
        HStack(spacing: 6) {
            Image(systemName: "key.fill")
                .font(.system(size: 11, weight: .bold))
                .foregroundStyle(palette.canvas)
                .frame(width: 22, height: 22)
                .background(palette.accent, in: Circle())
            Text("Latch").fontWeight(.semibold)
            Text("Permissions").foregroundStyle(palette.quiet)
        }
        .font(WolfpackType.font(13, relativeTo: .caption))
        .foregroundStyle(palette.ink)
        .accessibilityElement(children: .combine)
        .accessibilityLabel("Latch, permissions update")
    }
}
