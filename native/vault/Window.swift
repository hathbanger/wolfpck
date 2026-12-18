import AppKit
import SwiftUI
import CryptoKit
@preconcurrency import LocalAuthentication

@MainActor
final class VaultSession: ObservableObject {
    @Published private(set) var entries: [Entry] = []
    @Published private(set) var unlocked = false
    @Published private(set) var authenticating = false
    @Published var error = ""
    let directory: URL, scope: String, title: String
    private var context: LAContext?, store: VaultStore?, key: SymmetricKey?, envelope: Data?
    private var revision: Int64 = 0
    private var deadline = Date.distantPast

    init(directory: URL, scope: String, title: String) {
        self.directory = directory
        self.scope = scope
        self.title = title
    }
    func activity() { if unlocked { deadline = Date().addingTimeInterval(300) } }
    func checkIdle() { if unlocked && deadline <= Date() { lock() } }

    func lock() {
        context?.invalidate()
        context = nil
        entries = []
        unlocked = false
        authenticating = false
        key = nil
        envelope = nil
        store = nil
        revision = 0
        error = ""
    }
    func unlock() {
        guard !unlocked && !authenticating else { return }
        error = ""
        let auth = LAContext()
        auth.localizedFallbackTitle = ""
        auth.localizedReason = "Unlock your Wolfpack secrets"
        var reason: NSError?
        guard SecureEnclave.isAvailable, auth.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: &reason) else {
            error = reason?.localizedDescription ?? VaultError.biometric.localizedDescription
            return
        }
        context = auth
        authenticating = true
        auth.evaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, localizedReason: auth.localizedReason) { accepted, failure in
            DispatchQueue.main.async {
                guard self.context === auth else { return }
                guard accepted else {
                    self.lock()
                    if let failure = failure as? LAError, ![.userCancel, .appCancel, .systemCancel].contains(failure.code) {
                        self.error = failure.localizedDescription
                    }
                    return
                }
                do {
                    let store = try VaultStore(directory: self.directory, scope: self.scope)
                    let previous = try store.read()
                    let (envelope, key) = try KeyEnvelope.open(previous?.envelope, scope: self.scope, context: auth)
                    let entries = try previous?.entries(key: key, scope: self.scope) ?? []
                    guard NSApp.isActive else { self.lock(); return }
                    self.store = store
                    self.key = key
                    self.envelope = envelope
                    self.entries = entries
                    self.revision = previous?.revision ?? 0
                    self.authenticating = false
                    self.unlocked = true
                    self.activity()
                } catch {
                    self.lock()
                    self.error = (error as? VaultError)?.localizedDescription ?? VaultError.damaged.localizedDescription
                }
            }
        }
    }
    func replace(_ updated: [Entry]) -> Bool {
        guard unlocked, let store, let key, let envelope else { return false }
        do {
            try store.save(updated, envelope: envelope, key: key, revision: revision)
            revision += 1
            entries = updated
            error = ""
            activity()
            return true
        } catch {
            self.error = (error as? VaultError)?.localizedDescription ?? VaultError.storage.localizedDescription
            return false
        }
    }
}

private struct AddressFields: View {
    @Binding var address: Address
    var body: some View {
        TextField("Recipient", text: $address.recipient)
        TextField("Street address", text: $address.line1)
        TextField("Apartment, suite, etc.", text: $address.line2)
        TextField("City", text: $address.city)
        TextField("State, province or region", text: $address.region)
        TextField("Postal code", text: $address.postal)
        TextField("Country", text: $address.country)
    }
}

