import SwiftUI
import WolfpackKit

/// Lives only while the menu is open, so every opening reads the list again.
struct SlashCommandPicker: View {
    let query: String
    let load: @MainActor () async throws -> [SlashCommand]
    let palette: WolfpackPalette
    let pick: (SlashCommand) -> Void

    @State private var commands: [SlashCommand]?
    @State private var failure: String?
    @ScaledMetric(relativeTo: .body) private var rowHeight: CGFloat = 64

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if let commands {
                let matches = SlashCommands.matches(commands, query: query)
                if matches.isEmpty {
                    notice("No matching command.")
                } else {
                    list(matches)
                }
            } else if let failure {
                notice(failure)
            } else {
                Color.clear.frame(height: 0)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(palette.bubble, in: RoundedRectangle(cornerRadius: 17))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("slash-command-picker")
        .task {
            do {
                let value = try await load()
                if !Task.isCancelled { commands = value }
            } catch {
                if !Task.isCancelled { failure = error.localizedDescription }
            }
        }
    }

    private func notice(_ text: String) -> some View {
        Text(text)
            .font(WolfpackType.font(13, relativeTo: .caption))
            .foregroundStyle(palette.quiet)
            .padding(10)
    }

    private func list(_ matches: [SlashCommand]) -> some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 0) {
                ForEach(matches) { command in
                    Button { pick(command) } label: {
                        VStack(alignment: .leading, spacing: 2) {
                            Text("/" + command.id)
                                .font(WolfpackType.font(16, relativeTo: .body, weight: .semibold))
                                .foregroundStyle(palette.ink)
                                .lineLimit(1)
                            Text(command.detail)
                                .font(WolfpackType.font(13, relativeTo: .caption))
                                .foregroundStyle(palette.quiet)
                                .lineLimit(2)
                        }
                        .multilineTextAlignment(.leading)
                        .padding(.horizontal, 10)
                        .padding(.vertical, 6)
                        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                }
            }
        }
        .frame(maxHeight: min(CGFloat(matches.count) * rowHeight, 224))
        .scrollBounceBehavior(.basedOnSize)
        .scrollDismissesKeyboard(.never)
    }
}
