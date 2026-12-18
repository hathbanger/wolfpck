import SwiftUI
import WolfpackKit
import WolfpackUI

struct RunbookSchemaView: View {
    private struct Field: Identifiable {
        let id = UUID()
        var input: PackRunbooks.Input
        var choices: String
        var defaultText: String

        init(_ input: PackRunbooks.Input) {
            self.input = input
            choices = input.options?.joined(separator: "\n") ?? ""
            defaultText = input.defaultText ?? ""
        }

        var saved: PackRunbooks.Input {
            var result = input
            result.name = result.name.trimmingCharacters(in: .whitespacesAndNewlines)
            result.description = result.description.trimmingCharacters(in: .whitespacesAndNewlines)
            if let example = result.example, example.isEmpty { result.example = nil }
            let options = choices.components(separatedBy: .newlines)
                .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }
            result.options = result.type == .choice && !options.isEmpty ? options : nil
            if defaultText != (input.defaultText ?? "") {
                result.defaultValue = defaultText.isEmpty ? nil : .string(defaultText)
            }
            return result
        }
    }

    let title: String
    let palette: WolfpackPalette
    let close: () -> Void
    let save: ([PackRunbooks.Input]) async throws -> Void
    @State private var fields: [Field]
    @State private var saving = false
    @State private var error: String?

    init(inputs: [PackRunbooks.Input], title: String, palette: WolfpackPalette, close: @escaping () -> Void,
         save: @escaping ([PackRunbooks.Input]) async throws -> Void) {
        self.title = title
        self.palette = palette
        self.close = close
        self.save = save
        _fields = State(initialValue: inputs.map(Field.init))
    }

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 8) {
                Text("Edit input schema")
                    .font(WolfpackType.font(19, relativeTo: .title3, weight: .semibold))
                    .accessibilityAddTraits(.isHeader)
                Spacer(minLength: 0)
                Button("Close schema editor", systemImage: "xmark", action: close)
                    .labelStyle(.iconOnly)
                    .frame(width: 44, height: 44)
                    .disabled(saving)
            }
            .padding(.leading, 16)
            .padding(.trailing, 8)
            .background(palette.surface)
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    Text(title).foregroundStyle(palette.quiet)
                    ForEach($fields) { $field in
                        fieldEditor($field)
                    }
                    Button("Add input", systemImage: "plus") {
                        fields.append(Field(.init(name: "")))
                    }
                    .frame(minHeight: 44)
                    .foregroundStyle(palette.accent)
                    .disabled(fields.count >= 30)
                    .accessibilityIdentifier("runbook-schema-add")
                }
                .padding(16)
            }
            .scrollDismissesKeyboard(.interactively)
            .disabled(saving)
            VStack(alignment: .leading, spacing: 6) {
                if let error { Text(error).font(.footnote).foregroundStyle(palette.ink) }
                Button {
                    Task { await saveChanges() }
                } label: {
                    Text(saving ? "Saving…" : "Save to Markdown file")
                        .fontWeight(.semibold)
                        .frame(maxWidth: .infinity, minHeight: 44)
                        .background(palette.ink, in: Capsule())
                        .foregroundStyle(palette.canvas)
                }
                .disabled(saving)
                .accessibilityIdentifier("runbook-schema-save")
            }
            .padding(12)
            .background(palette.surface)
            .overlay(alignment: .top) { Rectangle().fill(palette.line).frame(height: 1) }
        }
        .background(palette.canvas)
        .foregroundStyle(palette.ink)
        .font(WolfpackType.font(15, relativeTo: .body))
        .buttonStyle(.plain)
        .accessibilityAction(.escape) { if !saving { close() } }
    }

    private func fieldEditor(_ field: Binding<Field>) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                TextField("Input name", text: field.input.name)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .padding(.horizontal, 10)
                    .frame(minHeight: 44)
                    .background(palette.canvas, in: RoundedRectangle(cornerRadius: 9))
                    .accessibilityIdentifier("runbook-schema-name")
                Button("Remove input", systemImage: "minus.circle") {
                    fields.removeAll { $0.id == field.wrappedValue.id }
                }
                .labelStyle(.iconOnly)
                .foregroundStyle(palette.quiet)
                .frame(width: 44, height: 44)
            }
            Menu {
                ForEach(PackRunbooks.Input.Kind.allCases, id: \.self) { type in
                    Button(type.rawValue.capitalized) {
                        field.wrappedValue.input.type = type
                    }
                }
            } label: {
                Label(field.wrappedValue.input.type.rawValue.capitalized, systemImage: "chevron.down")
                    .foregroundStyle(palette.accent)
                    .frame(minHeight: 44)
            }
            .accessibilityLabel("Input type")
            .accessibilityValue(field.wrappedValue.input.type.rawValue)
            Button {
                field.wrappedValue.input.required.toggle()
            } label: {
                Label("Required", systemImage: field.wrappedValue.input.required ? "checkmark.circle.fill" : "circle")
                    .frame(minHeight: 44)
            }
            .foregroundStyle(palette.accent)
            .accessibilityAddTraits(field.wrappedValue.input.required ? .isSelected : [])
            editor("Description", text: field.input.description)
            if field.wrappedValue.input.type == .choice {
                editor("Choices, one per line", text: field.choices, multiline: true)
            }
            editor("Default value", text: field.defaultText)
            editor("Example", text: Binding(
                get: { field.wrappedValue.input.example ?? "" },
                set: { field.wrappedValue.input.example = $0 }
            ))
        }
        .padding(10)
        .modifier(RunbookSurface(palette: palette))
    }

    private func editor(_ label: String, text: Binding<String>, multiline: Bool = false) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(label).font(.footnote).foregroundStyle(palette.quiet)
            TextField(label, text: text, axis: multiline ? .vertical : .horizontal)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .accessibilityLabel(label)
                .padding(.horizontal, 10)
                .frame(minHeight: 44)
                .background(palette.canvas, in: RoundedRectangle(cornerRadius: 9))
        }
    }

    private func saveChanges() async {
        guard !saving else { return }
        let inputs = fields.map(\.saved)
        guard Set(inputs.map(\.name)).count == inputs.count,
              inputs.allSatisfy({ $0.name.range(of: "^[a-z][a-z0-9_]{0,39}$", options: .regularExpression) != nil }) else {
            error = "Give each input a unique lowercase name using letters, digits or underscores."
            return
        }
        guard !inputs.contains(where: { $0.type == .choice && $0.options?.isEmpty != false }) else {
            error = "Add at least one choice for each choice input."
            return
        }
        saving = true
        error = nil
        defer { saving = false }
        do { try await save(inputs) }
        catch { if !Task.isCancelled { self.error = error.localizedDescription } }
    }
}
