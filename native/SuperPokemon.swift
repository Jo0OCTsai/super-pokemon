import AppKit
import CryptoKit
import WebKit
import UniformTypeIdentifiers
import Darwin

// The web view can supply reviewed Markdown, never a destination path.
// An exclusive 0600 open also refuses existing files and symbolic links.
private func saveLocalReport(_ markdown: String, to url: URL) -> Bool {
    guard url.isFileURL, url.pathExtension.lowercased() == "md",
          let info = try? url.deletingLastPathComponent().resourceValues(forKeys: [.volumeIsLocalKey]),
          info.volumeIsLocal == true else { return false }
    let fd = Darwin.open(url.path, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, 0o600)
    guard fd >= 0 else { return false }
    let saved = Data(markdown.utf8).withUnsafeBytes { raw -> Bool in
        guard let bytes = raw.baseAddress else { return false }
        var offset = 0
        while offset < raw.count {
            let n = Darwin.write(fd, bytes.advanced(by: offset), raw.count - offset)
            if n == -1 && errno == EINTR { continue }
            guard n > 0 else { return false }
            offset += n
        }
        return Darwin.fsync(fd) == 0
    }
    let closed = Darwin.close(fd)
    return saved && closed == 0
}

// The only IPC is a pair of pipes to the parent. No server, screen recording or global key hooks.
func post(_ message: [String: Any]) {
    guard JSONSerialization.isValidJSONObject(message),
          var data = try? JSONSerialization.data(withJSONObject: message) else { return }
    data.append(10)
    FileHandle.standardOutput.write(data)
}

func logFailure(_ text: String) {
    FileHandle.standardError.write(Data((text + "\n").utf8))
}

final class PetHitArea: NSView {
    weak var owner: SuperPokemon?
    var start = NSPoint.zero
    var origin = NSPoint.zero
    var moved = false
    var bubble = false
    var bubbleTip = false
    override func hitTest(_ point: NSPoint) -> NSView? {
        guard bounds.contains(point) else { return nil }
        let y = point.y / bounds.height
        let x = point.x / bounds.width
        return (y > 0.69 ? bubble : x > 0.16 && x < 0.84) ? self : nil
    }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    override func resetCursorRects() { addCursorRect(bounds, cursor: .openHand) }
    override func mouseDown(with event: NSEvent) {
        start = NSEvent.mouseLocation
        origin = window?.frame.origin ?? .zero
        moved = false
    }
    override func mouseDragged(with event: NSEvent) {
        let cursor = NSEvent.mouseLocation
        let dx = cursor.x - start.x, dy = cursor.y - start.y
        if !moved && hypot(dx,dy) < 3 { return }
        moved = true
        window?.setFrameOrigin(NSPoint(x:origin.x+dx, y:origin.y+dy))
    }
    override func mouseUp(with event: NSEvent) {
        if moved { owner?.placeAfterDrag() }
        else if bubble && event.locationInWindow.y > bounds.height * 0.69 { owner?.touch(open:true) }
        else if event.clickCount >= 2 { owner?.showBoard() }
        else { owner?.touch(open:false) }
    }
    override func rightMouseDown(with event: NSEvent) {
        if let menu = owner?.menu() { NSMenu.popUpContextMenu(menu, with: event, for: self) }
    }
    override func otherMouseDown(with event: NSEvent) { owner?.showBoard() }
    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        trackingAreas.forEach(removeTrackingArea)
        addTrackingArea(NSTrackingArea(rect: bounds, options: [.mouseEnteredAndExited,.activeAlways,.inVisibleRect], owner: self))
    }
    override func mouseEntered(with event: NSEvent) { owner?.hover(true) }
    override func mouseExited(with event: NSEvent) { owner?.hover(false) }
}
final class TitleDrag: NSView {
    override func mouseDown(with event: NSEvent) {
        if event.clickCount == 2 { window?.zoom(nil) }
        else { window?.performDrag(with: event) }
    }
}
// A browser File object cannot provide a trustworthy absolute Finder path.
// Accept only local file URLs, and only while the discovery list is open.
final class ProjectView: WKWebView {
    var drop: (([String]) -> Void)?
    var highlight: ((Bool) -> Void)?
    var acceptsProjects = false {
        didSet {
            if acceptsProjects { registerForDraggedTypes([.fileURL]) }
            else if oldValue { highlight?(false) }
        }
    }
    func takeProjects(_ board: NSPasteboard) -> Bool {
        guard acceptsProjects, let urls = board.readObjects(forClasses:[NSURL.self],
            options:[.urlReadingFileURLsOnly:true]) as? [URL], !urls.isEmpty,
            urls.allSatisfy({ $0.isFileURL && ($0.host == nil || $0.host == "" || $0.host == "localhost") }) else { return false }
        drop?(urls.prefix(101).map { $0.path })
        return true
    }
    override func draggingEntered(_ sender: NSDraggingInfo) -> NSDragOperation {
        guard acceptsProjects, sender.draggingPasteboard.types?.contains(.fileURL) == true else {
            return super.draggingEntered(sender)
        }
        highlight?(true)
        return .copy
    }
    override func draggingUpdated(_ sender: NSDraggingInfo) -> NSDragOperation {
        if acceptsProjects && sender.draggingPasteboard.types?.contains(.fileURL) == true { return .copy }
        return super.draggingUpdated(sender)
    }
    override func draggingExited(_ sender: NSDraggingInfo?) {
        if acceptsProjects { highlight?(false) }
        else { super.draggingExited(sender) }
    }
    override func prepareForDragOperation(_ sender: NSDraggingInfo) -> Bool {
        if acceptsProjects && sender.draggingPasteboard.types?.contains(.fileURL) == true { return true }
        return super.prepareForDragOperation(sender)
    }
    override func performDragOperation(_ sender: NSDraggingInfo) -> Bool {
        if acceptsProjects && sender.draggingPasteboard.types?.contains(.fileURL) == true {
            highlight?(false)
            return takeProjects(sender.draggingPasteboard)
        }
        return super.performDragOperation(sender)
    }
}
final class SuperPokemon: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKScriptMessageHandler, NSWindowDelegate {
    let webRoot: URL
    let showAtStart: Bool
    let testFolder: URL?
    var board: NSWindow!
    var panel: NSPanel!
    var main: WKWebView!
    var pet: WKWebView!
    var hit: PetHitArea!
    var item: NSStatusItem?
    var loaded = Set<ObjectIdentifier>()
    var first = true
    var state: [String: Any] = [:]
    var openTime: Double = 0
    var small = false
    var testing = false
    var practicing = false
    var toolBubble = false
    var progressBubble: Int?

