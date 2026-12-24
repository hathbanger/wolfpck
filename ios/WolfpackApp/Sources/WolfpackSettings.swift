import SwiftUI
import UIKit
import WolfpackUI

struct WolfpackSettings: View {
    enum Page: String {
        case settings = "Settings"
        case appearance = "Appearance"
        case notifications = "Notifications"
        case device = "This iPhone"
        case appIcon = "App Icon"
    }

    @Binding var theme: String
    @Binding var agentMessageBanners: Bool
    @Binding var page: Page
    @Binding var preview: String?
    @Binding var peoplePending: Int?
    let palette: WolfpackPalette
    let desktopConnected: Bool?
    let streamUnavailable: Bool
    let retryingConnection: Bool
    let retry: () -> Void
    let model: AppModel
    let canReviewPeople: Bool
    let close: () -> Void

    @State private var showsPeople = false
    @State private var confirmsSignOut = false
    @State private var addingPasskey = false
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        if page == .appIcon {
            AppIconPicker(palette: palette) { page = .appearance }
        } else {
            VStack(spacing: 0) {
                header
                ScrollView {
                    VStack(alignment: .leading, spacing: 16) {
                        switch page {
                        case .settings: overview
                        case .appearance: appearance
                        case .notifications: notifications
                        case .device: device
                        case .appIcon: EmptyView()
                        }
                    }
                    .padding(16)
                    .frame(maxWidth: 520)
                    .frame(maxWidth: .infinity)
                }
                .defaultScrollAnchor(.top)
                .id(page)
            }
            .foregroundStyle(palette.ink)
            .background(palette.canvas)
            .buttonStyle(.plain)
        }
    }

    private var header: some View {
        Group {
            if typeSize.isAccessibilitySize {
                VStack(alignment: .leading, spacing: 0) {
                    HStack(spacing: 4) {
                        backButton
                        Spacer(minLength: 4)
                        applyButton
                        headerButton("Close Settings", icon: "xmark", action: close)
                    }
                    heading
                        .padding(.leading, page == .settings ? 0 : 10)
                        .padding(.bottom, 8)
                }
            } else {
                HStack(spacing: 4) {
                    backButton
                    heading
                    Spacer(minLength: 4)
                    applyButton
                    headerButton("Close Settings", icon: "xmark", action: close)
                }
            }
        }
        .padding(.leading, page == .settings ? 16 : 6)
        .padding(.trailing, 6)
        .frame(minHeight: 53)
        .overlay(alignment: .bottom) { Rectangle().fill(palette.line).frame(height: 1) }
    }

    private var heading: some View {
        Text(page.rawValue)
            .font(WolfpackType.font(21, relativeTo: .title2, weight: .semibold))
            .accessibilityAddTraits(.isHeader)
    }

    @ViewBuilder private var backButton: some View {
        if page != .settings {
            headerButton("Back to Settings", icon: "chevron.left") {
                page = .settings
                confirmsSignOut = false
            }
        }
    }

    @ViewBuilder private var applyButton: some View {
        if page == .appearance, let preview {
            Button("Apply") { theme = preview }
                .font(WolfpackType.font(14, relativeTo: .subheadline, weight: .semibold))
                .padding(.horizontal, 12)
                .frame(minHeight: 44)
                .foregroundStyle(theme == preview ? palette.quiet : palette.accent)
                .disabled(theme == preview)
        }
    }

    private var overview: some View {
        VStack(spacing: 0) {
            route("Appearance", icon: "paintpalette") {
                preview = theme
                page = .appearance
            }
            divider
            route("Notifications", icon: "bell") { page = .notifications }
            if canReviewPeople {
                divider
                let pending = peoplePending ?? 0
                route(pending > 0 ? "People · \(pending) to review" : "People", icon: "person.crop.rectangle") {
                    showsPeople = true
                }
            }
            divider
            route("This iPhone", icon: "iphone") { page = .device }
        }
        .modifier(SettingsCard(palette: palette))
        .sheet(isPresented: $showsPeople) {
            PeopleDirectoryView(client: model.client, palette: palette, onSuggestionCount: { peoplePending = $0 })
        }
    }

    private var appearance: some View {
        let sample = WolfpackPalette.resolve(preview ?? theme, scheme: phoneScheme)
        return VStack(alignment: .leading, spacing: 14) {
            Text("Chat preview")
                .font(WolfpackType.font(13, relativeTo: .subheadline, weight: .semibold))
                .foregroundStyle(palette.quiet)
            sampleChat(sample)
            route("App Icon", icon: "app.dashed") { page = .appIcon }
                .modifier(SettingsCard(palette: palette))
            VStack(spacing: 0) {
                option("Follow iPhone", id: "system", fill: nil)
                ForEach(WolfpackPalette.options) { option in
                    divider
                    self.option(option.name, id: option.id, fill: option.canvas)
                }
            }
            .modifier(SettingsCard(palette: palette))
        }
    }

    private var phoneScheme: ColorScheme {
        let style = UIApplication.shared.connectedScenes.compactMap { ($0 as? UIWindowScene)?.screen.traitCollection.userInterfaceStyle }.first
        switch style {
        case .dark: return .dark
        case .light: return .light
        default: return colorScheme
        }
    }

    private var notifications: some View {
        VStack(alignment: .leading, spacing: 9) {
            VStack(alignment: .leading, spacing: 6) {
                Toggle("iPhone push notifications", isOn: Binding(get: { model.notifications.enabled }, set: { enabled in
                    Task { await model.notifications.setEnabled(enabled, client: model.client) }
                }))
                .toggleStyle(SettingsToggleStyle(palette: palette))
                Text(model.notifications.status)
                    .font(WolfpackType.font(13, relativeTo: .footnote))
                    .foregroundStyle(palette.quiet)
                    .padding(.horizontal, 14)
                    .padding(.bottom, canReviewPeople ? 0 : 10)
                if canReviewPeople {
                    if let requested = model.notifications.answerPreviews.pending {
                        Text(requested ? "Answer previews: waiting for confirmation to turn on" : "Answer previews: waiting for confirmation to turn off")
                            .padding(.horizontal, 14)
                    } else {
                        Toggle("Answer previews", isOn: Binding(get: { model.notifications.answerPreviews.confirmed }, set: { enabled in
                            Task { await model.notifications.setAnswerPreviews(enabled, client: model.client) }
                        }))
                        .toggleStyle(SettingsToggleStyle(palette: palette))
                        .disabled(!model.notifications.enabled)
                    }
                    Text("Include answers to your direct questions in iPhone notifications.")
                        .font(WolfpackType.font(13, relativeTo: .footnote))
                        .foregroundStyle(palette.quiet)
                        .padding(.horizontal, 14)
                        .padding(.bottom, 10)
                }
                if model.notifications.denied {
                    deviceButton("Open iPhone Settings", icon: "arrow.up.right") {
                        if let url = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(url) }
                    }
                }
                if model.notifications.answerPreviews.pending != nil
                    || model.notifications.enabled && !model.notifications.denied && model.notifications.status != "On" {
                    deviceButton("Retry push setup", icon: "arrow.clockwise") {
                        Task { await model.notifications.sync(model.client, requestPermission: true) }
                    }
                }
            }
            .modifier(SettingsCard(palette: palette))
            Text("Get alerts for agent replies and questions while Wolfpack is in the background. Tap an alert to open its chat.")
                .font(WolfpackType.font(13, relativeTo: .footnote))
                .foregroundStyle(palette.quiet)
                .padding(.horizontal, 4)
            Toggle("Agent message banners", isOn: $agentMessageBanners)
                .toggleStyle(SettingsToggleStyle(palette: palette))
                .modifier(SettingsCard(palette: palette))
            Text("Show new-message banners for other chats while Wolfpack is open.")
                .font(WolfpackType.font(13, relativeTo: .footnote))
                .foregroundStyle(palette.quiet)
                .padding(.horizontal, 4)
        }
    }

    private var device: some View {
        VStack(alignment: .leading, spacing: 14) {
            VStack(alignment: .leading, spacing: 10) {
                Label(connectionStatus, systemImage: "desktopcomputer")
                    .font(WolfpackType.font(16, relativeTo: .headline, weight: .semibold))
                if streamUnavailable, let desktopConnected {
                    Text(desktopConnected ? "Last confirmed: desktop connected" : "Last confirmed: desktop disconnected")
                        .foregroundStyle(palette.quiet)
                }
                if retryingConnection {
                    WolfpackLoadingLine("Retrying connection…", palette: palette)
                } else if streamUnavailable || desktopConnected == false {
                    deviceButton("Retry", icon: "arrow.clockwise", action: retry)
                }
            }
            .padding(14)
            .frame(maxWidth: .infinity, alignment: .leading)
            .modifier(SettingsCard(palette: palette))

            VStack(alignment: .leading, spacing: 5) {
                deviceButton("Add a passkey", icon: "key") {
                    addingPasskey = true
                    Task {
                        await model.addPasskey()
                        addingPasskey = false
                    }
                }
                .disabled(addingPasskey)
                if addingPasskey { WolfpackLoadingLine("Adding passkey…", palette: palette) }
                if let error = model.error {
                    Text(error).font(WolfpackType.font(13, relativeTo: .footnote)).foregroundStyle(palette.quiet)
                }
            }
            .padding(.horizontal, 14)
            .modifier(SettingsCard(palette: palette))

            if confirmsSignOut {
                VStack(alignment: .leading, spacing: 8) {
                    Text("Sign out of Wolfpack?").fontWeight(.semibold)
                    HStack(spacing: 16) {
                        Button("Cancel") { confirmsSignOut = false }
                            .frame(minHeight: 44)
                        Button("Confirm sign out", role: .destructive) { Task { await model.signOut() } }
                            .frame(minHeight: 44)
                            .foregroundStyle(palette.accent)
                    }
                }
                .padding(14)
                .frame(maxWidth: .infinity, alignment: .leading)
                .modifier(SettingsCard(palette: palette))
            } else {
                deviceButton("Sign out", icon: "rectangle.portrait.and.arrow.right") { confirmsSignOut = true }
                    .padding(.horizontal, 14)
                    .modifier(SettingsCard(palette: palette))
            }
        }
        .font(WolfpackType.font(15, relativeTo: .body))
    }

    private var connectionStatus: String {
        if streamUnavailable { return "Connection interrupted" }
        guard let desktopConnected else { return "Connection not checked yet" }
        return desktopConnected ? "Desktop connected" : "Desktop disconnected"
    }

    private func sampleChat(_ sample: WolfpackPalette) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("Any updates?")
                .padding(10)
                .background(sample.accent.opacity(0.18), in: RoundedRectangle(cornerRadius: 12))
                .frame(maxWidth: .infinity, alignment: .trailing)
            HStack(alignment: .top, spacing: 8) {
                WolfpackFace(color: "coral").frame(width: 29, height: 29)
                VStack(alignment: .leading, spacing: 4) {
                    Text("Rivet").fontWeight(.semibold).foregroundStyle(sample.accent)
                    Text("The draft is ready to review.")
                }
                .padding(10)
                .background(sample.surface, in: RoundedRectangle(cornerRadius: 12))
            }
        }
        .font(WolfpackType.font(14, relativeTo: .subheadline))
        .foregroundStyle(sample.ink)
        .padding(14)
        .background(sample.canvas, in: RoundedRectangle(cornerRadius: 14))
        .overlay { RoundedRectangle(cornerRadius: 14).strokeBorder(sample.line) }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Chat preview")
        .accessibilityValue(sample.name)
        .accessibilityIdentifier("theme-chat-preview")
    }

    private func option(_ title: String, id: String, fill: Color?) -> some View {
        Button {
            preview = id
        } label: {
            HStack(spacing: 10) {
                if let fill {
                    Circle().fill(fill).overlay { Circle().strokeBorder(palette.line) }
                        .frame(width: 18, height: 18)
                } else {
                    Image(systemName: "circle.lefthalf.filled").frame(width: 18)
                        .foregroundStyle(palette.quiet)
                }
                Text(title)
                Spacer(minLength: 0)
                if preview == id {
                    Image(systemName: "checkmark").foregroundStyle(palette.accent).accessibilityHidden(true)
                }
            }
            .font(WolfpackType.font(15, relativeTo: .body))
            .padding(.horizontal, 14)
            .frame(minHeight: 48)
            .contentShape(Rectangle())
        }
        .accessibilityAddTraits(preview == id ? .isSelected : [])
    }

    private func route(_ title: String, icon: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 10) {
                Image(systemName: icon).foregroundStyle(palette.accent).frame(width: 23)
                Text(title)
                Spacer()
                Image(systemName: "chevron.right").font(.caption).foregroundStyle(palette.quiet)
            }
            .font(WolfpackType.font(15, relativeTo: .body, weight: .semibold))
            .padding(.horizontal, 14)
            .frame(minHeight: 52)
            .contentShape(Rectangle())
        }
    }

    private func deviceButton(_ title: String, icon: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Label(title, systemImage: icon)
                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                .contentShape(Rectangle())
        }
    }

    private func headerButton(_ title: String, icon: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: icon).frame(width: 44, height: 44).contentShape(Rectangle())
        }
        .foregroundStyle(palette.quiet)
        .accessibilityLabel(title)
    }

    private var divider: some View {
        Rectangle().fill(palette.line).frame(height: 1).padding(.leading, 14)
    }
}

