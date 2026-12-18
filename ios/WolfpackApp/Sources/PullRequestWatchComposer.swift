import SwiftUI
import WolfpackKit
import WolfpackUI

struct PullRequestWatchComposer: View {
    let pack: String
    let client: WolfpackClient
    let watchers: [WolfpackMember]
    let palette: WolfpackPalette
    let cancel: () -> Void
    let signedOut: () async -> Void
    let added: (StartedPullRequestWatch) -> Void

    @State private var target = ""
    @State private var watcherID: String?
    @State private var choosing = false
    @State private var submitting = false
    @State private var request = UUID()
    @State private var problem: String?
    @State private var retrying = false
    @FocusState private var targetFocused: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var selected: WolfpackMember? {
        if watchers.count == 1 { return watchers.first }
        return watchers.first { $0.id == watcherID }
    }

    private var reference: String { target.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var canStart: Bool { selected != nil && !reference.isEmpty && reference.count <= 350 && !submitting }

    var body: some View {
        VStack(alignment: .leading, spacing: 9) {
            HStack {
                Text("Add a pull request")
                    .font(WolfpackType.font(17, relativeTo: .headline, weight: .semibold))
                    .accessibilityAddTraits(.isHeader)
                Spacer()
                Button("Close add PR", systemImage: "xmark", action: cancel)
                    .labelStyle(.iconOnly).buttonStyle(.plain).foregroundStyle(palette.quiet)
                    .frame(width: 44, height: 44).contentShape(Rectangle()).disabled(submitting)
            }
            TextField("GitHub link or #number", text: $target,
                      prompt: Text("GitHub link or #number").foregroundStyle(palette.quiet))
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .focused($targetFocused)
                .submitLabel(.done)
                .onSubmit { targetFocused = false }
                .font(WolfpackType.font(15, relativeTo: .body))
                .padding(.horizontal, 10)
                .frame(minHeight: 44)
                .background(palette.canvas, in: RoundedRectangle(cornerRadius: 11))
                .overlay { RoundedRectangle(cornerRadius: 11).strokeBorder(palette.line) }
                .disabled(submitting)
                .accessibilityIdentifier("pr-watch-target")
            Button {
                targetFocused = false
                withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.18)) { choosing.toggle() }
            } label: {
                HStack(spacing: 8) {
                    watcherLabel(selected)
                    Spacer(minLength: 4)
                    if watchers.count != 1 {
                        Image(systemName: choosing ? "chevron.up" : "chevron.down").accessibilityHidden(true)
                    }
                }
                .padding(.horizontal, 10)
                .frame(minHeight: 44)
                .background(palette.canvas, in: RoundedRectangle(cornerRadius: 11))
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(submitting || watchers.count == 1)
            .accessibilityIdentifier("pr-watch-watcher")
            if choosing {
                VStack(spacing: 0) {
                    ForEach(watchers) { watcher in
                        Button {
                            watcherID = watcher.id
                            choosing = false
                        } label: {
                            HStack(spacing: 8) {
                                watcherLabel(watcher)
                                Spacer(minLength: 4)
                                if watcher.id == selected?.id {
                                    Image(systemName: "checkmark").foregroundStyle(palette.accent).accessibilityHidden(true)
                                }
                            }
                            .padding(.horizontal, 10)
                            .frame(minHeight: 44)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityAddTraits(watcher.id == selected?.id ? .isSelected : [])
                    }
                }
                .background(palette.canvas, in: RoundedRectangle(cornerRadius: 11))
            }
            if let problem {
                Text(problem).foregroundStyle(palette.accent)
                    .font(WolfpackType.font(13, relativeTo: .footnote))
            } else {
                Text("The watcher can act on verified CI and review feedback.")
                    .foregroundStyle(palette.quiet).font(WolfpackType.font(13, relativeTo: .footnote))
            }
            Button(action: submit) {
                Group {
                    if submitting { WolfpackLoadingLine("Adding PR", palette: palette) }
                    else { Text(retrying ? "Retry adding PR" : "Start babysitting") }
                }
                .font(WolfpackType.font(14, relativeTo: .subheadline, weight: .semibold))
                .frame(maxWidth: .infinity, minHeight: 44)
                .background(palette.accent.opacity(canStart ? 0.22 : 0.08), in: Capsule())
                .foregroundStyle(canStart || submitting ? palette.ink : palette.quiet)
                .contentShape(Capsule())
            }
            .buttonStyle(.plain)
            .disabled(!canStart)
            .accessibilityIdentifier("submit-pr-watch")
        }
        .padding(.horizontal, 12)
        .padding(.bottom, 12)
        .padding(.top, 2)
        .background(palette.surface, in: RoundedRectangle(cornerRadius: 15))
        .overlay { RoundedRectangle(cornerRadius: 15).strokeBorder(palette.line) }
        .onChange(of: reference) { _, _ in resetRequest() }
        .onChange(of: selected?.id) { _, _ in resetRequest() }
    }

    private func watcherLabel(_ watcher: WolfpackMember?) -> some View {
        HStack(spacing: 8) {
            if let watcher {
                WolfpackFace(color: watcher.color, glasses: watcher.glasses).frame(width: 23, height: 23)
                    .accessibilityHidden(true)
            } else {
                Image(systemName: "person.2").foregroundStyle(palette.quiet).accessibilityHidden(true)
            }
            Text(watcher?.name ?? "Choose watcher").lineLimit(1)
        }
        .font(WolfpackType.font(14, relativeTo: .subheadline, weight: .semibold))
    }

    private func resetRequest() {
        request = UUID()
        retrying = false
        problem = nil
    }

    private func submit() {
        guard canStart, let watcher = selected else { return }
        let target = reference, id = request.uuidString
        submitting = true
        targetFocused = false
        choosing = false
        problem = nil
        Task {
            defer { submitting = false }
            do {
                let result = try await client.startPullRequestWatch(pack: pack, target: target, watcher: watcher.id, request: id)
                added(result)
            } catch WolfpackError.signedOut {
                await signedOut()
            } catch let error as WolfpackError where error.canRetryMessageOnReconnect {
                retrying = true
                problem = "Couldn’t confirm the watch. Retry to recover it."
            } catch WolfpackError.server(_, "Unavailable operation") {
                problem = "Update Wolfpack Server to add watches from iPhone."
            } catch {
                problem = error.localizedDescription
            }
        }
    }
}
