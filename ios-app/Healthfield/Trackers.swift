import WebKit

/// Advertising trackers of the website are not loaded inside the app: customers were not asked, and a pharmacy
/// app must not tell advertisers what somebody looks at. PrivacyInfo.xcprivacy says "no tracking" because of this.
enum Trackers {
    /// Without alternatives (a|b), which these rules do not understand.
    private static let addresses = [
        "^https?://([^/]+\\\\.)?facebook\\\\.net/",
        "^https?://([^/]+\\\\.)?facebook\\\\.com/tr",
        "^https?://([^/]+\\\\.)?googletagmanager\\\\.com/",
        "^https?://([^/]+\\\\.)?google-analytics\\\\.com/",
        "^https?://([^/]+\\\\.)?googleadservices\\\\.com/",
        "^https?://([^/]+\\\\.)?doubleclick\\\\.net/",
        "^https?://([^/]+\\\\.)?google\\\\.com/pagead/",
        "^https?://([^/]+\\\\.)?google\\\\.com/ccm/",
    ]

    /// Calls `then` once the rules are in place, so that nothing is loaded before them.
    static func block(in controller: WKUserContentController, then: @escaping () -> Void) {
        let rules = addresses.map { "{\"trigger\":{\"url-filter\":\"\($0)\",\"load-type\":[\"third-party\"]},\"action\":{\"type\":\"block\"}}" }
        WKContentRuleListStore.default().compileContentRuleList(forIdentifier: "trackers", encodedContentRuleList: "[\(rules.joined(separator: ","))]") { list, error in
            assert(list != nil, "The tracker rules are wrong: \(String(describing: error))")
            if let list { controller.add(list) }
            then()
        }
    }
}
