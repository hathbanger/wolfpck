import SwiftUI
import WolfpackKit
import WolfpackUI

struct RunningWorkCard: View {
    let item: CommandCenterHome.Activity
    let pack: CommandCenterHome.PackCard?
    let server: URL
    let palette: WolfpackPalette
    let active: Bool
    let phase: ChatOpeningPhase?
    let open: () -> Void
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var portrait: URL? {
        guard let host = Bundle.main.object(forInfoDictionaryKey: "WolfpackPortraitHost") as? String,
              !host.isEmpty else { return nil }
        var components = URLComponents()
        components.scheme = "https"
        components.host = host
        var allowed = CharacterSet.alphanumerics
        allowed.insert(charactersIn: "-_")
        let identity = item.pack + "-" + (item.avatarKey ?? item.agent.lowercased())
        guard let handle = identity.addingPercentEncoding(withAllowedCharacters: allowed) else { return nil }
        components.percentEncodedPath = "/" + handle + ".png"
        components.query = "kit=v7&size=96&crop=avatar"
        return components.url
    }

    var body: some View {
        let queued = item.state == "queued"
        let accent = palette.packAccent(pack?.colorTheme)
        Button(action: open) {
            VStack(alignment: .leading, spacing: 10) {
                HStack(spacing: 10) {
                    AsyncImage(url: portrait) { image in image.resizable().scaledToFit() }
                        placeholder: { Image(systemName: "person.crop.circle").foregroundStyle(palette.quiet) }
                        .frame(width: 38, height: 38)
                        .background(palette.packAvatar(pack?.colorTheme), in: Circle()).clipShape(Circle())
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
