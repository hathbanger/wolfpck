import CoreGraphics

let pack = CGSize(width: 44, height: 44)
let actions = CGSize(width: 132, height: 44)
let short = CGSize(width: 90, height: 44)
let group = CGSize(width: 166, height: 44)

func check(screen: CGFloat = 375, leading: CGSize = pack, trailing: CGSize = actions,
           ideal: CGSize = short, wrapped: CGSize? = nil, accessibility: Bool = false,
           stacked: Bool, expectedX: CGFloat, file: StaticString = #file, line: UInt = #line) {
    let width = screen - 8 // Two 4-point header insets.
    let layout = CompactChatHeaderLayout(forceStacked: accessibility)
    precondition(layout.usesTwoRows(width: width, leading: leading, picker: ideal, trailing: trailing) == stacked,
                 "Unexpected row choice", file: file, line: line)
    let picker = wrapped ?? ideal
    let rows = CompactChatHeaderLayout.rows(width: width, leading: leading, picker: picker,
                                            trailing: trailing, stacked: stacked)
    precondition(rows.picker.minX == expectedX, "Unexpected picker position", file: file, line: line)
    precondition(rows.leading.minX == 0 && rows.trailing.maxX == width, "Keep controls at their edges", file: file, line: line)
    precondition(!rows.picker.intersects(rows.leading) && !rows.picker.intersects(rows.trailing),
                 "No overlapping touch targets", file: file, line: line)
    precondition(rows.picker.minX >= 0 && rows.picker.maxX <= width, "Keep the title inside the viewport", file: file, line: line)
    let controlsHeight = max(leading.height, trailing.height)
    let height = stacked ? controlsHeight + 4 + picker.height : max(controlsHeight, picker.height)
    precondition(rows.height == height, "Reserve the full row height", file: file, line: line)
}

check(stacked: false, expectedX: 138.5) // An ordinary name stays centered.
check(ideal: group, stacked: false, expectedX: 65) // Use the room on the side with fewer controls.
check(leading: actions, trailing: pack, ideal: group, stacked: false, expectedX: 136)
check(screen: 320, stacked: false, expectedX: 86)
check(screen: 320, ideal: CGSize(width: 128, height: 44), stacked: false, expectedX: 48)
check(screen: 320, ideal: CGSize(width: 129, height: 44), stacked: true, expectedX: 91.5)
check(ideal: CGSize(width: 420, height: 44), wrapped: CGSize(width: 367, height: 64), stacked: true, expectedX: 0)
check(accessibility: true, stacked: true, expectedX: 138.5)
