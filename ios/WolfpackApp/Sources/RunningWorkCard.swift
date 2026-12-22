import SwiftUI
import WolfpackKit
import WolfpackUI

struct RunningWorkCard: View {
    let item: CommandCenterHome.Activity
    let pack: CommandCenterHome.PackCard?
    let member: MobileNavigation.Contact?
    let server: URL
    let palette: WolfpackPalette
    let active: Bool
    let phase: ChatOpeningPhase?
    let open: () -> Void
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let queued = item.state == "queued"
        let accent = palette.packAccent(pack?.colorTheme)
        Button(action: open) {
            VStack(alignment: .leading, spacing: 10) {
                HStack(spacing: 10) {
                    WolfpackFace(color: member?.color ?? "coral", glasses: member?.glasses ?? false)
                        .frame(width: 30, height: 30)
                        .frame(width: 38, height: 38)
                        .background(palette.packAvatar(pack?.colorTheme), in: Circle())
                        .padding([.trailing, .bottom], 4)
                        .overlay(alignment: .bottomTrailing) {
                            PackHeaderIcon(url: PackHome.iconURL(icon: pack?.icon, server: server), size: 12)
                                .frame(width: 20, height: 20).background(palette.surface, in: Circle())
                                .overlay { Circle().strokeBorder(accent) }
                        }.accessibilityHidden(true)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(item.agent).font(.subheadline.weight(.semibold))
                        Text(item.packName).font(.caption).foregroundStyle(palette.quiet)
                    }
                    Spacer()
                    ChatOpeningIndicator(phase: phase, palette: palette)
                }
                Text(item.summary ?? item.title)
                    .font(WolfpackType.font(17, relativeTo: .headline, weight: .semibold))
                    .lineLimit(3)
                HStack(spacing: 5) {
                    Image(systemName: queued ? "clock" : "waveform")
                        .symbolEffect(.variableColor.iterative, isActive: active && !reduceMotion && item.state == "running")
                        .foregroundStyle(accent).accessibilityHidden(true)
                    Text(queued ? "Queued" : (item.state == "claimed" ? "Starting" : "Working"))
                    if item.at > 0 { Text("·"); Text(item.date.formatted(.relative(presentation: .named))) }
                }.font(.caption).foregroundStyle(palette.quiet)
            }
            .frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .contextMenu { Button("Open conversation", systemImage: "bubble.left", action: open) }
        .chatOpeningAccessibility(phase)
        .accessibilityIdentifier("active-work-item-" + item.id)
    }
}
