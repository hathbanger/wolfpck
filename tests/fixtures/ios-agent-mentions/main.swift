import Foundation

func expect(_ condition: Bool, _ message: String) {
    guard condition else {
        print("FAILED: " + message)
        exit(1)
    }
}

func opens(_ text: String, _ mentions: [AgentMention] = []) -> String? {
    AgentMentions.query(in: text, caret: text.utf16.count, mentions: mentions)?.text
}

expect(opens("Hi @Rel") == "Rel", "typing opens a tag")
expect(opens("@Release L") == "Release L", "names can have spaces")
for text in ["me@Rel", "Hi @ Rel", "Hi @Rel\nnext", "plain"] { expect(opens(text) == nil, "stays plain: " + text) }
expect(AgentMentions.matches("Release Lead", "lea") && !AgentMentions.matches("Scout", "cout"), "filters by word")

// An emoji is two UTF-16 units, as in the desktop app.
let typed = "👋 ask @rel today"
let query = AgentMentions.query(in: typed, caret: 11, mentions: [])!
let first = AgentMentions.insert(member: "a", name: "Release Lead", at: query, in: typed, mentions: [])
expect(first.text == "👋 ask @Release Lead today", "keeps surrounding text")
expect(first.mentions == [.init(member: "a", name: "Release Lead", start: 7)], "counts UTF-16 units")
expect(opens("👋 ask @Release Lead", first.mentions) == nil, "a picked tag stays closed")

// Two agents with one name stay bound to the member that was picked.
let again = first.text + " @Rel"
let second = AgentMentions.insert(member: "b", name: "Release Lead",
                                  at: AgentMentions.query(in: again, caret: again.utf16.count, mentions: first.mentions)!,
                                  in: again, mentions: AgentMentions.moved(first.mentions, from: first.text, to: again))
expect(second.mentions.map(\.member) == ["a", "b"], "keeps both members")

func members(_ text: String) -> [String] {
    AgentMentions.moved(second.mentions, from: second.text, to: text).map(\.member)
}
expect(members("Please " + second.text) == ["a", "b"], "an earlier edit moves tags")
expect(members(second.text.replacingOccurrences(of: "Lead today", with: "Lea today")) == ["b"], "an edited tag is plain text")
expect(members("") == [], "clearing removes tags")
expect(AgentMentions.editEnd(from: "Hi  there", to: "Hi @ there") == 4, "finds the caret in the middle of a draft")

let padded = "  " + first.text
let trimmed = AgentMentions.trimmed(AgentMentions.moved(first.mentions, from: first.text, to: padded), in: padded)
expect(trimmed == first.mentions, "trimming keeps the place")

// The saved send and the saved transcript carry the same tags after a relaunch.
let restored = try PropertyListDecoder().decode([AgentMention].self, from: PropertyListEncoder().encode(second.mentions))
expect(restored == second.mentions, "the outbox keeps tags")
let row: (String, Double) -> JSONValue = {
    .object(["member": .string($0), "name": .string("Release Lead"), "start": .number($1)])
}
let body = JSONValue.object(["text": .string(first.text), "mentions": .array([row("a", 7), row("b", 2), row("c", 7.5)])])
expect(AgentMentions.saved(in: body, text: first.text) == first.mentions, "ignores tags that do not match the text")
let event = ChatEvent(id: "e", thread: "t", task: nil, author: "owner", kind: "text", body: body, at: 0, hidden: 0)
expect(AgentMentions.saved(in: event.transcriptPreview().body, text: first.text) == first.mentions, "the cached transcript keeps tags")
