import OSLog
import SwiftUI
import UIKit
import WolfpackUI

struct AppIconPicker: View {
    let palette: WolfpackPalette
    let back: () -> Void

    @State private var selected = UIApplication.shared.alternateIconName
    @State private var changing = false
    @State private var failed = false
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.scenePhase) private var scenePhase

    private static let log = Logger(subsystem: "dev.wolfpck.app", category: "AppIcon")

    private static let names = [
        "Classic", "Midnight", "Oat", "Plum", "Evergreen", "Slate", "Ultraviolet",
        "Glacier", "Ember", "Signal", "Rose", "Gold", "Ghost",
    ]

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 4) {
                Button(action: back) {
                    Image(systemName: "chevron.left").frame(width: 44, height: 44)
                        .contentShape(Rectangle())
                }
                .accessibilityLabel("Back to Appearance")
                Text("App Icon")
                    .font(WolfpackType.font(21, relativeTo: .title2, weight: .semibold))
                    .accessibilityAddTraits(.isHeader)
                Spacer()
            }
            .padding(.horizontal, 8)
            .frame(minHeight: 53)
            .overlay(alignment: .bottom) { Rectangle().fill(palette.line).frame(height: 1) }

            ScrollView {
                if failed {
                    Text("Couldn’t change the icon. Try again.")
                        .font(WolfpackType.font(14, relativeTo: .subheadline))
                        .foregroundStyle(palette.quiet)
                        .padding(.top, 12)
                        .accessibilityAddTraits(.updatesFrequently)
                }
                LazyVGrid(columns: [GridItem(.adaptive(minimum: typeSize.isAccessibilitySize ? 160 : 96), spacing: 10, alignment: .top)], spacing: 10) {
                    ForEach(Self.names, id: \.self) { name in tile(name) }
                }
                .padding(16)
                .frame(maxWidth: 520)
                .frame(maxWidth: .infinity)
            }
        }
        .buttonStyle(.plain)
        .foregroundStyle(palette.ink)
        .background(palette.canvas)
        .onAppear { selected = UIApplication.shared.alternateIconName }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active { selected = UIApplication.shared.alternateIconName }
        }
    }

    private func tile(_ name: String) -> some View {
        let icon = name == "Classic" ? nil : "AppIcon-" + name
        let isSelected = selected == icon
        return Button {
            change(to: icon)
        } label: {
            VStack(spacing: 8) {
                thumbnail(icon)
                    .frame(width: 64, height: 64)
                    .clipShape(RoundedRectangle(cornerRadius: 15))
                    .overlay { RoundedRectangle(cornerRadius: 15).strokeBorder(palette.line.opacity(0.65)) }
                    .overlay(alignment: .bottomTrailing) {
                        if isSelected {
                            Image(systemName: "checkmark")
                                .font(.system(size: 9, weight: .bold))
                                .foregroundStyle(palette.canvas)
                                .frame(width: 19, height: 19)
                                .background(palette.ink, in: Circle())
                                .overlay { Circle().strokeBorder(palette.surface, lineWidth: 2) }
                                .offset(x: 4, y: 4)
                        }
                    }
                Text(name)
                    .font(WolfpackType.font(13, relativeTo: .caption, weight: isSelected ? .semibold : .medium))
                    .foregroundStyle(isSelected ? palette.ink : palette.quiet)
                    .multilineTextAlignment(.center)
            }
            .padding(.vertical, 11)
            .padding(.horizontal, 4)
            .frame(maxWidth: .infinity)
            .background(isSelected ? palette.surface : .clear, in: RoundedRectangle(cornerRadius: 16))
            .overlay { RoundedRectangle(cornerRadius: 16).strokeBorder(isSelected ? palette.accent : palette.line) }
            .contentShape(RoundedRectangle(cornerRadius: 16))
        }
        .disabled(changing || scenePhase != .active || !UIApplication.shared.supportsAlternateIcons)
        .accessibilityLabel(name)
        .accessibilityAddTraits(isSelected ? .isSelected : [])
        .accessibilityIdentifier("app-icon-" + name.lowercased())
    }

    @ViewBuilder
    private func thumbnail(_ icon: String?) -> some View {
        if let image = UIImage(named: (icon ?? "AppIcon") + "Preview") {
            Image(uiImage: image).resizable().scaledToFit().accessibilityHidden(true)
        } else {
            Image(systemName: "app").foregroundStyle(palette.quiet).accessibilityHidden(true)
        }
    }

    private func change(to icon: String?) {
        guard selected != icon, !changing else { return }
        changing = true
        failed = false
        UIApplication.shared.setAlternateIconName(icon) { error in
            if let error {
                Self.log.error("App icon change failed: \(error.localizedDescription, privacy: .public)")
            }
            Task { @MainActor in
                selected = UIApplication.shared.alternateIconName
                failed = error != nil
                changing = false
            }
        }
    }
}
