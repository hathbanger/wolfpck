import SwiftUI
import WolfpackUI

struct PackIconPicker: View {
    let current: String?
    let palette: WolfpackPalette
    let iconURL: (String) -> URL?
    let save: (String) async throws -> Void
    let close: () -> Void

    @State private var saving: String?
    @State private var failed = false

    private static let icons = """
        GiWolfHead GiWolfHowl GiPawPrint GiAnvil GiCrown GiRocket GiShield GiCompass GiFlame GiTreasureMap
        GiBookshelf GiBrain GiCog GiHammerNails GiMagnifyingGlass GiPineTree GiMountaintop GiOwl GiRaven GiBearHead
        GiFoxHead GiLion GiDragonHead GiMushroom GiCampfire GiCrystalBall GiSpyglass GiLighthouse GiCrossedSwords GiBeehive
        """.split(whereSeparator: \.isWhitespace).map(String.init)

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Text("Pack icon")
                    .font(WolfpackType.font(21, relativeTo: .title2, weight: .semibold))
                    .accessibilityAddTraits(.isHeader)
                Spacer(minLength: 0)
                Button("Cancel", action: close)
                    .foregroundStyle(palette.accent)
                    .frame(minHeight: 44)
            }
            if failed {
                Text("Couldn’t save the Pack icon. Try again.")
                    .font(WolfpackType.font(14, relativeTo: .subheadline))
                    .foregroundStyle(palette.quiet)
            }
            ScrollView {
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 64), spacing: 12)], spacing: 12) {
                    ForEach(Self.icons, id: \.self) { icon in
                        cell(icon)
                    }
                }
            }
        }
        .padding(20)
        .foregroundStyle(palette.ink)
        .presentationBackground(palette.canvas)
        .presentationDragIndicator(.visible)
    }

    private func cell(_ icon: String) -> some View {
        let selected = icon == current
        let name = icon.dropFirst(2).reduce(into: "") { words, letter in
            if letter.isUppercase && !words.isEmpty { words.append(" ") }
            words.append(letter)
        }
        return Button {
            saving = icon
            failed = false
            Task {
                defer { saving = nil }
                do {
                    try await save(icon)
                    close()
                } catch {
                    failed = true
                }
            }
        } label: {
            PackHeaderIcon(url: iconURL(icon), size: 32)
                .opacity(saving == icon ? 0.3 : 1)
                .overlay { if saving == icon { ProgressView() } }
                .frame(width: 64, height: 64)
                .background(palette.surface, in: RoundedRectangle(cornerRadius: 14))
                .overlay {
                    RoundedRectangle(cornerRadius: 14)
                        .strokeBorder(selected ? palette.accent : palette.line, lineWidth: selected ? 2 : 1)
                }
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(saving != nil)
        .accessibilityLabel(name)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }
}
