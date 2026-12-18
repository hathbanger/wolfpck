// Read only the disposable vault window created by the desktop proof.
import ApplicationServices
import Foundation

func attribute(_ element: AXUIElement, _ key: String) -> CFTypeRef? {
    var result: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, key as CFString, &result) == .success else { return nil }
    return result
}
let app = AXUIElementCreateApplication(Int32(CommandLine.arguments[1])!)
guard let window = (attribute(app, kAXWindowsAttribute) as? [AXUIElement])?.first else { exit(1) }
print(attribute(window, kAXTitleAttribute) as? String ?? "")
func buttons(_ element: AXUIElement) {
    if attribute(element, kAXRoleAttribute) as? String == "AXButton" {
        print([kAXTitleAttribute, kAXDescriptionAttribute, kAXValueAttribute].compactMap {
            attribute(element, $0) as? String
        }.joined(separator: " "))
    }
    for child in attribute(element, kAXChildrenAttribute) as? [AXUIElement] ?? [] { buttons(child) }
}
buttons(window)
