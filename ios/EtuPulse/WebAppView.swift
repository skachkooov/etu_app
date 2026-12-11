import SwiftUI
import WebKit
import UIKit

struct WebAppView: UIViewRepresentable {
    func makeCoordinator() -> Coordinator {
        Coordinator()
    }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.userContentController.add(context.coordinator, name: "etuBridge")

        let webView = WKWebView(frame: .zero, configuration: config)
        webView.navigationDelegate = context.coordinator
        webView.uiDelegate = context.coordinator
        webView.scrollView.bounces = true
        webView.isOpaque = false
        webView.backgroundColor = .systemGroupedBackground
        context.coordinator.webView = webView

        if let indexURL = Bundle.main.url(forResource: "index", withExtension: "html", subdirectory: "www") {
            let wwwDir = indexURL.deletingLastPathComponent()
            webView.loadFileURL(indexURL, allowingReadAccessTo: wwwDir)
        }
        return webView
    }

    func updateUIView(_ uiView: WKWebView, context: Context) {}

    final class Coordinator: NSObject, WKScriptMessageHandler, WKNavigationDelegate, WKUIDelegate {
        weak var webView: WKWebView?

        func userContentController(
            _ userContentController: WKUserContentController,
            didReceive message: WKScriptMessage
        ) {
            guard message.name == "etuBridge",
                  message.frameInfo.isMainFrame,
                  let dict = message.body as? [String: Any],
                  let rawId = dict["id"] as? String,
                  let rawMethod = dict["method"] as? String,
                  let url = dict["url"] as? String else {
                return
            }
            // id попадает в JS-строку — оставляем только безопасные символы.
            let safeId = String(rawId.unicodeScalars.filter { Coordinator.safeIdScalars.contains($0) })
            if safeId.isEmpty { return }
            let body = dict["body"] as? String ?? ""
            let method = rawMethod.uppercased()

            // Мост принимает только API-запросы и whitelist методов.
            guard Coordinator.allowedMethods.contains(method), url.hasPrefix("/api/") else {
                reply(id: safeId, status: 400, json: #"{"error":"Недопустимый запрос"}"#)
                return
            }

            Task {
                let (status, jsonText) = await EtuNativeBackend.shared.handle(
                    method: method,
                    rawURL: url,
                    bodyStr: body
                )
                self.reply(id: safeId, status: status, json: jsonText)
            }
        }

        private static let allowedMethods: Set<String> = ["GET", "POST", "PATCH", "DELETE"]
        private static let safeIdScalars: CharacterSet = {
            var set = CharacterSet.alphanumerics
            set.insert(charactersIn: "-_")
            return set
        }()

        private func reply(id: String, status: Int, json: String) {
            let b64 = Data(json.utf8).base64EncodedString()
            let js = "window.__etuNativeResolveBase64('\(id)', \(status), '\(b64)')"
            Task { @MainActor in
                self.webView?.evaluateJavaScript(js, completionHandler: nil)
            }
        }

        func webView(
            _ webView: WKWebView,
            decidePolicyFor navigationAction: WKNavigationAction,
            decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
        ) {
            if let url = navigationAction.request.url,
               let scheme = url.scheme?.lowercased(),
               scheme == "http" || scheme == "https" || scheme == "mailto" || scheme == "tel" {
                UIApplication.shared.open(url)
                decisionHandler(.cancel)
                return
            }
            decisionHandler(.allow)
        }

        func webView(
            _ webView: WKWebView,
            createWebViewWith configuration: WKWebViewConfiguration,
            for navigationAction: WKNavigationAction,
            windowFeatures: WKWindowFeatures
        ) -> WKWebView? {
            if let url = navigationAction.request.url,
               let scheme = url.scheme?.lowercased(),
               scheme == "http" || scheme == "https" || scheme == "mailto" || scheme == "tel" {
                UIApplication.shared.open(url)
            }
            return nil
        }
    }
}