    init(_ root: String, _ show: Bool, _ test: String?) {
        webRoot = URL(fileURLWithPath: root, isDirectory: true).standardizedFileURL
        showAtStart = show
        testFolder = test.map { URL(fileURLWithPath: $0, isDirectory: true) }
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.accessory)
        buildMenuBar()
        let frame = NSScreen.main?.visibleFrame ?? NSRect(x: 0,y: 0,width: 1200,height: 800)
        let w: CGFloat = testFolder == nil ? min(1100, frame.width - 36) : 1100
        let h: CGFloat = testFolder == nil ? min(760, frame.height - 32) : 760
        board = NSWindow(contentRect: NSRect(x: 0, y: 0, width: w, height: h),
                         styleMask: [.titled, .closable, .resizable, .miniaturizable, .fullSizeContentView],
                         backing: .buffered, defer: false)
        board.title = "超级精灵"
        board.titleVisibility = .hidden
        board.titlebarAppearsTransparent = true
        board.appearance = NSAppearance(named: .aqua)
        board.backgroundColor = NSColor(calibratedRed: 0.97, green: 0.97, blue: 0.94, alpha: 1)
        board.minSize = NSSize(width: 780, height: 580)
        board.isReleasedWhenClosed = false
        board.delegate = self
        board.center()
        if testFolder == nil { board.setFrameAutosaveName("SuperPokemonConsole") }
        main = webView(board.contentView!, "index.html")
        let drag = TitleDrag(frame:NSRect(x: 90, y: h-26, width:w-100, height:26))
        drag.autoresizingMask = [.width,.minYMargin]
        board.contentView!.addSubview(drag)
        panel = NSPanel(contentRect: NSRect(x: frame.maxX-228, y: frame.minY+36,width:212,height:204),
                        styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        panel.backgroundColor = .clear
        panel.isOpaque = false
        panel.hasShadow = false
        panel.isReleasedWhenClosed = false
        panel.hidesOnDeactivate = false
        panel.isFloatingPanel = true
        panel.level = .floating
        panel.collectionBehavior = [.canJoinAllSpaces, .stationary, .fullScreenAuxiliary, .ignoresCycle]
        panel.animationBehavior = .none
        pet = webView(panel.contentView!, "pet.html")
        hit = PetHitArea(frame: panel.contentView!.bounds)
        hit.owner = self
        hit.autoresizingMask = [.width,.height]
        panel.contentView!.addSubview(hit)
        if testFolder == nil {
            item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
            let image = NSImage(contentsOf: webRoot.appendingPathComponent("pikatail-256.png"))
            image?.size = NSSize(width:18, height:18)
            item?.button?.image = image ?? NSImage(systemSymbolName:"bolt.fill",accessibilityDescription:"超级精灵")
            item?.button?.imagePosition = .imageLeading
            item?.button?.toolTip = "超级精灵"
            item?.menu = menu()
        }
        NotificationCenter.default.addObserver(self, selector: #selector(screensChanged),
            name: NSApplication.didChangeScreenParametersNotification, object: nil)
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            while let input = readLine() {
                guard let message = try? JSONSerialization.jsonObject(with: Data(input.utf8)) as? [String:Any] else { continue }
                DispatchQueue.main.async { self?.receive(message) }
            }
            DispatchQueue.main.async { NSApp.terminate(nil) }
        }
        if testFolder != nil {
            DispatchQueue.main.asyncAfter(deadline: .now()+55) { logFailure("界面测试超时"); exit(2) }
        }
    }

    func webView(_ parent: NSView, _ page: String) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.userContentController.add(self, name:"superPokemon")
        let view = ProjectView(frame: parent.bounds, configuration:config)
        if page == "index.html" {
            view.drop = { [weak self] paths in
                guard let self = self, !self.practicing else { return }
                self.send(["type":"projectDrop","paths":paths], to:self.main)
            }
            view.highlight = { [weak self] active in
                guard let self = self else { return }
                self.send(["type":"projectDrag","active":active], to:self.main)
            }
        }
        view.autoresizingMask = [.width, .height]
        view.navigationDelegate = self
        view.setValue(false, forKey:"drawsBackground")
        view.allowsBackForwardNavigationGestures = false
        parent.addSubview(view)
        view.loadFileURL(webRoot.appendingPathComponent(page), allowingReadAccessTo: webRoot)
        return view
    }
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        let url = action.request.url
        let allowed = url?.isFileURL == true && url?.deletingLastPathComponent().standardizedFileURL.path == webRoot.path &&
            ["index.html","pet.html"].contains(url?.lastPathComponent ?? "") && action.targetFrame?.isMainFrame == true
        decisionHandler(allowed ? .allow : .cancel)
    }
    func webView(_ view: WKWebView, didFinish navigation: WKNavigation!) {
        loaded.insert(ObjectIdentifier(view))
        if loaded.count == 2 { post(["action":"ready"]) }
    }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        if webView === main { endPractice(); endDiscovery() }
        loaded.remove(ObjectIdentifier(webView))
        webView.reload()
    }

    func send(_ message: [String:Any], to view: WKWebView) {
        view.callAsyncJavaScript("window.receive(message)", arguments: ["message":message], in: nil, in: .page) { result in
            if case .failure(let e) = result { logFailure("界面通信失败 \(e)") }
        }
    }
    func receive(_ message: [String:Any]) {
        // The transient OAuth address arrives only from the parent process.
        // Keep the URL, state and PKCE challenge out of both WebViews.
        if message["type"] as? String == "officialLogin" {
            if testFolder == nil, !practicing, let text = message["url"] as? String,
               let url = URL(string:text), url.scheme == "https", url.host == "auth.openai.com",
               url.path == "/oauth/authorize", url.user == nil, url.password == nil, url.port == nil {
                NSWorkspace.shared.open(url)
            }
            return
        }
        if message["type"] as? String == "toolTip" {
            if !practicing, let phase = message["phase"] as? String,
               ["", "waiting", "confirm", "installed", "verified", "response"].contains(phase) {
                send(["type":"toolTip","phase":phase],to:pet)
            }
            return
        }
        if message["type"] as? String == "practice" {
            let phase = message["phase"] as? String
            practicing = phase != nil
            item?.menu = menu()
            let tip = (message["tips"] as? Bool == true) ? (phase ?? "") : ""
            send(["type":"practice","phase":tip],to:pet)
            return
        }
        if let data = message["state"] as? [String:Any] {
            state = data
            let compact = data["compact"] as? Bool ?? false
            if first || compact != small {
                small = compact
                panel.setContentSize(compact ? NSSize(width: 166, height: 160) : NSSize(width: 212,height:204))
                if let pos = data["position"] as? [String:Double] {
                    panel.setFrameOrigin(NSPoint(x:pos["x"] ?? 0,y:pos["y"] ?? 0))
                }
                screensChanged()
            }
            let hidden = data["hidden"] as? Bool ?? false
            if hidden { panel.orderOut(nil) }
            else if !panel.isVisible { panel.orderFrontRegardless() }
            let open = data["open"] as? Double ?? 0
            if (first && (showAtStart || (data["spaces"] as? [Any])?.isEmpty == true || Date().timeIntervalSince1970*1000-open < 60000)) ||
                (!first && open > openTime) { showBoard() }
            openTime = open
            let n = data["unread"] as? Int ?? 0
            let quiet = (data["quiet"] as? Double ?? 0) > Date().timeIntervalSince1970*1000
            item?.button?.title = n > 0 && !quiet ? " \(min(n,99))" : ""
            item?.menu = menu()
            first = false
            let fields = ["mood","skin","quiet","unread","nickname","reduced","compact","now","counts","hidden","practiceTips","toolTips","taskTips"]
            var reduced = data.filter { fields.contains($0.key) }
            let bubble = data["bubble"] as? [String:Any]
            reduced["touchText"] = bubble?["touch"] as? String
            reduced["hoverText"] = bubble?["hover"] as? String
            reduced["tipPose"] = bubble?["pose"] as? String
            // The pet receives only flags and aggregate counts. No job, path,
            // account, note or approval payload crosses this boundary.
            let taskTips = data["taskTips"] as? Bool ?? true
            reduced["hasProject"] = (data["spaces"] as? [Any])?.isEmpty == false
            if let e = (data["events"] as? [[String:Any]])?.first(where: {
                ($0["seen"] as? Int) == 0 && (taskTips || !($0["job"] is Int) || $0["kind"] as? String == "attention")
            }) {
                var latest = e.filter { ["id","kind","created"].contains($0.key) }
                if let progress = data["progressNotice"] as? [String:Any],
                   let id = e["id"] as? Int, progress["id"] as? Int == id {
                    latest["progress"] = progress.filter { ["scene","count","show"].contains($0.key) }
                }
                if let id = e["id"] as? Int, id == bubble?["id"] as? Int {
                    latest["text"] = bubble?["text"] as? String
                }
                if let job = e["job"] as? Int, e["kind"] as? String == "success",
                   (data["notes"] as? [[String:Any]])?.contains(where: {
                       $0["job"] as? Int == job && $0["status"] as? String == "pending" && $0["kind"] as? String == "knowledge"
                   }) == true {
                    latest["hasCandidate"] = true
                }
                reduced["latest"] = latest
            }
            send(["type":"state","state":reduced], to:pet)
        } else if (message["type"] as? String) == "skin" { send(message, to:pet) }
        send(message, to:main)
        if testFolder != nil && !testing && !first {
            testing = true
            DispatchQueue.main.asyncAfter(deadline:.now()+0.65) { self.runTests() }
        }
    }

    func userContentController(_ controller: WKUserContentController, didReceive msg: WKScriptMessage) {
        guard msg.frameInfo.isMainFrame, let req = msg.body as? [String:Any],
              let action = req["action"] as? String else { return }
        let data = req["data"] as? [String:Any] ?? [:]
        if msg.webView === pet {
            if action == "bubble" {
                hit.bubble = data["on"] as? Bool ?? false
                hit.bubbleTip = data["tip"] as? Bool ?? false
                toolBubble = data["tool"] as? Bool ?? false
                progressBubble = nil
                if let id = data["progress"] as? Int,
                   let notice = state["progressNotice"] as? [String:Any],
                   notice["id"] as? Int == id, notice["show"] as? Bool == true {
                    progressBubble = id
                    post(["action":"progressNotified","data":["id":id]])
                }
            }
            return
        }
        guard msg.webView === main else { return }
        let id = req["id"] as? String ?? ""
        func answer(_ value: Any = NSNull()) { self.send(["type":"reply","id":id,"value":value], to:self.main) }
        guard JSONSerialization.isValidJSONObject(req) else {
            send(["type":"reply","id":id,"error":"请检查输入格式。"],to:main)
            return
        }
        if practicing && ["choose","saveProgressReport","vault","showConfig","toolStart","officialPage"].contains(action) { answer(); return }
        switch action {
        case "officialPage":
            let pages = ["signup":"https://chatgpt.com/", "pricing":"https://developers.openai.com/codex/pricing/",
                         "regions":"https://help.openai.com/en/articles/7947663-chatgpt-and-openai-api-supported-countries-and-territories",
                         "keys":"https://platform.openai.com/api-keys"]
            if testFolder == nil, let page = pages[data["page"] as? String ?? ""], let url = URL(string:page) {
                NSWorkspace.shared.open(url)
            }
            answer()
        case "toolStart" where data["action"] as? String == "key":
            guard data["instance"] as? String == "codex:managed", data["confirm"] as? Bool == true else { answer(); return }
            let alert = NSAlert()
            alert.messageText = "连接 OpenAI API"
            alert.informativeText = "只输入 OpenAI API Key。密钥将通过私有管道交给托管的 Codex，保存在系统钥匙串。模型调用按 API 用量计费。"
            let field = NSSecureTextField(frame:NSRect(x:0,y:0,width:326,height:28))
            field.placeholderString = "OpenAI API Key"
            alert.accessoryView = field
            alert.window.initialFirstResponder = field
            alert.addButton(withTitle:"交给 Codex 保存")
            alert.addButton(withTitle:"取消")
            alert.beginSheetModal(for:board) { response in
                defer { field.stringValue = "" }
                guard response == .alertFirstButtonReturn else { answer(); return }
                var input = data
                input["key"] = field.stringValue
                post(["action":"toolStart","id":id,"data":input])
            }
        case "projectDropTarget":
            (main as? ProjectView)?.acceptsProjects = !practicing && data["on"] as? Bool == true
            answer()
        case "testProjectDrop":
            if testFolder != nil, let paths = data["paths"] as? [String] {
                let board = NSPasteboard.withUniqueName()
                defer { board.releaseGlobally() }
                board.writeObjects(paths.map { NSURL(fileURLWithPath:$0, isDirectory:true) })
                answer((main as? ProjectView)?.takeProjects(board) == true)
            }
        case "saveProgressReport":
            guard let text = data["text"] as? String, !text.isEmpty, text.utf8.count <= 2_000_000,
                  data["confirmed"] as? Bool == true else { answer(false); return }
            if let folder = testFolder {
                answer(saveLocalReport(text, to: folder.appendingPathComponent("progress-test.md")))
                return
            }
            let picker = NSSavePanel()
            picker.nameFieldStringValue = "工作报告.md"
            picker.allowedContentTypes = [UTType(filenameExtension:"md") ?? .plainText]
            picker.canCreateDirectories = true
            picker.message = "请选择本机的新文件名。不会覆盖已有文件。"
            picker.beginSheetModal(for: board) { result in
                guard result == .OK, let file = picker.url else { answer(); return }
                answer(saveLocalReport(text, to: file))
            }
        case "choose":
            let picker = NSOpenPanel()
            picker.canChooseFiles = data["images"] as? Bool == true
            if picker.canChooseFiles { picker.allowedContentTypes = [.png, .gif, .folder] }
            picker.canChooseDirectories = true
            picker.allowsMultipleSelection = !picker.canChooseFiles && data["multiple"] as? Bool == true
            picker.prompt = "选择"
            picker.beginSheetModal(for: board) { result in
                if result == .OK && picker.allowsMultipleSelection { answer(picker.urls.prefix(101).map { $0.path }) }
                else if result == .OK, let path = picker.url?.path { answer(path) } else { answer() }
            }
        case "vault": openVault(); answer()
        case "showConfig":
            if let path = state["configPath"] as? String { NSWorkspace.shared.activateFileViewerSelecting([URL(fileURLWithPath:path)]) }
            answer()
        case "copy":
            guard let text = data["text"] as? String else { answer(false); return }
            // UI tests use a private pasteboard. Never read, replace or
            // restore the user's clipboard while exercising this action.
            let paste = testFolder == nil ? NSPasteboard.general : NSPasteboard.withUniqueName()
            paste.clearContents()
            let ok = paste.setString(text, forType:.string)
            if testFolder != nil {
                let matches = ok && paste.string(forType:.string) == text
                paste.releaseGlobally()
                answer(matches)
            } else { answer(ok) }
        case "capture":
            if testFolder != nil { capture(data["name"] as? String ?? "", id) }
        case "testPet":
            if testFolder != nil {
                switch data["gesture"] as? String {
                case "hover": hover(true)
                case "touch": touch(open:false)
                case "open" where hit.bubble: touch(open:true)
                default: answer(false); return
                }
                answer(true)
            }
        case "testDelay":
            // WebKit may throttle JS timers when a test window is occluded.
            if testFolder != nil {
                let ms = min(1500, max(0, data["ms"] as? Int ?? 0))
                DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(ms)) { answer() }
            }
        case "testWebHit":
            // DOM clicks alone bypass the title-bar drag view and window controls.
            if testFolder != nil, let x = data["x"] as? Double, let y = data["y"] as? Double,
               let frame = board.contentView?.superview {
                let point = NSPoint(x: x, y: main.bounds.height - y)
                let hit = frame.hitTest(point)
                answer(hit === main || hit?.isDescendant(of: main) == true)
            }
        case "testSize":
            if testFolder != nil {
                let compact = data["compact"] as? Bool ?? false
                board.setContentSize(compact ? NSSize(width:780,height:580) : NSSize(width:1100,height:760))
                board.center()
                answer()
            }
        case "testReopen":
            if testFolder != nil {
                closeBoard()
                showBoard()
                answer(board.isVisible)
            }
        case "testDone":
            if testFolder != nil {
                if let error = data["error"] as? String { logFailure(error); exit(3) }
                if let ms = data["journeyMs"] as? Int, ms >= 0 {
                    FileHandle.standardError.write(Data("自动化点击到首次预览 \(ms) ms\n".utf8))
                }
                exit(0)
            }
        default: post(req)
        }
    }
    @objc func screensChanged() {
        let rect = panel.frame
        let screen = NSScreen.screens.max(by: { screenArea($0,rect) < screenArea($1,rect) }) ?? NSScreen.main
        guard let bounds = screen?.visibleFrame else { return }
        panel.setFrameOrigin(NSPoint(x:min(max(rect.minX,bounds.minX),bounds.maxX-rect.width),
                                     y:min(max(rect.minY,bounds.minY),bounds.maxY-rect.height)))
    }
    func screenArea(_ s: NSScreen, _ r: NSRect) -> CGFloat {
        let i = s.visibleFrame.intersection(r)
        return i.isNull ? 0 : i.width*i.height
    }
    func placeAfterDrag() {
        screensChanged()
        post(["action":"position","data":["x":panel.frame.minX, "y":panel.frame.minY]])
    }
    func hover(_ on: Bool) { send(["type":"hover", "on":on], to:pet) }
    func touch(open: Bool) {
        if open { showBoard(); send(["type":"latest","tip":hit.bubbleTip,"tool":toolBubble,"progress":progressBubble ?? 0],to:main) }
        else { send(["type":"touch"], to:pet) }
    }
    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        if board != nil { showBoard() }
        return true
    }
    @objc func showBoard() {
        if board.isMiniaturized { board.deminiaturize(nil) }
        NSApp.activate(ignoringOtherApps:true)
        board.makeKeyAndOrderFront(nil)
        board.makeFirstResponder(main)
    }
    @objc func openVault() {
        guard !practicing else { return }
        if let path = state["vault"] as? String { NSWorkspace.shared.open(URL(fileURLWithPath:path, isDirectory:true)) }
    }
    @objc func hidePet() { post(["action":"hidden","data":["on":!(state["hidden"] as? Bool ?? false)]]) }
    @objc func pauseQueue() { post(["action":"paused","data":["on":!(state["paused"] as? Bool ?? false)]]) }
    func isQuiet() -> Bool { (state["quiet"] as? Double ?? 0) > Date().timeIntervalSince1970*1000 }
    @objc func quietMode() { post(["action":"quiet","data":["on":!isQuiet()]]) }
    @objc func quit() { post(["action":"quit"]) }
    @objc func closeBoard() { board.performClose(nil) }
    func endPractice() {
        // A close immediately after starting can race the first reply.
        post(["action":"practice","data":["action":"exit"]])
    }
    func endDiscovery() {
        (main as? ProjectView)?.acceptsProjects = false
        post(["action":"discoveryClose","data":[:]])
    }
    func windowWillClose(_ notification: Notification) {
        if let window = notification.object as? NSWindow, window === board {
            endPractice()
            endDiscovery()
            send(["type":"boardClosed"], to:main)
        }
    }
    func menu() -> NSMenu {
        let m = NSMenu()
        func add(_ text: String, _ action: Selector) {
            let row = NSMenuItem(title:text,action:action,keyEquivalent:"")
            row.target = self
            m.addItem(row)
        }
        add("打开超级精灵工作台", #selector(showBoard))
        if !practicing { add("打开记忆库", #selector(openVault)) }
        m.addItem(.separator())
        add((state["hidden"] as? Bool ?? false) ? "显示桌宠" : "隐藏桌宠", #selector(hidePet))
        add(isQuiet() ? "恢复提醒" : "免打扰 1 小时", #selector(quietMode))
        if !practicing { add((state["paused"] as? Bool ?? false) ? "恢复分发" : "暂停分发", #selector(pauseQueue)) }
        m.addItem(.separator())
        add("退出超级精灵与后台", #selector(quit))
        return m
    }
    func buildMenuBar() {
        let top = NSMenu()
        let app = NSMenu()
        let appItem = NSMenuItem()
        top.addItem(appItem)
        appItem.submenu = app
        app.addItem(withTitle:"关闭工作台", action:#selector(closeBoard), keyEquivalent:"w").target = self
        app.addItem(withTitle:"退出超级精灵与后台", action:#selector(quit), keyEquivalent:"q").target = self
        let edit = NSMenu(title:"编辑")
        let editItem = NSMenuItem()
        top.addItem(editItem)
        editItem.submenu = edit
        for (title, action, key) in [("撤销","undo:","z"),("重做","redo:","Z"),("剪切","cut:","x"),
                                     ("复制","copy:","c"),("粘贴","paste:","v"),("全选","selectAll:","a")] {
            edit.addItem(withTitle:title,action:Selector(action),keyEquivalent:key)
        }
        NSApp.mainMenu = top
    }
    func runTests() {
        do {
            let path = webRoot.deletingLastPathComponent().appendingPathComponent("scripts/ui-suite.js")
            let script = try String(contentsOf:path,encoding:.utf8)
            main.evaluateJavaScript(script) { _,err in
                if let err = err { logFailure("界面测试加载失败 \(err)"); exit(3) }
            }
        } catch { logFailure(error.localizedDescription); exit(3) }
    }
    func capture(_ name: String, _ id: String) {
        guard let dir = testFolder, name.range(of:"^[a-z0-9-]+$",options:.regularExpression) != nil else { return }
        let view: WKWebView = name.hasPrefix("pet-") ? pet : main
        let config = WKSnapshotConfiguration()
        config.snapshotWidth = NSNumber(value:Double(view.frame.width)/(name.hasPrefix("pet-") ? 1 : (view.window?.backingScaleFactor ?? 1)))
        if name.hasPrefix("pet-") {
            pet.evaluateJavaScript("""
            (()=>{const b=document.getElementById('bubble'),s=b.firstElementChild;return {bubble:b.className,text:b.textContent,clipped:s.scrollHeight>s.clientHeight+1 || s.scrollWidth>s.clientWidth+1,opacity:getComputedStyle(b).opacity,rect:b.getBoundingClientRect().toJSON(),pose:document.querySelector('.sprite').dataset.mood}})()
            """) { result, _ in
                if let result = result, let data = try? JSONSerialization.data(withJSONObject:result) {
                    try? data.write(to:dir.appendingPathComponent(name+".json"))
                }
            }
        }
        view.takeSnapshot(with:config) { image, error in
            guard let tif = image?.tiffRepresentation, let png = NSBitmapImageRep(data:tif)?.representation(using:.png,properties:[:]) else {
                logFailure("无法保存界面快照 \(String(describing:error))"); exit(4)
            }
            do { try png.write(to:dir.appendingPathComponent(name+".png")) }
            catch { logFailure(error.localizedDescription); exit(4) }
            self.send(["type":"reply","id":id,"value":true],to:self.main)
        }
    }
}

let args = CommandLine.arguments
if args.count >= 3 && args[1] == "--bridge" {
    let testDir = args.firstIndex(of:"--test").flatMap { $0+1 < args.count ? args[$0+1] : nil }
    let app = NSApplication.shared
    let delegate = SuperPokemon(args[2],args.contains("--show"),testDir)
    app.delegate = delegate
    app.run()
} else {
    // Launch only the binary sealed with this app. A damaged installation must
    // never fall back to a user's Node, login shell or third-party application.
    let checkOnly = args.contains("--check-runtime")
    func failure(_ message: String) -> Never {
        logFailure(message)
        if !checkOnly {
            let app = NSApplication.shared
            app.activate(ignoringOtherApps:true)
            let alert = NSAlert()
            alert.messageText = "超级精灵未能启动"
            alert.informativeText = message
            alert.runModal()
        }
        exit(1)
    }
    let damaged = "应用文件缺失或损坏。请重新解压完整的超级精灵应用，无需另装开发工具。"
    guard let resources = Bundle.main.resourceURL,
          let executable = Bundle.main.executableURL,
          let expected = Bundle.main.object(forInfoDictionaryKey:"SPMRuntimeSHA256") as? String,
          let version = Bundle.main.object(forInfoDictionaryKey:"SPMRuntimeVersion") as? String else { failure(damaged) }
    let runtime = executable.deletingLastPathComponent().appendingPathComponent("spm-runtime")
    let cli = resources.appendingPathComponent("bin/super-pokemon.mjs")
    let fm = FileManager.default
    guard fm.isExecutableFile(atPath:runtime.path), fm.isReadableFile(atPath:cli.path),
          (try? runtime.resourceValues(forKeys:[.isSymbolicLinkKey]).isSymbolicLink) == false,
          let bytes = try? Data(contentsOf:runtime,options:.mappedIfSafe),
          SHA256.hash(data:bytes).map({String(format:"%02x",$0)}).joined() == expected
          else { failure(damaged) }
    var env = ProcessInfo.processInfo.environment
    for key in env.keys where key.hasPrefix("NODE_") || key.hasPrefix("DYLD_") || key == "ELECTRON_RUN_AS_NODE" {
        env.removeValue(forKey:key)
    }
    let task = Process()
    task.executableURL = runtime
    task.environment = env
    task.standardInput = FileHandle.nullDevice
    task.currentDirectoryURL = fm.homeDirectoryForCurrentUser
    if checkOnly {
        task.arguments = ["-e", """
        const db = new (require('node:sqlite').DatabaseSync)(':memory:')
        const sql = db.prepare('SELECT sqlite_version() AS version').get().version
        db.close()
        if (!sql || process.versions.node !== process.argv[1]) process.exit(1)
        console.log(JSON.stringify({node:process.versions.node,sqlite:sql,arch:process.arch}))
        """, version]
    } else {
        task.arguments = [cli.path, args.contains("--demo") ? "demo" : "start", "--show"]
        task.standardOutput = FileHandle.nullDevice
    }
    do {
        try task.run()
        if checkOnly {
            task.waitUntilExit()
            if task.terminationStatus != 0 { failure(damaged) }
        }
    } catch { failure(damaged) }
}
