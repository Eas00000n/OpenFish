// openfish-screen: tiny macOS helper for OpenFish's desktop computer use (main display only).
//   openfish-screen check          -> one JSON line: permissions and main display geometry
//   openfish-screen serve          -> reads commands from stdin, one per line, answers "ok ..." / "err ...";
//                                     also prints "event mouse" / "event esc" when the person takes over.
// Coordinates are global points (main display origin 0,0). Screenshots are taken by Node with /usr/sbin/screencapture.
import AppKit
import ApplicationServices
import CoreGraphics
import Foundation

setvbuf(stdout, nil, _IOLBF, 0)

func out(_ s: String) { print(s); fflush(stdout) }

func json(_ d: [String: Any]) -> String {
  let data = try! JSONSerialization.data(withJSONObject: d, options: [.sortedKeys])
  return String(data: data, encoding: .utf8)!
}

func check() {
  let main = CGMainDisplayID()
  let b = CGDisplayBounds(main)
  var count: UInt32 = 0
  CGGetActiveDisplayList(0, nil, &count)
  let mode = CGDisplayCopyDisplayMode(main)
  out(json([
    "accessibility": AXIsProcessTrusted(),
    "screen": CGPreflightScreenCaptureAccess(),
    "pointW": b.width, "pointH": b.height,
    "pixelW": mode?.pixelWidth ?? Int(b.width), "pixelH": mode?.pixelHeight ?? Int(b.height),
    "displays": count,
  ]))
}

let keyCodes: [String: CGKeyCode] = [
  "a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7, "c": 8, "v": 9, "b": 11, "q": 12, "w": 13, "e": 14, "r": 15,
  "y": 16, "t": 17, "1": 18, "2": 19, "3": 20, "4": 21, "6": 22, "5": 23, "=": 24, "9": 25, "7": 26, "-": 27, "8": 28, "0": 29,
  "]": 30, "o": 31, "u": 32, "[": 33, "i": 34, "p": 35, "l": 37, "j": 38, "'": 39, "k": 40, ";": 41, "\\": 42, ",": 43, "/": 44,
  "n": 45, "m": 46, ".": 47, "`": 50,
  "enter": 36, "return": 36, "tab": 48, "space": 49, " ": 49, "backspace": 51, "escape": 53, "esc": 53, "delete": 117,
  "home": 115, "end": 119, "pageup": 116, "pagedown": 121, "arrowleft": 123, "arrowright": 124, "arrowdown": 125, "arrowup": 126,
  "f5": 96,
]

let src = CGEventSource(stateID: .hidSystemState)
var expected: CGPoint? = nil
var busyUntil = Date.distantPast
let lock = NSLock()

func mark(_ p: CGPoint?) { lock.lock(); if let p = p { expected = p }; busyUntil = Date().addingTimeInterval(0.35); lock.unlock() }

func post(_ e: CGEvent?) { e?.post(tap: .cghidEventTap) }

func mouse(_ type: CGEventType, _ p: CGPoint, _ button: CGMouseButton = .left, clicks: Int64 = 1) {
  let e = CGEvent(mouseEventSource: src, mouseType: type, mouseCursorPosition: p, mouseButton: button)
  e?.setIntegerValueField(.mouseEventClickState, value: clicks)
  post(e)
}

func click(_ p: CGPoint, _ n: Int, right: Bool) {
  mark(p)
  mouse(.mouseMoved, p)
  usleep(40_000)
  let (down, up, btn): (CGEventType, CGEventType, CGMouseButton) = right ? (.rightMouseDown, .rightMouseUp, .right) : (.leftMouseDown, .leftMouseUp, .left)
  for i in 1...n {
    mouse(down, p, btn, clicks: Int64(i))
    usleep(30_000)
    mouse(up, p, btn, clicks: Int64(i))
    usleep(60_000)
  }
  mark(p)
}

func key(_ combo: String) -> Bool {
  var flags: CGEventFlags = []
  var code: CGKeyCode? = nil
  for part in combo.lowercased().split(separator: "+").map(String.init) {
    switch part {
    case "cmd", "command", "meta": flags.insert(.maskCommand)
    case "ctrl", "control": flags.insert(.maskControl)
    case "alt", "option": flags.insert(.maskAlternate)
    case "shift": flags.insert(.maskShift)
    default: code = keyCodes[part]
    }
  }
  guard let c = code else { return false }
  mark(nil)
  let d = CGEvent(keyboardEventSource: src, virtualKey: c, keyDown: true); d?.flags = flags; post(d)
  usleep(30_000)
  let u = CGEvent(keyboardEventSource: src, virtualKey: c, keyDown: false); u?.flags = flags; post(u)
  mark(nil)
  return true
}

