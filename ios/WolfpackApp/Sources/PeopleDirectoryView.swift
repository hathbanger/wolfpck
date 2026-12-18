import SwiftUI
import WolfpackKit
import WolfpackUI

struct PeopleDirectoryView: View {
    private struct Draft {
        let suggestion: PeopleDirectory.Suggestion?
        var person: PeopleDirectory.Person?
        var fields: PeopleDirectory.Fields
        var aliases: String

        init(person: PeopleDirectory.Person? = nil, suggestion: PeopleDirectory.Suggestion? = nil) {
            self.person = person
            self.suggestion = suggestion
            fields = person?.fields ?? suggestion?.fields ?? .init()
            if let person, let suggestion {
                for observed in suggestion.fields.memberships {
                    if let index = fields.memberships.firstIndex(where: { $0.pack == observed.pack }) {
                        var membership = fields.memberships[index]
                        if !observed.context.isEmpty { membership.context = observed.context }
                        if !observed.email.isEmpty { membership.email = observed.email }
                        if !observed.telegram.isEmpty { membership.telegram = observed.telegram }
                        if !observed.github.isEmpty { membership.github = observed.github }
                        if let x = observed.x, !x.isEmpty { membership.x = x }
                        fields.memberships[index] = membership
                    } else {
                        fields.memberships.append(observed)
                    }
                }
                fields.aliases = person.fields.aliases
                for alias in suggestion.fields.aliases where !fields.aliases.contains(alias) {
                    fields.aliases.append(alias)
                }
            }
            aliases = fields.aliases.joined(separator: ", ")
        }
    }

    let client: WolfpackClient
    let palette: WolfpackPalette
    let onSuggestionCount: (Int) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var directory: PeopleDirectory?
    @State private var draft: Draft?
    @State private var error: String?
    @State private var feedback: String?
    @State private var working = false
    @State private var confirmingRemoval = false

