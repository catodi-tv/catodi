import ExpoModulesCore

// src/device.ts: the downloads folder stays out of the iCloud and device backups (Apple's data storage guidelines:
// content the app can download again). The flag on the folder covers what is in it.
public class CatodiBackupModule: Module {
  public func definition() -> ModuleDefinition {
    Name("CatodiBackup")

    Function("exclude") { (uri: String) in
      guard var url = URL(string: uri) else { return }
      var values = URLResourceValues()
      values.isExcludedFromBackup = true
      try url.setResourceValues(values)
    }
  }
}
