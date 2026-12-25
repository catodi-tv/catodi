import AVFoundation
import VideoToolbox
import ExpoModulesCore
import UIKit

// src/keys.ts: React Native has no key events on iOS, so the player puts this invisible view on screen. While `active`
// it holds the first responder and hands every press without Command, Control or Option to JS, named as the web's
// KeyboardEvent.key ("ArrowLeft", " ", "k", "?"); the rest goes on up the responder chain (system shortcuts).
public class CatodiKeysModule: Module {
  #if !os(tvOS)
  private var before: CGFloat?
  #endif

  public func definition() -> ModuleDefinition {
    Name("CatodiKeys")

    // src/probe.ts nativeProfile: whether AVPlayer plays HDR here. False on an iPad without an HDR screen, where
    // AVPlayer drops every PQ variant of an HLS stream (CoreMediaErrorDomain -12642), so the server tone-maps.
    Function("hdr") { () -> Bool in
      AVPlayer.eligibleForHDRPlayback
    }

    // src/probe.ts nativeProfile: what this device decodes, asked instead of written from Apple's pages (an A10 iPad
    // took the HEVC 4K the pages promise and refused it as "no alternates with valid codecs", Mayday 6 Dec). `types`
    // are MIME types with RFC 6381 codecs, answered by AVURLAsset; `hevc` is whether VideoToolbox decodes HEVC in
    // hardware; `screen` the screen's long and short side in pixels.
    Function("decodes") { (types: [String]) -> [String: Any] in
      let px = UIScreen.main.nativeBounds.size
      return [
        "types": types.map { AVURLAsset.isPlayableExtendedMIMEType($0) },
        "hevc": VTIsHardwareDecodeSupported(kCMVideoCodecType_HEVC),
        "screen": [max(px.width, px.height), min(px.width, px.height)],
      ]
    }

    // src/report.ts: the app's version and the build number TestFlight shows, sent with every playback start so a
    // playback report names the exact build.
    Function("build") { () -> [String: String] in
      let info = Bundle.main.infoDictionary ?? [:]
      return [
        "version": info["CFBundleShortVersionString"] as? String ?? "",
        "build": info["CFBundleVersion"] as? String ?? "",
      ]
    }

    // The Apple TV has no brightness to set, and react-native-tvos handles its remote.
    #if !os(tvOS)
    // The player's brightness swipe (src/brightness.ts): the screen's brightness 0–1; a value below 0 puts back the
    // one from before the first change (iOS keeps an app's brightness after it leaves, so the player restores it).
    AsyncFunction("brightness") { () -> Double in
      Double(UIScreen.main.brightness)
    }.runOnQueue(.main)

    AsyncFunction("setBrightness") { (value: Double) in
      if value < 0 {
        if let was = self.before { UIScreen.main.brightness = was }
        self.before = nil
        return
      }
      if self.before == nil { self.before = UIScreen.main.brightness }
      UIScreen.main.brightness = CGFloat(min(1, value))
    }.runOnQueue(.main)

    View(KeyCatcherView.self) {
      Events("onKey")

      Prop("active") { (view: KeyCatcherView, active: Bool) in
        view.active = active
      }
    }
    #endif
  }
}

#if !os(tvOS)
class KeyCatcherView: ExpoView {
  let onKey = EventDispatcher()
  var active = true {
    didSet { claim() }
  }

  override var canBecomeFirstResponder: Bool { active }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    claim()
  }

  // A menu's text field takes the first responder while it is open (the player turns `active` off meanwhile).
  private func claim() {
    DispatchQueue.main.async { [weak self] in
      guard let self, self.window != nil else { return }
      if self.active { self.becomeFirstResponder() } else if self.isFirstResponder { self.resignFirstResponder() }
    }
  }

  private func name(_ press: UIPress) -> String? {
    guard active, let key = press.key else { return nil }
    if !key.modifierFlags.isDisjoint(with: [.command, .control, .alternate]) { return nil }
    switch key.keyCode {
    case .keyboardLeftArrow: return "ArrowLeft"
    case .keyboardRightArrow: return "ArrowRight"
    case .keyboardUpArrow: return "ArrowUp"
    case .keyboardDownArrow: return "ArrowDown"
    case .keyboardPageUp: return "PageUp"
    case .keyboardPageDown: return "PageDown"
    case .keyboardSpacebar: return " "
    default:
      let c = key.characters
      return c.count == 1 ? c : nil
    }
  }

  override func pressesBegan(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
    var rest = Set<UIPress>()
    for press in presses {
      if let key = name(press) { onKey(["key": key]) } else { rest.insert(press) }
    }
    if !rest.isEmpty { super.pressesBegan(rest, with: event) }
  }

  // The presses handled here end here too, so UIKit never sees half a press.
  override func pressesEnded(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
    let rest = presses.filter { name($0) == nil }
    if !rest.isEmpty { super.pressesEnded(rest, with: event) }
  }

  override func pressesCancelled(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
    let rest = presses.filter { name($0) == nil }
    if !rest.isEmpty { super.pressesCancelled(rest, with: event) }
  }
}
#endif