    var body: some View {
        NavigationStack {
            Group {
                if let directory {
                    List {
                        if let error { errorRow(error) }
                        if let feedback { Text(feedback).foregroundStyle(palette.quiet) }
                        if !directory.suggestions.isEmpty {
                            Section("Suggestions to review") {
                                ForEach(directory.suggestions) { suggestion in
                                    Button { open(Draft(suggestion: suggestion)) } label: {
                                        row(suggestion.fields.name, detail: suggestion.source)
                                    }
                                }
                            }
                        }
                        Section("Saved contacts") {
                            if directory.people.isEmpty {
                                Text("Add a person or review a suggestion to get started.").foregroundStyle(palette.quiet)
                            }
                            ForEach(directory.people) { person in
                                Button { open(Draft(person: person)) } label: {
                                    let names = person.fields.memberships.map { membership in
                                        directory.packs.first { $0.id == membership.pack }?.name ?? "Unavailable Pack"
                                    }
                                    row(person.fields.name, detail: names.isEmpty ? "Owner only" : names.joined(separator: " · "))
                                }
                            }
                        }
                    }
                    .refreshable { await load() }
                } else if let error {
                    VStack { errorRow(error); Button("Retry") { Task { await load() } } }
                } else {
                    ProgressView("Loading People")
                }
            }
            .navigationTitle("People")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Done") { dismiss() } }
                ToolbarItem(placement: .primaryAction) {
                    Button { open(Draft()) } label: { Label("Add person", systemImage: "plus") }
                        .disabled(directory == nil)
                }
            }
            .navigationDestination(isPresented: Binding(get: { draft != nil }, set: { if !$0 { draft = nil } })) {
                if let directory {
                    editor(directory)
                }
            }
        }
        .tint(palette.accent)
        .task { await load() }
    }

    private func row(_ title: String, detail: String) -> some View {
        HStack {
            VStack(alignment: .leading) {
                Text(title).foregroundStyle(palette.ink)
                Text(detail).font(.caption).foregroundStyle(palette.quiet)
            }
            Spacer()
            Image(systemName: "chevron.right").font(.caption).foregroundStyle(palette.quiet)
        }
    }

    private func errorRow(_ message: String) -> some View {
        Text(message).foregroundStyle(.red)
    }

    private func open(_ item: Draft) {
        error = nil
        feedback = nil
        draft = item
    }

    private func editor(_ directory: PeopleDirectory) -> some View {
        Form {
            if let error { errorRow(error) }
            if let suggestion = draft?.suggestion {
                Picker("Save to", selection: Binding(
                    get: { draft?.person?.id ?? "" },
                    set: { id in draft = Draft(person: directory.people.first { $0.id == id }, suggestion: suggestion) }
                )) {
                    Text("New contact").tag("")
                    ForEach(directory.people) { Text($0.fields.name).tag($0.id) }
                }
            }
            Section {
                TextField("Name", text: draftValue(\.fields.name))
                TextField("Aliases, separated by commas", text: draftValue(\.aliases))
            }
            Section {
                ForEach(directory.packs) { pack in
                    Toggle(pack.name, isOn: Binding(
                        get: { draft?.fields.memberships.contains { $0.pack == pack.id } ?? false },
                        set: { on in
                            if on { draft?.fields.memberships.append(.init(pack: pack.id)) }
                            else { draft?.fields.memberships.removeAll { $0.pack == pack.id } }
                        }
                    ))
                    if draft?.fields.memberships.contains(where: { $0.pack == pack.id }) == true {
                        TextField("Pack context", text: membershipValue(pack.id, \.context), axis: .vertical)
                        TextField("Email", text: membershipValue(pack.id, \.email)).keyboardType(.emailAddress)
                            .textInputAutocapitalization(.never).autocorrectionDisabled()
                        TextField("Telegram username", text: membershipValue(pack.id, \.telegram))
                            .textInputAutocapitalization(.never).autocorrectionDisabled()
                        TextField("X username", text: xUsername(pack.id))
                            .textInputAutocapitalization(.never).autocorrectionDisabled()
                        TextField("GitHub username", text: membershipValue(pack.id, \.github))
                            .textInputAutocapitalization(.never).autocorrectionDisabled()
                    }
                }
                ForEach((draft?.fields.memberships ?? []).filter { membership in
                    !directory.packs.contains { $0.id == membership.pack }
                }) { membership in
                    Button("Remove unavailable Pack") { draft?.fields.memberships.removeAll { $0.id == membership.id } }
                }
            } header: {
                Text("Pack access")
            } footer: {
                Text("Selected Packs can look up this name and its aliases. Context and handles are shared per Pack.")
            }
            if let suggestion = draft?.suggestion {
                Button("Dismiss suggestion", role: .destructive) {
                    Task { await review(["action": .string("dismiss"), "suggestion": .string(suggestion.id)], feedback: "Suggestion dismissed.") }
                }
            } else if draft?.person != nil {
                Button("Remove contact", role: .destructive) { confirmingRemoval = true }
            }
        }
        .confirmationDialog("Remove this contact from all Packs?", isPresented: $confirmingRemoval, titleVisibility: .visible) {
            Button("Remove contact", role: .destructive) {
                guard let person = draft?.person else { return }
                Task {
                    await review(["action": .string("delete"), "id": .string(person.id), "version": .number(Double(person.version))],
                                 feedback: "Contact removed.")
                }
            }
        }
        .disabled(working)
        .navigationTitle(draft?.suggestion != nil ? "Review suggestion" : draft?.person != nil ? "Edit contact" : "Add person")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                Button(draft?.suggestion != nil ? "Approve" : "Save") { Task { await save() } }
                    .disabled(working || (draft?.fields.name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ?? true))
            }
        }
    }

    private func draftValue(_ keyPath: WritableKeyPath<Draft, String>) -> Binding<String> {
        Binding(get: { draft?[keyPath: keyPath] ?? "" }, set: { draft?[keyPath: keyPath] = $0 })
    }

    private func membershipValue(_ pack: String, _ keyPath: WritableKeyPath<PeopleDirectory.Membership, String>) -> Binding<String> {
        Binding(get: {
            draft?.fields.memberships.first { $0.pack == pack }?[keyPath: keyPath] ?? ""
        }, set: { value in
            if let index = draft?.fields.memberships.firstIndex(where: { $0.pack == pack }) {
                draft?.fields.memberships[index][keyPath: keyPath] = value
            }
        })
    }

    private func xUsername(_ pack: String) -> Binding<String> {
        Binding(get: {
            draft?.fields.memberships.first { $0.pack == pack }?.x ?? ""
        }, set: { value in
            if let index = draft?.fields.memberships.firstIndex(where: { $0.pack == pack }) {
                let cleaned = value.hasPrefix("@") ? String(value.dropFirst()) : value
                draft?.fields.memberships[index].x = String(cleaned.prefix(15))
            }
        })
    }

    private func load() async {
        do {
            let loaded = try await client.peopleDirectory()
            directory = loaded
            onSuggestionCount(loaded.suggestions.count)
            error = nil
        } catch { self.error = error.localizedDescription }
    }

    private func save() async {
        guard var item = draft else { return }
        item.fields.aliases = item.aliases.split(separator: ",").map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }
        item.fields.memberships = item.fields.memberships.map { membership in
            var clean = membership
            if clean.telegram.hasPrefix("@") { clean.telegram.removeFirst() }
            if clean.github.hasPrefix("@") { clean.github.removeFirst() }
            return clean
        }
        do {
            let fields = try JSONDecoder().decode(JSONValue.self, from: JSONEncoder().encode(item.fields))
            var args: [String: JSONValue] = ["action": .string("save"), "fields": fields]
            if let person = item.person { args["id"] = .string(person.id); args["version"] = .number(Double(person.version)) }
            if let suggestion = item.suggestion { args["suggestion"] = .string(suggestion.id) }
            await review(args, feedback: item.suggestion == nil ? "Contact saved." : "Suggestion approved.")
        } catch { self.error = error.localizedDescription }
    }

    private func review(_ arguments: [String: JSONValue], feedback: String) async {
        working = true
        defer { working = false }
        do {
            _ = try await client.command("peopleReview", arguments)
            draft = nil
            confirmingRemoval = false
            self.feedback = feedback
            await load()
        } catch { self.error = error.localizedDescription }
    }
}
