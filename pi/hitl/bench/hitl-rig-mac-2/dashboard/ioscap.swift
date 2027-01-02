// Live view of the bench iPhones' screens over USB, for the bench dashboard. Uses the
// CoreMediaIO screen-capture devices QuickTime uses (each iPhone's screen shows up as a
// muxed AVCaptureDevice once kCMIOHardwarePropertyAllowScreenCaptureDevices is set), so
// nothing is installed on the phones. Built locally with Xcode's swiftc, like kiosk.swift:
//
//   swiftc -O -o ~/.local/bin/hitl-ioscap ~/.config/nix-darwin/dashboard/ioscap.swift
//
// Rebuilding changes the binary's code hash, so macOS asks for Camera access again.
// It must run in the GUI login session (the screens don't appear over plain ssh) and needs
// Camera access (TCC): the first run asks on the Mac's display; until someone clicks Allow
// no frames flow and the dashboard keeps showing screenshots.
//
//   hitl-ioscap [--fps 10] [--height 800] [--quality 0.6] --phone NAME=STILL.png ...
//
// Which capture device is which phone: the capture device's uniqueID is a random UUID, not
// the UDID, and both phones are named "iPhone". So a device is matched to a phone by
//   1. its name, if a phone is renamed to its component name (e.g. "iphone-15");
//   2. its frame size, if exactly one phone's latest screenshot (STILL.png, refreshed by the
//      dashboard) has that size;
//   3. otherwise what is on screen: an 8x16 thumbnail compared with each STILL.png.
// No identifiers are printed. Output on stdout, one record per frame (at most --fps a second):
//   "F <name> <jpeg bytes> <max channel 0-255 of a 8x16 thumbnail>\n" <jpeg>
// and status lines "S <text>\n". Exits 6 if Camera access is denied.
import AVFoundation
import CoreImage
import CoreMediaIO
import Foundation

var fps = 10.0, height = 800.0, quality = 0.6
var stills: [(name: String, path: String)] = []
var argv = CommandLine.arguments.dropFirst().makeIterator()
while let a = argv.next() {
    let v = argv.next() ?? ""
    switch a {
    case "--fps": fps = Double(v) ?? fps
    case "--height": height = Double(v) ?? height
    case "--quality": quality = Double(v) ?? quality
    case "--phone":
        let p = v.split(separator: "=", maxSplits: 1).map(String.init)
        if p.count == 2 { stills.append((p[0], p[1])) }
    default: FileHandle.standardError.write("unknown argument \(a)\n".data(using: .utf8)!); exit(64)
    }
}
signal(SIGPIPE, SIG_IGN)

// macOS attributes a child's Camera access to the process that launched it (here the
// dashboard's python, i.e. every python script). Re-spawn ourselves "disclaimed" so the
// Camera permission is asked for, and granted to, hitl-ioscap alone.
if getenv("HITL_IOSCAP_DISCLAIMED") == nil,
   let sym = dlsym(UnsafeMutableRawPointer(bitPattern: -2), "responsibility_spawnattrs_setdisclaim") {
    typealias Disclaim = @convention(c) (UnsafeMutablePointer<posix_spawnattr_t?>, Int32) -> Int32
    var attr: posix_spawnattr_t?
    posix_spawnattr_init(&attr)
    _ = unsafeBitCast(sym, to: Disclaim.self)(&attr, 1)
    setenv("HITL_IOSCAP_DISCLAIMED", "1", 1)
    var pid: pid_t = 0
    let path = Bundle.main.executablePath ?? CommandLine.arguments[0]
    let cargs = CommandLine.arguments.map { strdup($0) } + [nil]
    if posix_spawn(&pid, path, nil, &attr, cargs, environ) == 0 {
        // Pass termination on to the child; exit with its status.
        for s in [SIGTERM, SIGINT, SIGHUP] {
            signal(s, SIG_IGN)
            let src = DispatchSource.makeSignalSource(signal: s)
            src.setEventHandler { kill(pid, s) }
            src.resume()
            _ = Unmanaged.passRetained(src as AnyObject)
        }
        DispatchQueue.global().async {
            var st: Int32 = 0
            waitpid(pid, &st, 0)
            exit((st & 0x7f) == 0 ? (st >> 8) & 0xff : 1)
        }
        dispatchMain()
    }
}
// Disclaimed child: quit when the launcher is gone (e.g. killed by the dashboard).
let launcher = getppid()
DispatchQueue.global().async { while getppid() == launcher { sleep(2) }; exit(0) }
let outLock = NSLock()
func emit(_ d: Data) {
    outLock.lock(); defer { outLock.unlock() }
    d.withUnsafeBytes { (b: UnsafeRawBufferPointer) in
        var off = 0
        while off < b.count {
            let n = write(1, b.baseAddress! + off, b.count - off)
            if n <= 0 { if errno == EINTR { continue }; exit(0) }  // dashboard gone
            off += n
        }
    }
}
func status(_ s: String) { emit(Data("S \(s)\n".utf8)); FileHandle.standardError.write("ioscap: \(s)\n".data(using: .utf8)!) }
func simple(_ s: String) -> String { s.lowercased().filter { $0.isLetter || $0.isNumber } }

