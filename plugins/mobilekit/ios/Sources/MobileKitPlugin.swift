import AVFoundation
import Photos
import StoreKit
import SwiftRs
import Tauri
import UIKit
import WebKit

class BannerArgs: Decodable {
  let adUnitId: String
  let background: String?
}

class BarsArgs: Decodable {
  let dark: Bool
}

class AwakeArgs: Decodable {
  let on: Bool
}

class ShareArgs: Decodable {
  let paths: [String]
  let uris: [String]?
  let mime: String?
  let title: String?
}

class MediaArgs: Decodable {
  let path: String
  let mime: String?
  let name: String?
  let album: String?
}

class PermissionsArgs: Decodable {
  let permissions: [String]?
}

struct PermissionState: Encodable {
  let camera: String
  let storage: String
}

struct MediaResult: Encodable {
  let uri: String
}

struct DeviceInfo: Encodable {
  let sdk: Int
  let model: String
}

struct Layout: Encodable {
  let top: Double
  let bottom: Double
  let banner: Double
}

/// Native helpers for the app's web screens: AdMob bottom banner, safe-area layout,
/// keep-awake, the rating prompt and the share sheet.
///
/// Google's ads SDK ships as a binary xcframework, which only the app target can
/// link, so the banner itself lives in the app (`src-tauri/ios-native`, class
/// `AppBannerProvider`) and this plugin calls it through the Objective-C runtime.
class MobileKitPlugin: Plugin {
  weak var webView: WKWebView?
  var bannerHeight: Double = 0
  var bannerShown = false

  @objc public override func load(webview: WKWebView) {
    self.webView = webview
  }

  func layout() -> Layout {
    let insets = webView?.window?.safeAreaInsets ?? .zero
    return Layout(
      top: Double(insets.top),
      bottom: Double(insets.bottom),
      banner: bannerShown ? bannerHeight : 0)
  }

  func sendLayout() {
    try? trigger("layout", data: layout())
  }

  private func bannerProvider() -> AnyObject? {
    return NSClassFromString("AppBannerProvider")
  }

  @objc public func getLayout(_ invoke: Invoke) {
    DispatchQueue.main.async { invoke.resolve(self.layout()) }
  }

  @objc public func showBanner(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(BannerArgs.self)
    DispatchQueue.main.async {
      guard let webView = self.webView, let host = webView.superview else {
        invoke.reject("The app view is not ready yet")
        return
      }
      guard let provider = self.bannerProvider() else {
        invoke.reject("Ads are not set up in this build (run scripts/ios-add-admob.rb)")
        return
      }
      let options = NSMutableDictionary()
      options["adUnitId"] = args.adUnitId
      options["host"] = host
      if let vc = self.manager.viewController { options["root"] = vc }
      if let hex = args.background, let color = UIColor(hex: hex) { options["background"] = color }
      let result = provider.perform(NSSelectorFromString("show:"), with: options)
      let height = (result?.takeUnretainedValue() as? NSNumber)?.doubleValue ?? 0
      self.bannerHeight = height
      self.bannerShown = height > 0
      self.sendLayout()
      invoke.resolve(self.layout())
    }
  }

  @objc public func hideBanner(_ invoke: Invoke) {
    DispatchQueue.main.async {
      _ = self.bannerProvider()?.perform(NSSelectorFromString("hide"))
      self.bannerShown = false
      self.sendLayout()
      invoke.resolve(self.layout())
    }
  }

  /// Status bar text colour follows the view controller; dark screens want light text.
  @objc public func setSystemBars(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(BarsArgs.self)
    DispatchQueue.main.async {
      self.manager.viewController?.overrideUserInterfaceStyle = args.dark ? .dark : .light
      self.manager.viewController?.setNeedsStatusBarAppearanceUpdate()
      invoke.resolve()
    }
  }

