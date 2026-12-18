import SwiftUI

public struct WolfpackConsultationParticipant: Identifiable, Sendable, Equatable {
    public let id: String
    public let member: WolfpackMember
    public let state: WolfpackChatEntry.TeammateState
    public let canOpenReply: Bool

    public init(id: String, member: WolfpackMember, state: WolfpackChatEntry.TeammateState, canOpenReply: Bool) {
        self.id = id
        self.member = member
        self.state = state
        self.canOpenReply = canOpenReply
    }
}

struct ConsultationRound: View {
    let participants: [WolfpackConsultationParticipant]
    let palette: WolfpackPalette
    let openReply: (String) -> Void

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var expanded: Bool

    init(participants: [WolfpackConsultationParticipant], palette: WolfpackPalette, expanded: Bool,
         openReply: @escaping (String) -> Void) {
        self.participants = participants
        self.palette = palette
        self.openReply = openReply
        _expanded = State(initialValue: expanded)
    }

    private var title: String {
        let names = participants.map(\.member.name)
        return names.count <= 2 ? names.formatted(.list(type: .and)) : "\(names.count) teammates"
    }

    private var status: String {
        let replies = participants.count { $0.state == .replied }
        if replies == 0 && participants.allSatisfy({ $0.state == .ended }) { return "No replies" }
        if replies == participants.count { return replies == 1 ? "1 reply" : "\(replies) replies" }
        return "\(replies) of \(participants.count) replies"
    }

    var body: some View {
        VStack(spacing: 0) {
            Button {
                withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.18)) { expanded.toggle() }
            } label: {
                HStack(spacing: 10) {
                    HStack(spacing: -7) {
                        ForEach(participants.prefix(3)) { avatar($0.member) }
                    }
                    .accessibilityHidden(true)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(title).fontWeight(.semibold).foregroundStyle(palette.ink)
                        Text(status).foregroundStyle(palette.quiet)
                            .contentTransition(.numericText())
                    }
                    Spacer(minLength: 4)
                    Image(systemName: "chevron.down")
                        .rotationEffect(.degrees(expanded ? 180 : 0))
                        .foregroundStyle(palette.quiet)
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 8)
                .frame(minHeight: 44)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(title)
            .accessibilityValue(status)
            .accessibilityHint(expanded ? "Hide teammate details" : "Show teammate details")
            .accessibilityIdentifier("consultation-round")

            if expanded {
                ForEach(participants) { participant in
                    Rectangle().fill(palette.line).frame(height: 1).padding(.horizontal, 12)
                    if participant.canOpenReply {
                        Button { openReply(participant.id) } label: { row(participant) }
                            .buttonStyle(.plain)
                            .accessibilityLabel("Read reply from \(participant.member.name)")
                    } else {
                        row(participant)
                            .accessibilityElement(children: .combine)
                    }
                }
            }
        }
        .font(WolfpackType.font(13, relativeTo: .subheadline))
        .frame(maxWidth: 350)
        .background(palette.surface, in: RoundedRectangle(cornerRadius: 16))
        .overlay { RoundedRectangle(cornerRadius: 16).strokeBorder(palette.line).allowsHitTesting(false) }
    }

    private func row(_ participant: WolfpackConsultationParticipant) -> some View {
        HStack(spacing: 9) {
            avatar(participant.member).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(participant.member.name).fontWeight(.semibold).foregroundStyle(palette.ink)
                Text(participant.state.rawValue).foregroundStyle(palette.quiet)
            }
            Spacer(minLength: 4)
            if participant.canOpenReply {
                Image(systemName: "arrow.up.right").foregroundStyle(palette.accent)
                    .accessibilityHidden(true)
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 7)
        .frame(minHeight: 44)
        .contentShape(Rectangle())
    }

    private func avatar(_ member: WolfpackMember) -> some View {
        WolfpackFace(color: member.color, glasses: member.glasses)
            .frame(width: 24, height: 24)
    }
}
