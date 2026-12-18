import SwiftUI

public struct WolfpackPackOption: Identifiable, Sendable {
    public let id: String
    public let name: String
    public let unread: Int
    public let iconURL: URL?

    public init(id: String, name: String, unread: Int = 0, iconURL: URL? = nil) {
        self.id = id
        self.name = name
        self.unread = unread
        self.iconURL = iconURL
    }
}

public struct WolfpackPackPicker: View {
    private let packs: [WolfpackPackOption]
    private let selectedPack: String?
    private let theme: String
    private let select: (String) -> Void
    private let openingPack: String?
    private let error: String?
    private let close: () -> Void
    private let createPack: (() -> Void)?
    private let openHome: (() -> Void)?

    @Environment(\.colorScheme) private var colorScheme

    public init(
        packs: [WolfpackPackOption], selectedPack: String?, theme: String = "system",
        close: @escaping () -> Void, select: @escaping (String) -> Void,
        openingPack: String? = nil, error: String? = nil,
        createPack: (() -> Void)? = nil, openHome: (() -> Void)? = nil
    ) {
        self.packs = packs
        self.selectedPack = selectedPack
        self.theme = theme
        self.close = close
        self.select = select
        self.openingPack = openingPack
        self.error = error
        self.createPack = createPack
        self.openHome = openHome
    }

    public var body: some View {
        let palette = WolfpackPalette.resolve(theme, scheme: colorScheme)
        VStack(spacing: 0) {
            HStack(spacing: 8) {
                Text("Switch Pack")
                    .font(WolfpackType.font(22, relativeTo: .title2, weight: .semibold))
                    .accessibilityAddTraits(.isHeader)
                Spacer(minLength: 0)
                Button(action: close) {
                    Image(systemName: "xmark")
                        .frame(width: 44, height: 44)
                        .contentShape(Rectangle())
                }
                .accessibilityLabel("Close Pack picker")
                .buttonStyle(.plain)
            }
            .padding(.leading, 20)
            .padding(.trailing, 10)
            .frame(minHeight: 53)
            .overlay(alignment: .bottom) { Rectangle().fill(palette.line).frame(height: 1) }
            if let openHome {
                Button(action: openHome) {
                    Label("Command Center", systemImage: "rectangle.grid.2x2")
                        .font(WolfpackType.font(15, relativeTo: .body, weight: .semibold))
                        .padding(.horizontal, 12)
                        .frame(maxWidth: .infinity, minHeight: 48, alignment: .leading)
                        .background(palette.surface, in: RoundedRectangle(cornerRadius: 12))
                }
                .buttonStyle(.plain)
                .padding(.horizontal, 20)
                .padding(.top, 12)
                .frame(maxWidth: 560)
            }
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    VStack(spacing: 0) {
                        ForEach(packs) { pack in
                            Button { select(pack.id) } label: {
                                row(pack, opening: pack.id == openingPack, checked: pack.id == selectedPack, palette: palette)
                            }
                            .buttonStyle(.plain)
                            .accessibilityAddTraits(pack.id == selectedPack ? .isSelected : [])
                            .accessibilityValue(pack.id == openingPack ? "Opening" : ChatUnreadBadge.label(pack.unread))
                        }
                    }
                    .background(palette.surface, in: RoundedRectangle(cornerRadius: 16))
                    .overlay { RoundedRectangle(cornerRadius: 16).strokeBorder(palette.line) }
                    if let createPack {
                        Button(action: createPack) {
                            Label("Create a Pack", systemImage: "plus")
                                .font(WolfpackType.font(15, relativeTo: .body, weight: .semibold))
                                .padding(.horizontal, 12)
                                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                                .background(palette.surface, in: RoundedRectangle(cornerRadius: 12))
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .foregroundStyle(palette.accent)
                    }
                    if let error { Text(error).font(.footnote).foregroundStyle(palette.quiet) }
                }
                .padding(20)
                .frame(maxWidth: 560)
                .frame(maxWidth: .infinity)
            }
        }
        .foregroundStyle(palette.ink)
        .background(palette.rail.ignoresSafeArea())
    }

    private func row(_ pack: WolfpackPackOption, opening: Bool, checked: Bool, palette: WolfpackPalette) -> some View {
        HStack(spacing: 10) {
            PackHeaderIcon(url: pack.iconURL).foregroundStyle(palette.quiet)
            Text(pack.name)
            Spacer()
            ChatUnreadBadge(count: pack.unread, palette: palette)
            if opening {
                WolfpackLoadingDots(palette: palette)
            } else if checked {
                Image(systemName: "checkmark").foregroundStyle(palette.accent)
            }
        }
        .font(WolfpackType.font(15, relativeTo: .body))
        .padding(.horizontal, 12)
        .frame(minHeight: 44)
        .contentShape(Rectangle())
    }
}
