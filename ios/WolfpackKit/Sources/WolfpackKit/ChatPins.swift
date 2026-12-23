import Foundation

extension CommandCenterHome.RecentChat {
    /// The same identity the chat switcher inside a Pack uses, so a pin made in either place shows in both.
    public var pinID: String { isGroup == true ? thread : avatarKey ?? thread }
}

extension MobileNavigation {
    /// Pinned chats keep their place even after they fall out of the recent window.
    public func chatList(pins: [String: Set<String>]) -> (pinned: [CommandCenterHome.RecentChat], recent: [CommandCenterHome.RecentChat]) {
        let recents = recentChats ?? []
        func isPinned(_ chat: CommandCenterHome.RecentChat) -> Bool { pins[chat.pack]?.contains(chat.pinID) == true }
        var pinned = recents.filter(isPinned)
        let listed = Set(pinned.map { $0.pack + "/" + $0.pinID })
        let quiet = packs.flatMap { pack -> [CommandCenterHome.RecentChat] in
            let missing = (pins[pack.id] ?? []).filter { !listed.contains(pack.id + "/" + $0) }
            guard !missing.isEmpty else { return [] }
            var seen = Set<String>()
            let contacts = (pack.contacts ?? []).filter { missing.contains($0.member) && seen.insert($0.member).inserted }.map {
                CommandCenterHome.RecentChat(pack: pack.id, packName: pack.name, thread: $0.thread, title: $0.name, at: nil,
                                             preview: nil, sender: nil, avatarKey: $0.member, color: $0.color,
                                             glasses: $0.glasses, isGroup: false)
            }
            let groups = (pack.groups ?? []).filter { missing.contains($0.thread) }.map {
                CommandCenterHome.RecentChat(pack: pack.id, packName: pack.name, thread: $0.thread, title: $0.name, at: nil,
                                             preview: nil, sender: nil, avatarKey: nil, color: nil, glasses: nil, isGroup: true)
            }
            return contacts + groups
        }
        pinned += quiet.sorted { $0.title.localizedCaseInsensitiveCompare($1.title) == .orderedAscending }
        return (pinned, recents.filter { !isPinned($0) })
    }
}