private struct SecretEditor: View {
    @State var draft: Entry
    let exists: Bool, finish: () -> Void
    @EnvironmentObject var session: VaultSession
    @State private var reveal = false
    @State private var removing = false
    @State private var validation = ""
    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Text(exists ? "Edit " + draft.kind.rawValue.lowercased() : "New " + draft.kind.rawValue.lowercased()).font(.title2.bold())
                Spacer()
                Button("Cancel", action: finish).keyboardShortcut(.cancelAction)
                Button("Save") {
                    if let problem = draft.problem { validation = problem; return }
                    var entries = session.entries
                    if let i = entries.firstIndex(where: { $0.id == draft.id }) { entries[i] = draft } else { entries.append(draft) }
                    if session.replace(entries) { finish() }
                }.keyboardShortcut(.defaultAction)
            }
            Form {
                Section { TextField("Name", text: $draft.label) }
                switch draft.kind {
                case .card:
                    Section("Card details") {
                        TextField("Name on card", text: $draft.cardholder)
                        if reveal { TextField("Card number", text: $draft.number) } else { SecureField("Card number", text: $draft.number) }
                        Toggle("Show card number", isOn: $reveal)
                        TextField("Expiration (MM/YY)", text: $draft.expiry)
                        TextField("Phone number (optional)", text: $draft.phone)
                    }
                    Section("Billing address") { AddressFields(address: $draft.billing) }
                    Section("Shipping address") {
                        Toggle("Use a different shipping address", isOn: Binding(get: { draft.shipping != nil }, set: { draft.shipping = $0 ? Address() : nil }))
                        if draft.shipping != nil {
                            AddressFields(address: Binding(get: { draft.shipping ?? Address() }, set: { draft.shipping = $0 }))
                        }
                    }
                case .address: Section("Address") { AddressFields(address: $draft.billing) }
                case .phone: Section { TextField("Phone number", text: $draft.phone) }
                case .secret:
                    Section {
                        if reveal { TextField("Value", text: $draft.value, axis: .vertical) } else { SecureField("Value", text: $draft.value) }
                        Toggle("Show value", isOn: $reveal)
                    }
                }
                if exists {
                    Button("Delete entry", role: .destructive) { removing = true }
                }
            }.formStyle(.grouped)
            if !validation.isEmpty { Text(validation).foregroundStyle(.red) }
            Text("Locking closes unsaved edits.").font(.caption).foregroundStyle(.secondary)
        }
        .alert("Delete this entry?", isPresented: $removing) {
            Button("Cancel", role: .cancel) {}
            Button("Delete", role: .destructive) { if session.replace(session.entries.filter { $0.id != draft.id }) { finish() } }
        }
    }
}

struct VaultView: View {
    @ObservedObject var session: VaultSession
    @State private var editing: Entry?
    var body: some View {
        VStack(alignment: .leading, spacing: 18) {
            HStack {
                Image(systemName: session.unlocked ? "lock.open" : "lock").accessibilityHidden(true)
                Text(session.title).font(.title.bold())
                Spacer()
                if session.unlocked { Button("Lock now") { session.lock() } }
            }
            Divider()
            if !session.unlocked {
                Spacer()
                VStack(spacing: 14) {
                    Image(systemName: "touchid").font(.system(size: 42)).accessibilityHidden(true)
                    Text("Your vault is locked").font(.title2)
                    Button(session.authenticating ? "Authenticating…" : "Unlock with biometrics") { session.unlock() }
                        .buttonStyle(.borderedProminent).disabled(session.authenticating)
                }.frame(maxWidth: .infinity)
                Spacer()
            } else if let editing {
                SecretEditor(draft: editing, exists: session.entries.contains { $0.id == editing.id }, finish: { self.editing = nil; session.error = "" })
                    .environmentObject(session).id(editing.id)
            } else {
                Menu("Add secret") {
                    ForEach(SecretKind.allCases, id: \.self) { kind in
                        Button { editing = Entry(kind: kind) } label: { Label(kind.rawValue, systemImage: kind.icon) }
                    }
                }.fixedSize()
                if session.entries.isEmpty {
                    Text("No saved secrets.").foregroundStyle(.secondary)
                } else {
                    ScrollView {
                        VStack(spacing: 2) {
                            ForEach(session.entries) { item in
                                Button { editing = item } label: {
                                    HStack(spacing: 12) {
                                        Image(systemName: item.kind.icon).frame(width: 24)
                                        VStack(alignment: .leading) {
                                            Text(item.label).font(.headline)
                                            Text(item.kind.rawValue).foregroundStyle(.secondary)
                                        }
                                        Spacer()
                                        Image(systemName: "chevron.right").foregroundStyle(.secondary)
                                    }.padding(8).contentShape(Rectangle())
                                }.buttonStyle(.plain)
                                Divider()
                            }
                        }
                    }
                }
                Spacer(minLength: 0)
            }
            if !session.error.isEmpty { Text(session.error).foregroundStyle(.red) }
        }
        .padding(22)
        .onChange(of: session.unlocked) { value in if !value { editing = nil } }
    }
}