func type(_ text: String) {
  mark(nil)
  for ch in text {
    var units = Array(String(ch).utf16)
    let d = CGEvent(keyboardEventSource: src, virtualKey: 0, keyDown: true)
    d?.keyboardSetUnicodeString(stringLength: units.count, unicodeString: &units)
    post(d)
    let u = CGEvent(keyboardEventSource: src, virtualKey: 0, keyDown: false)
    u?.keyboardSetUnicodeString(stringLength: units.count, unicodeString: &units)
    post(u)
    usleep(25_000)
    mark(nil)
  }
}

func attr(_ el: AXUIElement, _ name: String) -> String {
  var v: CFTypeRef?
  guard AXUIElementCopyAttributeValue(el, name as CFString, &v) == .success, let s = v as? String else { return "" }
  return s
}

func at(_ p: CGPoint) -> String {
  let sys = AXUIElementCreateSystemWide()
  var hit: AXUIElement?
  guard AXUIElementCopyElementAtPosition(sys, Float(p.x), Float(p.y), &hit) == .success, var el = hit else { return "null" }
  let role = attr(el, kAXRoleAttribute)
  var label = ""
  for _ in 0..<5 {
    label = [attr(el, kAXTitleAttribute), attr(el, kAXDescriptionAttribute), attr(el, kAXHelpAttribute)].filter { !$0.isEmpty }.joined(separator: " ")
    if !label.isEmpty { break }
    var parent: CFTypeRef?
    guard AXUIElementCopyAttributeValue(el, kAXParentAttribute as CFString, &parent) == .success, let pe = parent else { break }
    el = pe as! AXUIElement
  }
  let secure = role == "AXSecureTextField" || attr(el, kAXSubroleAttribute) == "AXSecureTextField"
  let editable = ["AXTextField", "AXTextArea", "AXComboBox", "AXSearchField", "AXSecureTextField"].contains(role)
  let value = secure ? "" : String(attr(el, kAXValueAttribute).prefix(80))
  return json(["tag": role, "role": secure ? "password" : role, "label": String(label.prefix(120)), "text": value, "editable": editable])
}

// The person moved the mouse or pressed Esc: tell Node at once.
func watch() {
  Thread.detachNewThread {
    var escDown = false
    while true {
      usleep(80_000)
      lock.lock(); let exp = expected; let busy = Date() < busyUntil; lock.unlock()
      if busy { continue }
      let esc = CGEventSource.keyState(.combinedSessionState, key: 53)
      if esc && !escDown { out("event esc") }
      escDown = esc
      if let e = exp, let now = CGEvent(source: nil)?.location, hypot(now.x - e.x, now.y - e.y) > 6 {
        out("event mouse")
        lock.lock(); expected = now; lock.unlock()
      }
    }
  }
}

func serve() {
  if let now = CGEvent(source: nil)?.location { expected = now }
  watch()
  while let line = readLine() {
    let a = line.split(separator: " ", maxSplits: 5).map(String.init)
    guard let cmd = a.first else { continue }
    let n = a.dropFirst().compactMap { Double($0) }
    switch cmd {
    case "move" where n.count == 2:
      let p = CGPoint(x: n[0], y: n[1]); mark(p); mouse(.mouseMoved, p); mark(p); out("ok")
    case "click" where n.count >= 2:
      click(CGPoint(x: n[0], y: n[1]), n.count > 2 ? Int(n[2]) : 1, right: false); out("ok")
    case "rclick" where n.count == 2:
      click(CGPoint(x: n[0], y: n[1]), 1, right: true); out("ok")
    case "drag" where n.count == 4:
      let p = CGPoint(x: n[0], y: n[1]), q = CGPoint(x: n[2], y: n[3])
      mark(p); mouse(.mouseMoved, p); mouse(.leftMouseDown, p)
      for i in 1...12 { let t = Double(i) / 12; let m = CGPoint(x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t); mark(m); mouse(.leftMouseDragged, m); usleep(16_000) }
      mouse(.leftMouseUp, q); mark(q); out("ok")
    case "scroll" where n.count == 4:
      let p = CGPoint(x: n[0], y: n[1]); mark(p); mouse(.mouseMoved, p)
      let e = CGEvent(scrollWheelEvent2Source: src, units: .pixel, wheelCount: 2, wheel1: Int32(-n[3]), wheel2: Int32(-n[2]), wheel3: 0)
      post(e); mark(p); out("ok")
    case "key" where a.count == 2:
      out(key(a[1]) ? "ok" : "err 不认识的按键 \(a[1])")
    case "type" where a.count == 2:
      if let d = Data(base64Encoded: a[1]), let s = String(data: d, encoding: .utf8) { type(s); out("ok") } else { out("err 文字编码不对") }
    case "at" where n.count == 2:
      out("ok " + at(CGPoint(x: n[0], y: n[1])))
    case "check":
      check()
    default:
      out("err 不认识的命令")
    }
  }
}

switch CommandLine.arguments.dropFirst().first ?? "" {
case "check": check()
case "serve": serve()
default:
  FileHandle.standardError.write("用法: openfish-screen check | serve\n".data(using: .utf8)!)
  exit(2)
}
