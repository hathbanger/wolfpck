import ApplicationServices
import CoreServices
import Darwin
import Foundation

func emit(_ value: [String: Any]) {
  let data = try! JSONSerialization.data(withJSONObject: value, options: [.sortedKeys])
  FileHandle.standardOutput.write(data)
  FileHandle.standardOutput.write(Data([0x0a]))
}

func automation(_ bundle: String, ask: Bool) -> String {
  var target = AEAddressDesc()
  let id = Array(bundle.utf8)
  guard AECreateDesc(DescType(typeApplicationBundleID), id, id.count, &target) == noErr else { return "unavailable" }
  defer { AEDisposeDesc(&target) }
  var status = AEDeterminePermissionToAutomateTarget(&target, AEEventClass(typeWildCard), AEEventID(typeWildCard), ask)
  if status == OSStatus(procNotFound) {
    let open = Process()
    open.executableURL = URL(fileURLWithPath: "/usr/bin/open")
    open.arguments = ["-gj", "-b", bundle]
    try? open.run()
    open.waitUntilExit()
    for _ in 0..<20 where status == OSStatus(procNotFound) {
      usleep(250_000)
      status = AEDeterminePermissionToAutomateTarget(&target, AEEventClass(typeWildCard), AEEventID(typeWildCard), ask)
    }
  }
  switch status {
  case noErr: return "granted"
  case OSStatus(errAEEventNotPermitted): return "denied"
  case OSStatus(errAEEventWouldRequireUserConsent): return "undetermined"
  case OSStatus(procNotFound): return "unavailable"
  default: return "error"
  }
}

func folder(_ name: String) -> String {
  let path = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(name).path
  do {
    _ = try FileManager.default.contentsOfDirectory(atPath: path)
    return "granted"
  } catch let error as NSError {
    if error.domain == NSCocoaErrorDomain && error.code == NSFileReadNoPermissionError { return "denied" }
    if let posix = error.userInfo[NSUnderlyingErrorKey] as? NSError, posix.domain == NSPOSIXErrorDomain, posix.code == Int(EPERM) { return "denied" }
    return error.code == NSFileReadNoSuchFileError ? "unavailable" : "error"
  }
}

func fullDisk() -> String {
  let home = FileManager.default.homeDirectoryForCurrentUser
  for path in ["Library/Safari", "Library/Mail", "Library/Messages", "Library/Application Support/com.apple.TCC"] {
    let dir = opendir(home.appendingPathComponent(path).path)
    if let dir { closedir(dir); return "granted" }
    if errno == EPERM || errno == EACCES { return "denied" }
  }
  return "unavailable"
}

func permissions(prompt: Bool) {
  let ax = AXIsProcessTrustedWithOptions([kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: prompt] as CFDictionary)
  var result: [String: Any] = [
    "accessibility": ax ? "granted" : "denied",
    "automation": [
      "System Events": automation("com.apple.systemevents", ask: prompt),
      "Finder": automation("com.apple.finder", ask: prompt),
    ],
    "fullDisk": fullDisk(),
  ]
  result["folders"] = prompt
    ? ["Desktop": folder("Desktop"), "Documents": folder("Documents"), "Downloads": folder("Downloads")]
    : ["Desktop": "unchecked", "Documents": "unchecked", "Downloads": "unchecked"]
  result["bundle"] = Bundle.main.bundleIdentifier ?? NSNull()
  emit(result)
}

var child: pid_t = 0

func launch(_ arguments: [String]) -> Never {
  setenv("WOLFPACK_SERVER_HELPER", Bundle.main.executablePath ?? CommandLine.arguments[0], 1)
  var argv: [UnsafeMutablePointer<CChar>?] = arguments.map { strdup($0) } + [nil]
  let started = posix_spawn(&child, arguments[0], nil, nil, &argv, environ)
  guard started == 0 else {
    FileHandle.standardError.write("wolfpack-server: could not start \(arguments[0]): \(String(cString: strerror(started)))\n".data(using: .utf8)!)
    exit(127)
  }
  for sig in [SIGTERM, SIGINT, SIGHUP, SIGQUIT, SIGUSR1, SIGUSR2] {
    signal(sig) { received in if child > 0 { kill(child, received) } }
  }
  var status: Int32 = 0
  while waitpid(child, &status, 0) < 0 {
    if errno != EINTR { exit(1) }
  }
  let signaled = status & 0x7f
  if signaled == 0 { exit((status >> 8) & 0xff) }
  signal(signaled, SIG_DFL)
  kill(getpid(), signaled)
  exit(128 + signaled)
}

let args = Array(CommandLine.arguments.dropFirst())
switch args.first {
case "--permissions": permissions(prompt: args.contains("--prompt"))
case "--version": emit(["version": 1])
case .some(let program) where program.hasPrefix("/"): launch(args)
default:
  FileHandle.standardError.write("usage: wolfpack-server --permissions [--prompt] | /absolute/program [args...]\n".data(using: .utf8)!)
  exit(64)
}