let ctx = CIContext(options: [.cacheIntermediates: false])
let srgb = CGColorSpace(name: CGColorSpace.sRGB)!

/// 8x16 RGBA thumbnail of an image (whole frame squeezed).
func thumb(_ img: CIImage) -> [UInt8] {
    let t = img.transformed(by: CGAffineTransform(scaleX: 8 / img.extent.width, y: 16 / img.extent.height))
        .transformed(by: CGAffineTransform(translationX: -img.extent.minX, y: -img.extent.minY))
    var px = [UInt8](repeating: 0, count: 8 * 16 * 4)
    ctx.render(t, toBitmap: &px, rowBytes: 8 * 4, bounds: CGRect(x: 0, y: 0, width: 8, height: 16),
               format: .RGBA8, colorSpace: srgb)
    return px
}
func distance(_ a: [UInt8], _ b: [UInt8]) -> Double {
    var s = 0
    for i in 0..<a.count where i % 4 != 3 { s += abs(Int(a[i]) - Int(b[i])) }
    return Double(s) / Double(a.count / 4 * 3)
}

// Camera access: ask once (a prompt on the Mac's display), then wait for the answer.
switch AVCaptureDevice.authorizationStatus(for: .video) {
case .authorized: break
case .notDetermined:
    status("camera-pending")
    let sem = DispatchSemaphore(value: 0)
    var ok = false
    AVCaptureDevice.requestAccess(for: .video) { ok = $0; sem.signal() }
    while sem.wait(timeout: .now() + 0.2) == .timedOut { RunLoop.main.run(until: Date().addingTimeInterval(0.2)) }
    if !ok { status("camera-denied"); exit(6) }
default: status("camera-denied"); exit(6)
}
status("camera-ok")

var prop = CMIOObjectPropertyAddress(
    mSelector: CMIOObjectPropertySelector(kCMIOHardwarePropertyAllowScreenCaptureDevices),
    mScope: CMIOObjectPropertyScope(kCMIOObjectPropertyScopeGlobal),
    mElement: CMIOObjectPropertyElement(kCMIOObjectPropertyElementMain))
var allow: UInt32 = 1
CMIOObjectSetPropertyData(CMIOObjectID(kCMIOObjectSystemObject), &prop, 0, nil, UInt32(MemoryLayout<UInt32>.size), &allow)

final class Screen: NSObject, AVCaptureVideoDataOutputSampleBufferDelegate {
    let device: AVCaptureDevice
    let session = AVCaptureSession()
    let lock = NSLock()
    var name: String?          // phone it was matched to
    var size = CGSize.zero     // capture frame size
    var lastThumb: [UInt8] = []
    var latest: CVPixelBuffer?  // newest captured frame, not yet encoded
    let tick = DispatchSource.makeTimerSource(queue: DispatchQueue(label: "encode"))

    init(_ d: AVCaptureDevice) { device = d }

    func start() -> Bool {
        guard let input = try? AVCaptureDeviceInput(device: device), session.canAddInput(input) else { return false }
        session.addInput(input)
        let out = AVCaptureVideoDataOutput()
        out.alwaysDiscardsLateVideoFrames = true
        out.videoSettings = [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA]
        out.setSampleBufferDelegate(self, queue: DispatchQueue(label: "screen"))
        guard session.canAddOutput(out) else { return false }
        session.addOutput(out)
        session.startRunning()
        // Every 1/fps, encode the newest frame if there is a new one (so the end of a burst
        // of changes is never dropped).
        tick.schedule(deadline: .now(), repeating: 1.0 / fps)
        tick.setEventHandler { [weak self] in self?.encode() }
        tick.resume()
        return true
    }

