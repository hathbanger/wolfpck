import SwiftUI
import WolfpackUI

struct CouncilCreateForm: View {
    let members: [WolfpackMember]
    let style: CouncilStyle
    let canSubmit: Bool
    let busy: Bool
    let close: () -> Void
    let create: (String, String, [CouncilAction.Member]) -> Void

    @State private var name = ""
    @State private var lenses: [String: String] = [:]
    @State private var chair: String?

    private var seated: [CouncilAction.Member] {
        members.compactMap { member in
            lenses[member.id].map { .init(agent: member.id, lens: $0.trimmingCharacters(in: .whitespacesAndNewlines)) }
        }
    }

    private var valid: Bool {
        let title = name.trimmingCharacters(in: .whitespacesAndNewlines)
        return !title.isEmpty && title.utf16.count <= 60 && seated.count >= 2 && chair != nil
            && seated.allSatisfy { !$0.lens.isEmpty && $0.lens.utf16.count <= 60 }
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                style.back("All councils", action: close).disabled(busy)
                style.heading("New council", size: 24)
                style.field("Council name", text: $name)
                style.caption("Choose 2–8 wolves. Give each a lens and pick the chair.")
                ForEach(members) { member in
                    seat(member)
                }
                if busy { WolfpackLoadingLine("Creating Council", palette: style.palette) }
                style.action("Create council", symbol: "plus") {
                    if let chair {
                        create(name.trimmingCharacters(in: .whitespacesAndNewlines), chair, seated)
                    }
                }
                .disabled(!canSubmit || !valid)
            }
            .padding(16)
            .frame(maxWidth: 520, alignment: .leading)
            .frame(maxWidth: .infinity)
        }
        .scrollDismissesKeyboard(.interactively)
    }

    private func seat(_ member: WolfpackMember) -> some View {
        let selected = lenses[member.id] != nil
        return VStack(alignment: .leading, spacing: 8) {
            Button {
                if selected {
                    lenses.removeValue(forKey: member.id)
                    if chair == member.id { chair = seated.first?.agent }
                } else {
                    lenses[member.id] = ""
                    if chair == nil { chair = member.id }
                }
            } label: {
                HStack(spacing: 8) {
                    style.face(member)
                    Text(member.name).font(WolfpackType.font(15, relativeTo: .body, weight: .semibold))
                    Spacer(minLength: 0)
                    Image(systemName: selected ? "checkmark.circle.fill" : "plus.circle")
                        .foregroundStyle(selected ? style.palette.accent : style.palette.quiet)
                        .accessibilityHidden(true)
                }
                .frame(minHeight: 44)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(member.name)
            .accessibilityAddTraits(selected ? .isSelected : [])
            .disabled(busy || (!selected && lenses.count == 8))
            if selected {
                style.field("Lens for " + member.name, text: Binding(
                    get: { lenses[member.id] ?? "" }, set: { lenses[member.id] = $0 }
                ))
                if chair == member.id {
                    style.caption("Chair")
                } else {
                    style.action("Make " + member.name + " chair", symbol: "person.crop.circle.badge.checkmark") {
                        chair = member.id
                    }
                    .disabled(busy)
                }
            }
        }
        .padding(10)
        .councilSurface(style.palette)
    }
}
