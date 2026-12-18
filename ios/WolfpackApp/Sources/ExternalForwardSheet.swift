import SwiftUI
import WolfpackKit

struct ExternalForwardAttempt {
    let request: ExternalForward.Request
    let options: ExternalForward.Options
    let destination: ExternalForward.Destination
}

struct ExternalForwardSheet: View {
    let client: WolfpackClient
    let source: ExternalForward.Source
    let message: ExternalConversations.Message
    let remember: (ExternalForwardAttempt?) -> Void
    let signedOut: () async -> Void

    @Environment(\.dismiss) private var dismiss
    @State private var options: ExternalForward.Options?
    @State private var destination: String?
    @State private var instruction: String
    @State private var attempt: ExternalForwardAttempt?
    @State private var error: String?
    @State private var sending = false
    @State private var receipt: ExternalForward.Receipt?
    @FocusState private var editingInstruction: Bool
    @AccessibilityFocusState private var receiptFocused: Bool

    init(client: WolfpackClient, source: ExternalForward.Source, message: ExternalConversations.Message,
         pending: ExternalForwardAttempt?, remember: @escaping (ExternalForwardAttempt?) -> Void,
         signedOut: @escaping () async -> Void) {
        self.client = client
        self.source = source
        self.message = message
        self.remember = remember
        self.signedOut = signedOut
        _options = State(initialValue: pending?.options)
        _destination = State(initialValue: pending?.request.destination)
        _instruction = State(initialValue: pending?.request.instruction ?? "")
        _attempt = State(initialValue: pending)
        _error = State(initialValue: pending == nil ? nil : "The earlier send was not confirmed.")
    }

    private var recipient: ExternalForward.Destination? {
        attempt?.destination ?? options?.destinations.first { $0.id == destination }
    }

    var body: some View {
        NavigationStack {
            Form {
                if let options {
                    Section {
                        Text(verbatim: options.quote.sender).font(.headline)
                        Text(verbatim: options.quote.text).textSelection(.enabled)
                        if options.quote.delivery == .unverified {
                            Text("Delivery unverified").font(.caption).foregroundStyle(.secondary)
                        }
                    } header: {
                        Text(options.quote.direction == .outgoing ? "Telegram reply" : "Telegram message")
                    }
                    if receipt == nil { draft(options) }
                } else if error == nil {
                    ProgressView("Checking the message and loading destinations")
                }
                if let error {
                    Section {
                        Text(error)
                        if attempt != nil {
                            Text("Use Retry same send to check without changing the request. Closing this sheet does not cancel the send.")
                                .font(.footnote).foregroundStyle(.secondary)
                        }
                    }
                }
                if let receipt, let recipient {
                    Section("Receipt") {
                        Text("Forwarded to \(recipient.name) · \(recipient.packName).")
                            .accessibilityFocused($receiptFocused)
                        DisclosureGroup("Details") {
                            LabeledContent("Event", value: receipt.event)
                            LabeledContent("Task", value: receipt.task)
                        }
                    }
                }
            }
            .navigationTitle("Forward message")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(receipt != nil ? "Done" : attempt != nil ? "Close" : "Cancel") { dismiss() }
                        .disabled(sending)
                }
            }
        }
        .interactiveDismissDisabled(sending)
        .task { await load() }
        .onChange(of: receipt != nil) { _, received in
            if received { receiptFocused = true }
        }
    }

    private func draft(_ options: ExternalForward.Options) -> some View {
        Section {
            if options.destinations.isEmpty {
                Text("No eligible private destinations.")
            } else {
                Picker("Destination", selection: $destination) {
                    Text("Choose a private chat").tag(nil as String?)
                    ForEach(options.destinations) { row in
                        Text("\(row.name)\(row.kind == .agent ? " · Personal chat" : "") · \(row.packName)")
                            .tag(Optional(row.id))
                    }
                }
                .disabled(attempt != nil)
            }
            TextField("Instruction (optional)", text: $instruction, axis: .vertical)
                .lineLimit(2...5)
                .focused($editingInstruction)
                .disabled(attempt != nil)
            if instruction.utf16.count > 16_000 {
                Text("The instruction must be 16,000 characters or fewer.").foregroundStyle(.secondary)
            }
            Button(sending ? "Forwarding…" : attempt != nil ? "Retry same send" : "Forward") {
                Task { await send() }
            }
            .disabled(recipient == nil || sending || instruction.utf16.count > 16_000)
        } footer: {
            Text("Forward to a private Wolfpack chat.")
        }
    }

    private func load() async {
        guard options == nil else { return }
        do {
            let result = try await client.externalForwardOptions(source)
            guard !Task.isCancelled else { return }
            guard result.quote.text.utf8.elementsEqual(message.text.utf8), result.quote.direction == message.direction else {
                error = "This message changed. Close this sheet and select it again."
                return
            }
            options = result
        } catch WolfpackError.signedOut {
            await signedOut()
        } catch {
            guard !Task.isCancelled else { return }
            self.error = error.localizedDescription
        }
    }

    private func send() async {
        guard !sending, receipt == nil, let options, let recipient, instruction.utf16.count <= 16_000 else { return }
        let isRetry = attempt != nil
        let current = attempt ?? .init(request: .init(source: source, revision: options.revision, key: UUID(),
                                                       destination: recipient.id, instruction: instruction),
                                       options: options, destination: recipient)
        sending = true
        editingInstruction = false
        attempt = current
        remember(current)
        error = nil
        defer { sending = false }
        do {
            switch try await client.externalForwardSend(current.request) {
            case .sent(let receipt):
                remember(nil)
                self.receipt = receipt
            case .targetUnavailableUnreserved(let destinations):
                // A request interrupted by the connection may still be in flight.
                if isRetry {
                    error = "The earlier send is still unconfirmed."
                    return
                }
                remember(nil)
                self.options = options.replacingDestinations(destinations)
                destination = nil
                attempt = nil
                error = "That destination is no longer available. Nothing was sent. Choose another destination."
            }
        } catch WolfpackError.signedOut {
            error = "Wolfpack couldn’t confirm the send."
            await signedOut()
        } catch {
            self.error = "Wolfpack couldn’t confirm the send. \(error.localizedDescription)"
        }
    }
}
