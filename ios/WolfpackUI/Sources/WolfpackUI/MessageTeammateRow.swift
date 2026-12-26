import SwiftUI

/// One tap picks who receives a message. The existing Send to agent composer still reviews and sends it.
struct MessageTeammateRow: View {
    let members: [WolfpackMember]
    let palette: WolfpackPalette
    let choose: (WolfpackMember) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text("Send to a teammate")
                .font(WolfpackType.font(13, relativeTo: .footnote, weight: .semibold))
                .foregroundStyle(palette.quiet)
                .padding(.horizontal, 10)
                .accessibilityAddTraits(.isHeader)
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    ForEach(members) { member in
                        Button { choose(member) } label: {
                            HStack(spacing: 7) {
                                WolfpackFace(color: member.color, glasses: member.glasses)
                                    .frame(width: 28, height: 28)
                                    .accessibilityHidden(true)
                                Text(member.name)
                                    .font(WolfpackType.font(14, relativeTo: .subheadline))
                                    .lineLimit(1)
                            }
                            .padding(.horizontal, 11)
                            .frame(minHeight: 44)
                            .background(palette.ink.opacity(0.05), in: Capsule())
                            .contentShape(Capsule())
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("Send to " + member.name)
                    }
                }
            }
        }
    }
}