  /// The App Store's rating prompt. Apple decides whether it appears (at most three
  /// times a year per person), so this always resolves, shown or not.
  @objc public func requestReview(_ invoke: Invoke) throws {
    DispatchQueue.main.async {
      if let scene = UIApplication.shared.connectedScenes
        .first(where: { $0.activationState == .foregroundActive }) as? UIWindowScene
      {
        if #available(iOS 16.0, *) {
          AppStore.requestReview(in: scene)
        } else {
          SKStoreReviewController.requestReview(in: scene)
        }
      }
      invoke.resolve()
    }
  }

  @objc public func keepAwake(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(AwakeArgs.self)
    DispatchQueue.main.async {
      UIApplication.shared.isIdleTimerDisabled = args.on
      invoke.resolve()
    }
  }

  @objc public func deviceInfo(_ invoke: Invoke) {
    invoke.resolve(DeviceInfo(sdk: 0, model: UIDevice.current.model))
  }

  @objc public func shareFiles(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(ShareArgs.self)
    DispatchQueue.main.async {
      let items: [Any] = args.paths.map { URL(fileURLWithPath: $0) }
      guard !items.isEmpty, let vc = self.manager.viewController else {
        invoke.reject("Nothing to share")
        return
      }
      let sheet = UIActivityViewController(activityItems: items, applicationActivities: nil)
      sheet.popoverPresentationController?.sourceView = vc.view
      sheet.popoverPresentationController?.sourceRect = CGRect(x: vc.view.bounds.midX, y: vc.view.bounds.maxY - 80, width: 1, height: 1)
      vc.present(sheet, animated: true)
      invoke.resolve()
    }
  }

  // MARK: Camera permission and saving films

  private func cameraState() -> String {
    switch AVCaptureDevice.authorizationStatus(for: .video) {
    case .authorized: return "granted"
    case .denied, .restricted: return "denied"
    default: return "prompt"
    }
  }

  @objc public override func checkPermissions(_ invoke: Invoke) {
    invoke.resolve(PermissionState(camera: cameraState(), storage: "granted"))
  }

  @objc public override func requestPermissions(_ invoke: Invoke) {
    if cameraState() == "prompt" {
      AVCaptureDevice.requestAccess(for: .video) { _ in
        invoke.resolve(PermissionState(camera: self.cameraState(), storage: "granted"))
      }
    } else {
      invoke.resolve(PermissionState(camera: cameraState(), storage: "granted"))
    }
  }

  /// Saves a finished film (MP4 or GIF) into Photos, in an album named after the app.
  @objc public func saveMedia(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(MediaArgs.self)
    let url = URL(fileURLWithPath: args.path)
    let albumName = args.album ?? "Stopframe"
    let video = (args.mime ?? "video/mp4").hasPrefix("video/")
    PHPhotoLibrary.requestAuthorization(for: .readWrite) { status in
      guard status == .authorized || status == .limited else {
        invoke.reject("photos")
        return
      }
      var placeholder: PHObjectPlaceholder?
      PHPhotoLibrary.shared().performChanges({
        let req = PHAssetCreationRequest.forAsset()
        req.addResource(with: video ? .video : .photo, fileURL: url, options: nil)
        placeholder = req.placeholderForCreatedAsset
        let found = PHAssetCollection.fetchAssetCollections(with: .album, subtype: .any, options: nil)
        var album: PHAssetCollection?
        found.enumerateObjects { c, _, stop in
          if c.localizedTitle == albumName { album = c; stop.pointee = true }
        }
        if let a = album, let p = placeholder {
          PHAssetCollectionChangeRequest(for: a)?.addAssets([p] as NSArray)
        } else if let p = placeholder {
          PHAssetCollectionChangeRequest.creationRequestForAssetCollection(withTitle: albumName).addAssets([p] as NSArray)
        }
      }) { ok, error in
        if ok, let id = placeholder?.localIdentifier {
          invoke.resolve(MediaResult(uri: "ph://" + id))
        } else {
          invoke.reject(error?.localizedDescription ?? "Could not save to Photos")
        }
      }
    }
  }

  @objc public func openSettings(_ invoke: Invoke) {
    DispatchQueue.main.async {
      if let url = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(url) }
      invoke.resolve()
    }
  }
}

extension UIColor {
  convenience init?(hex: String) {
    var s = hex.trimmingCharacters(in: .whitespaces)
    if s.hasPrefix("#") { s.removeFirst() }
    guard s.count == 6, let v = UInt32(s, radix: 16) else { return nil }
    self.init(
      red: CGFloat((v >> 16) & 0xFF) / 255,
      green: CGFloat((v >> 8) & 0xFF) / 255,
      blue: CGFloat(v & 0xFF) / 255,
      alpha: 1)
  }
}

@_cdecl("init_plugin_mobilekit")
func initPlugin() -> Plugin {
  return MobileKitPlugin()
}
