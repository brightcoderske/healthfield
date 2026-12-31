import QuickLook
import UIKit
import WebKit

/// Prescriptions, attachments and other files: fetched with the customer's own sign-in and shown in the
/// phone's viewer, which can also share, save and print them. The copy is deleted when the viewer closes.
final class DocumentOpener: NSObject, WKDownloadDelegate, QLPreviewControllerDataSource, QLPreviewControllerDelegate {
    weak var presenter: UIViewController?
    private var folder: URL?
    private var file: URL?
    /// A download is stopped if nobody keeps it.
    private var current: WKDownload?

    static func isDocument(_ response: WKNavigationResponse) -> Bool {
        if !response.canShowMIMEType { return true }
        if let answer = response.response as? HTTPURLResponse,
           answer.value(forHTTPHeaderField: "Content-Disposition")?.lowercased().hasPrefix("attachment") == true { return true }
        let type = response.response.mimeType ?? ""
        return type == "application/pdf" || type.hasPrefix("image/")
    }

    func open(_ url: URL, with web: WKWebView) {
        Task { @MainActor in follow(await web.startDownload(using: URLRequest(url: url))) }
    }

    func follow(_ download: WKDownload) {
        current = download
        download.delegate = self
    }

    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String) async -> URL? {
        if let answer = response as? HTTPURLResponse, !(200..<300).contains(answer.statusCode) {
            await sayItFailed(answer.statusCode == 401 ? "Please sign in again to open this." : nil)
            return nil
        }
        // A folder of its own, so that two files with one name never meet.
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        do { try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true, attributes: [.protectionKey: FileProtectionType.complete]) } catch { return nil }
        clean()
        self.folder = folder
        file = folder.appendingPathComponent((suggestedFilename as NSString).lastPathComponent)
        return file
    }

    func downloadDidFinish(_ download: WKDownload) {
        current = nil
        guard let presenter, file != nil else { return }
        let viewer = QLPreviewController()
        viewer.dataSource = self
        viewer.delegate = self
        presenter.present(viewer, animated: true)
    }

    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        current = nil
        guard (error as NSError).code != NSURLErrorCancelled else { return }
        Task { @MainActor in await sayItFailed(nil) }
    }

    @MainActor
    private func sayItFailed(_ reason: String?) async {
        guard let presenter, presenter.presentedViewController == nil else { return }
        await presenter.ask(reason ?? "This file could not be opened. Check your connection and try again.", cancel: nil)
    }

    private func clean() {
        if let folder { try? FileManager.default.removeItem(at: folder) }
        folder = nil
        file = nil
    }

    func numberOfPreviewItems(in controller: QLPreviewController) -> Int { file == nil ? 0 : 1 }
    func previewController(_ controller: QLPreviewController, previewItemAt index: Int) -> QLPreviewItem { (file ?? URL(fileURLWithPath: "/")) as NSURL }
    func previewControllerDidDismiss(_ controller: QLPreviewController) { clean() }
}
