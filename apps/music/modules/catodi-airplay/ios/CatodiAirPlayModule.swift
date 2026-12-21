import AVKit
import ExpoModulesCore

// The system AirPlay picker for Catodi Music on iOS, the only way to cast there (D33: no UPnP on Apple devices). It is
// the AirPlay row of the Play on sheet (src/playon.tsx): an invisible picker as big as the row, with the label drawn
// over it. AVRoutePickerView routes the app's audio session, so
// expo-audio's player needs nothing: its `.playback` category allows AirPlay. The same view the video app gets from
// expo-video (VideoAirPlayButton), with audio routes first instead of video ones.

public final class CatodiAirPlayModule: Module {
  public func definition() -> ModuleDefinition {
    Name("CatodiAirPlay")

    View(CatodiAirPlayView.self) {
      Prop("tint") { (view, tint: UIColor?) in
        view.picker.tintColor = tint
      }
      Prop("activeTint") { (view, tint: UIColor?) in
        view.picker.activeTintColor = tint
      }
    }
  }
}

public final class CatodiAirPlayView: ExpoView {
  let picker = AVRoutePickerView()

  public required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    picker.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    picker.prioritizesVideoDevices = false
    addSubview(picker)
    addGestureRecognizer(UITapGestureRecognizer(target: self, action: #selector(tapped)))
  }

  // A tap anywhere in the view that misses the picker's own button (it may be laid out smaller than the row) is
  // passed on to that button, so the whole row opens the system picker: AVRoutePickerView has no public way to open
  // it. A tap on the button itself stays the button's (UIKit gives a control's tap precedence over this recognizer).
  @objc private func tapped() {
    firstButton(in: picker)?.sendActions(for: .touchUpInside)
  }

  private func firstButton(in view: UIView) -> UIButton? {
    for sub in view.subviews {
      if let button = sub as? UIButton ?? firstButton(in: sub) {
        return button
      }
    }
    return nil
  }
}
