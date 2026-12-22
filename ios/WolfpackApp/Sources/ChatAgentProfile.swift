import SwiftUI
import WolfpackKit
import WolfpackUI

struct ChatAgentProfile: View {
    let agent: Agent
    let member: WolfpackMember
    let pack: WolfpackKit.Pack
    let server: URL
    let snapshot: PackSnapshot
    let members: [WolfpackMember]
    let palette: WolfpackPalette
    let close: () -> Void
    let details: (() -> Void)?

    private var accent: Color { palette.packAccent(pack.colorTheme) }

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Button(action: close) {
                    Image(systemName: "chevron.backward")
                        .frame(width: 44, height: 44)
                        .background(palette.surface, in: Circle())
                }
                .accessibilityLabel("Back to chat")
                Spacer()
                if let details {
                    Menu {
                        Button("Agent details", systemImage: "person.text.rectangle", action: details)
                    } label: {
                        Image(systemName: "ellipsis").frame(width: 44, height: 44)
                            .background(palette.surface, in: Circle())
                    }
                    .accessibilityLabel("Profile options")
                }
            }
            .font(.headline)
            .padding(.horizontal, 20)
            .padding(.vertical, 6)

            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    portrait
                    VStack(alignment: .leading, spacing: 9) {
                        HStack(spacing: 7) {
                            PackHeaderIcon(url: PackHome.iconURL(icon: pack.icon, server: server), size: 16)
                            Text(pack.name)
                        }
                        .font(WolfpackType.font(15, relativeTo: .subheadline, weight: .semibold))
                        .foregroundStyle(accent)
                        Text(member.name)
                            .font(WolfpackType.font(48, relativeTo: .largeTitle, weight: .bold))
                            .accessibilityAddTraits(.isHeader)
                        if let intro = agent.description?.trimmingCharacters(in: .whitespacesAndNewlines), !intro.isEmpty {
                            Text(intro)
                                .font(WolfpackType.font(19, relativeTo: .body))
                                .foregroundStyle(palette.quiet)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }
                    .padding(.top, 22)
                    Rectangle().fill(palette.line).frame(height: 1)
                        .padding(.vertical, 26)
                    currentWork
                }
                .frame(maxWidth: 560, alignment: .leading)
                .padding(.horizontal, 24)
                .padding(.bottom, 32)
                .frame(maxWidth: .infinity)
            }
        }
        .buttonStyle(.plain)
        .foregroundStyle(palette.ink)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(palette.canvas.ignoresSafeArea())
        .accessibilityAction(.escape, close)
    }

    private var portrait: some View {
        ZStack {
            RoundedRectangle(cornerRadius: 28)
                .fill(RadialGradient(colors: [accent.opacity(0.24), palette.surface],
                                     center: .center, startRadius: 4, endRadius: 210))
            ForEach([124, 180, 246], id: \.self) { diameter in
                Circle().strokeBorder(accent.opacity(0.14), lineWidth: 1)
                    .frame(width: CGFloat(diameter), height: CGFloat(diameter))
            }
            WolfpackFace(color: member.color, glasses: member.glasses)
                .frame(width: 96, height: 96)
        }
        .frame(maxWidth: .infinity)
        .frame(height: 180)
        .clipShape(RoundedRectangle(cornerRadius: 28))
        .padding(.top, 12)
        .accessibilityHidden(true)
    }

    private var currentWork: some View {
        let sections = PackWorkItem.grouped(snapshot: snapshot, members: members, fromPersonalChats: true)
        let priority: [PackWorkItem.Section] = [.active, .queued, .attention]
        let item = priority.lazy.compactMap { section in
            sections[section]?.first { $0.member.id == member.id }
        }.first
        let paused = snapshot.raw[.pack]?["paused"]
        return VStack(alignment: .leading, spacing: 10) {
            Label("Current work", systemImage: "waveform.path")
                .font(WolfpackType.font(16, relativeTo: .headline, weight: .semibold))
                .foregroundStyle(palette.quiet)
                .accessibilityAddTraits(.isHeader)
            if let item {
                Text(item.title)
                    .font(WolfpackType.font(23, relativeTo: .title2, weight: .semibold))
                Text(paused?.bool == true || paused?.number == 1 ? "Pack paused" : item.status)
                    .font(WolfpackType.font(15, relativeTo: .subheadline))
                    .foregroundStyle(accent)
            } else {
                Text("No current assignments")
                    .font(WolfpackType.font(18, relativeTo: .body))
                    .foregroundStyle(palette.quiet)
            }
        }
    }
}
