import Foundation

public struct MobileChatActivity: Decodable, Sendable {
    private struct Chat: Decodable, Hashable, Sendable {
        let pack: String
        let thread: String
    }

    private let activeChats: Set<Chat>

    public func isWorking(_ target: CommandCenterHome.Target?) -> Bool {
        guard let target else { return false }
        return activeChats.contains(.init(pack: target.pack, thread: target.thread))
    }
}

/// A lightweight directory for the iPhone's Chats screen. Known conversations
/// may open from a scoped read-only preview while the live snapshot refreshes.
public struct MobileNavigation: Codable, Sendable {
    public struct Contact: Codable, Identifiable, Equatable, Sendable {
        public let member: String
        public let thread: String
        public let name: String
        public let color: String?
        public let glasses: Bool?

        public var id: String { member }
    }

    public struct Group: Codable, Identifiable, Equatable, Sendable {
        public let thread: String
        public let name: String
        public var id: String { thread }
    }

    public struct Project: Codable, Identifiable, Sendable {
        public let id: String
        public let name: String
        public let icon: String?
        public let colorTheme: String?
        public let paused: Bool?
        public let alpha: Contact?
        public let contacts: [Contact]?
        public let groups: [Group]?

        public func target(for contact: Contact) -> CommandCenterHome.Target {
            .init(pack: id, thread: contact.thread)
        }

        public func target(for group: Group) -> CommandCenterHome.Target {
            .init(pack: id, thread: group.thread)
        }
    }

    public let packs: [Project]
    public let chief: CommandCenterHome.Target?
    public let recentChats: [CommandCenterHome.RecentChat]?

    /// Older servers return their existing directory without Alpha metadata.
    /// Keep every Pack reachable while a paired server is being updated.
    public init(legacyPacks: [Pack]) {
        packs = legacyPacks.map {
            Project(id: $0.id, name: $0.name, icon: $0.icon, colorTheme: $0.colorTheme,
                    paused: $0.isPaused, alpha: nil, contacts: nil, groups: nil)
        }
        chief = nil
        recentChats = nil
    }
}
