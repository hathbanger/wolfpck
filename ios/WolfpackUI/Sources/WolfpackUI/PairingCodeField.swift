import SwiftUI

/// Codes from the Mac are eight letters and digits, shown as XXXX-XXXX.
public enum PairingCode {
    public static let length = 8

    public static func clean(_ text: String) -> String {
        String(text.uppercased().unicodeScalars.filter { ("A"..."Z").contains($0) || ("0"..."9").contains($0) }.map(Character.init))
    }

    /// Text too long to be a code is ignored instead of being cut down and submitted.
    public static func accept(_ text: String, replacing current: String) -> String {
        let next = clean(text)
        return next.count > length ? current : next
    }
}

/// One box per character. A single hidden field takes the typing, so paste, autofill and VoiceOver keep working.
struct PairingCodeField: View {
    @Binding var code: String
    let palette: WolfpackPalette
    let focus: FocusState<WolfpackConnection.Field?>.Binding
    let complete: () -> Void
    @State private var text = ""
    @State private var typed = ""

    var body: some View {
        HStack(spacing: 5) {
            ForEach(0..<PairingCode.length, id: \.self) { index in
                if index == PairingCode.length / 2 {
                    Rectangle().fill(palette.quiet).frame(width: 8, height: 2)
                }
                box(index)
            }
        }
        .accessibilityHidden(true)
        .overlay {
            TextField("", text: $text)
                .textContentType(.oneTimeCode)
                .keyboardType(.asciiCapable)
                .textInputAutocapitalization(.characters)
                .autocorrectionDisabled()
                .focused(focus, equals: .code)
                .foregroundStyle(.clear)
                .tint(.clear)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .contentShape(Rectangle())
                .accessibilityLabel("Pairing code")
                .accessibilityIdentifier("wolfpack-pairing-code")
        }
        // Leave the typed text alone: rewriting it mid-typing can drop the next character.
        .onChange(of: text) { _, next in
            let accepted = PairingCode.accept(next, replacing: code)
            if PairingCode.clean(next) != accepted { text = accepted }
            guard accepted != code else { return }
            typed = accepted
            code = accepted
            if accepted.count == PairingCode.length { complete() }
        }
        .onChange(of: code) { _, next in
            guard next != typed else { return }
            typed = next
            text = next
        }
        .onAppear {
            typed = code
            text = code
        }
    }

    private func box(_ index: Int) -> some View {
        let characters = Array(code)
        let active = focus.wrappedValue == .code && index == min(characters.count, PairingCode.length - 1)
        return Text(index < characters.count ? String(characters[index]) : " ")
            .font(WolfpackType.font(21, relativeTo: .title3, weight: .semibold))
            .minimumScaleFactor(0.5)
            .lineLimit(1)
            .frame(maxWidth: .infinity, minHeight: 50)
            .background(palette.canvas, in: RoundedRectangle(cornerRadius: 10))
            .overlay {
                RoundedRectangle(cornerRadius: 10)
                    .strokeBorder(active ? palette.accent : palette.line, lineWidth: active ? 2 : 1)
            }
    }
}
