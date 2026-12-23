import SwiftUI
import WolfpackKit

struct AgentTagsUnavailable: LocalizedError {
    var errorDescription: String? { "Agent tags aren’t available in this chat. Remove the tag to send." }
}

struct AgentMentionPicker: View {
    let members: [WolfpackMember]
    let palette: WolfpackPalette
    let pick: (WolfpackMember) -> Void
    let close: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 0) {
                Text("Tag for reference. This won’t message the agent.")
                    .font(WolfpackType.font(13, relativeTo: .caption))
                    .foregroundStyle(palette.quiet)
                    .frame(maxWidth: .infinity, alignment: .leading)
                Button(action: close) {
                    Image(systemName: "xmark")
                        .font(.system(size: 12, weight: .medium))
                        .foregroundStyle(palette.quiet)
                        .frame(width: 44, height: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Close agent list")
            }
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 0) {
                    ForEach(members) { member in
                        Button { pick(member) } label: {
                            HStack(spacing: 8) {
                                WolfpackFace(color: member.color, glasses: member.glasses)
                                    .frame(width: 26, height: 26)
                                    .accessibilityHidden(true)
                                Text(member.name)
                                    .font(WolfpackType.font(16, relativeTo: .body, weight: .semibold))
                                    .foregroundStyle(palette.ink)
                                    .lineLimit(2)
                            }
                            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("Tag " + member.name)
                        .accessibilityHint("Adds a reference to your message. It does not message the agent.")
                    }
                }
            }
            .frame(maxHeight: min(CGFloat(members.count) * 48, 192))
            .scrollBounceBehavior(.basedOnSize)
        }
        .padding(.leading, 10)
        .background(palette.bubble, in: RoundedRectangle(cornerRadius: 17))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("agent-mention-picker")
    }
}