    func stop() { tick.cancel(); session.stopRunning() }

    func captureOutput(_ o: AVCaptureOutput, didOutput sb: CMSampleBuffer, from c: AVCaptureConnection) {
        guard let pb = CMSampleBufferGetImageBuffer(sb) else { return }
        lock.lock(); latest = pb; lock.unlock()
    }

    func encode() {
        lock.lock(); let pb = latest; latest = nil; lock.unlock()
        guard let pb else { return }
        autoreleasepool {
            let img = CIImage(cvPixelBuffer: pb)
            let th = thumb(img)
            lock.lock(); size = img.extent.size; lastThumb = th; let nm = name; lock.unlock()
            guard let nm else { return }
            let k = min(1.0, height / img.extent.height)
            guard let jpg = ctx.jpegRepresentation(
                of: img.transformed(by: CGAffineTransform(scaleX: k, y: k)), colorSpace: srgb,
                options: [CIImageRepresentationOption(rawValue: kCGImageDestinationLossyCompressionQuality as String): quality])
            else { return }
            var mx = 0
            for i in 0..<th.count where i % 4 != 3 { mx = max(mx, Int(th[i])) }
            emit(Data("F \(nm) \(jpg.count) \(mx)\n".utf8) + jpg)
        }
    }
}

var screens: [String: Screen] = [:]  // by capture uniqueID

func rescan() {
    let types: [AVCaptureDevice.DeviceType]
    if #available(macOS 14.0, *) { types = [.external] } else { types = [.externalUnknown] }
    let devs = AVCaptureDevice.DiscoverySession(deviceTypes: types, mediaType: .muxed, position: .unspecified).devices
        .filter { $0.modelID == "iOS Device" }
    let ids = Set(devs.map(\.uniqueID))
    for (id, s) in screens where !ids.contains(id) || !s.device.isConnected {
        s.stop(); screens[id] = nil
        status("screen gone\(s.name.map { " (\($0))" } ?? "")")
    }
    for d in devs where screens[d.uniqueID] == nil {
        let s = Screen(d)
        if s.start() { screens[d.uniqueID] = s; status("screen found, \(screens.count) capturing") }
    }
    match()
}

func match() {
    let taken = Set(screens.values.compactMap { s -> String? in s.lock.lock(); defer { s.lock.unlock() }; return s.name })
    var free = stills.filter { !taken.contains($0.name) }
    for s in screens.values {
        s.lock.lock(); let (nm, size, th) = (s.name, s.size, s.lastThumb); s.lock.unlock()
        guard nm == nil, size != .zero, !free.isEmpty else { continue }
        var pick: String?, how = ""
        if let p = free.first(where: { simple($0.name) == simple(s.device.localizedName) }) {
            pick = p.name; how = "name"
        } else {
            var bySize: [String] = [], dist: [(String, Double)] = []
            for p in free {
                guard let img = CIImage(contentsOf: URL(fileURLWithPath: p.path)) else { continue }
                let e = img.extent.size
                if (e.width == size.width && e.height == size.height) || (e.width == size.height && e.height == size.width) {
                    bySize.append(p.name)
                }
                dist.append((p.name, distance(th, thumb(img))))
            }
            dist.sort { $0.1 < $1.1 }
            if bySize.count == 1 {
                pick = bySize[0]; how = "size"
            } else if let best = dist.first, best.1 < 30, dist.count == 1 || dist[1].1 > best.1 * 1.6 + 6 {
                pick = best.0; how = "content"
            }
        }
        if let pick {
            s.lock.lock(); s.name = pick; s.lock.unlock()
            free.removeAll { $0.name == pick }
            status("matched \(pick) by \(how) (\(Int(size.width))x\(Int(size.height)))")
        }
    }
}

NotificationCenter.default.addObserver(forName: AVCaptureDevice.wasConnectedNotification, object: nil, queue: .main) { _ in rescan() }
NotificationCenter.default.addObserver(forName: AVCaptureDevice.wasDisconnectedNotification, object: nil, queue: .main) { _ in rescan() }
// Screens show up asynchronously after the property is set; also keep retrying matches.
Timer.scheduledTimer(withTimeInterval: 3, repeats: true) { _ in rescan() }
DispatchQueue.main.async { rescan() }
RunLoop.main.run()