private struct SettingsCard: ViewModifier {
    let palette: WolfpackPalette

    func body(content: Content) -> some View {
        content
            .background(palette.surface, in: RoundedRectangle(cornerRadius: 14))
            .overlay { RoundedRectangle(cornerRadius: 14).strokeBorder(palette.line).allowsHitTesting(false) }
    }
}

private struct SettingsToggleStyle: ToggleStyle {
    let palette: WolfpackPalette

    func makeBody(configuration: Configuration) -> some View {
        Button { configuration.isOn.toggle() } label: {
            HStack(spacing: 12) {
                configuration.label
                Spacer(minLength: 0)
                Capsule()
                    .fill(configuration.isOn ? palette.accent : palette.line)
                    .frame(width: 40, height: 24)
                    .overlay(alignment: configuration.isOn ? .trailing : .leading) {
                        Circle().fill(configuration.isOn ? palette.canvas : palette.ink)
                            .frame(width: 17, height: 17).padding(4)
                    }
                    .accessibilityHidden(true)
            }
            .font(WolfpackType.font(15, relativeTo: .body))
            .padding(.horizontal, 14)
            .frame(minHeight: 52)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityRepresentation {
            Toggle(isOn: configuration.$isOn) { configuration.label }.toggleStyle(.switch)
        }
    }
}
