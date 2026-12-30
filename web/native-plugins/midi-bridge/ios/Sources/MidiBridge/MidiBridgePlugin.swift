import Capacitor
import CoreMIDI
import Foundation

private func mlog(_ s: String) {
    print("[midi-bridge] \(s)")
}

/// CoreMIDI for the iOS app: WKWebView has no Web MIDI.
///
/// Deliberately thin. It lists endpoints, forwards raw packets and sends bytes;
/// `src/midi/nativeMidi.ts` splits packets into messages and presents the result
/// as a MIDIAccess, so everything above midi/manager.ts is shared with the browser.
///
/// Events: `ports` ({ inputs, outputs: [{ id, name }] }) on every setup change, and
/// `packets` ({ packets: [{ id, data: [UInt8], age: ms since it arrived }] }).
@objc(MidiBridge)
public class MidiBridge: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "MidiBridge"
    public let jsName = "MidiBridge"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "start", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "send", returnType: CAPPluginReturnPromise)
    ]

    private struct Pending {
        let id: String
        let data: [UInt8]
        let at: UInt64
    }

    // Main thread only.
    private var client = MIDIClientRef()
    private var inPort = MIDIPortRef()
    private var outPort = MIDIPortRef()
    private var connected = Set<MIDIEndpointRef>()

    // Shared with CoreMIDI's receive thread.
    private let lock = NSLock()
    private var pending: [Pending] = []
    private var flushQueued = false

    private static let msPerTick: Double = {
        var tb = mach_timebase_info_data_t()
        mach_timebase_info(&tb)
        return Double(tb.numer) / Double(tb.denom) / 1e6
    }()

    /// Open CoreMIDI (once) and return the current ports.
    @objc func start(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            if self.client == 0, let err = self.open() {
                call.reject(err)
                return
            }
            self.connectSources()
            call.resolve(self.ports())
        }
    }

    @objc func send(_ call: CAPPluginCall) {
        guard let id = call.getString("id"), let raw = call.getArray("data") as? [Int], !raw.isEmpty else {
            call.reject("id and data are required")
            return
        }
        let bytes = raw.map { UInt8(truncatingIfNeeded: $0) }
        DispatchQueue.main.async {
            guard let dest = Self.destinations().first(where: { Self.id($0) == id }) else {
                call.reject("MIDI output not connected")
                return
            }
            let size = MemoryLayout<MIDIPacketList>.size + bytes.count
            let buf = UnsafeMutableRawPointer.allocate(
                byteCount: size, alignment: MemoryLayout<MIDIPacketList>.alignment)
            defer { buf.deallocate() }
            let list = buf.assumingMemoryBound(to: MIDIPacketList.self)
            MIDIPacketListAdd(list, size, MIDIPacketListInit(list), 0, bytes.count, bytes)
            guard list.pointee.numPackets == 1 else {
                call.reject("MIDI message too long")
                return
            }
            let status = MIDISend(self.outPort, dest, list)
            if status == noErr { call.resolve() } else { call.reject("MIDISend failed (\(status))") }
        }
    }

    /// Returns an error message, or nil once the client and both ports exist.
    private func open() -> String? {
        var status = MIDIClientCreateWithBlock("Splanc" as CFString, &client) { [weak self] note in
            guard note.pointee.messageID == .msgSetupChanged else { return }
            DispatchQueue.main.async {
                guard let self = self else { return }
                self.connectSources()
                self.notifyListeners("ports", data: self.ports())
            }
        }
        if status == noErr {
            status = MIDIInputPortCreateWithBlock(client, "Splanc in" as CFString, &inPort) { [weak self] list, ref in
                self?.receive(list, from: MIDIEndpointRef(UInt(bitPattern: ref)))
            }
        }
        if status == noErr {
            status = MIDIOutputPortCreate(client, "Splanc out" as CFString, &outPort)
        }
        guard status != noErr else { return nil }
        mlog("open failed: \(status)")
        if client != 0 { MIDIClientDispose(client) }
        client = 0
        return "CoreMIDI unavailable (\(status))"
    }

    private func connectSources() {
        let now = Set(Self.sources())
        for gone in connected.subtracting(now) { MIDIPortDisconnectSource(inPort, gone) }
        connected.formIntersection(now)
        for src in now.subtracting(connected) {
            // The endpoint itself is the refCon, so receive() knows the source.
            let status = MIDIPortConnectSource(inPort, src, UnsafeMutableRawPointer(bitPattern: UInt(src)))
            if status == noErr { connected.insert(src) }
            mlog("source \(Self.name(src)): \(status == noErr ? "connected" : "error \(status)")")
        }
    }

    /// CoreMIDI's realtime thread. Packets are batched into one bridge event per
    /// main-queue turn: a fast fader sweep would otherwise flood the web view.
    private func receive(_ list: UnsafePointer<MIDIPacketList>, from src: MIDIEndpointRef) {
        let id = Self.id(src)
        var fresh: [Pending] = []
        for packet in list.unsafeSequence() {
            let bytes = [UInt8](packet.sequence())
            // Clock and active sensing arrive constantly and nothing uses them.
            if bytes.allSatisfy({ $0 >= 0xF8 }) { continue }
            let stamp = packet.pointee.timeStamp
            fresh.append(Pending(id: id, data: bytes, at: stamp == 0 ? mach_absolute_time() : stamp))
        }
        if fresh.isEmpty { return }
        lock.lock()
        pending.append(contentsOf: fresh)
        let queue = !flushQueued
        flushQueued = true
        lock.unlock()
        if queue { DispatchQueue.main.async { [weak self] in self?.flush() } }
    }

    private func flush() {
        lock.lock()
        let batch = pending
        pending.removeAll()
        flushQueued = false
        lock.unlock()
        let now = mach_absolute_time()
        notifyListeners("packets", data: ["packets": batch.map { p -> [String: Any] in
            let age = now > p.at ? Double(now - p.at) * Self.msPerTick : 0
            return ["id": p.id, "data": p.data.map { Int($0) }, "age": age]
        }])
    }

    private func ports() -> [String: Any] {
        func describe(_ e: MIDIEndpointRef) -> [String: Any] { ["id": Self.id(e), "name": Self.name(e)] }
        return ["inputs": Self.sources().map(describe), "outputs": Self.destinations().map(describe)]
    }

    private static func sources() -> [MIDIEndpointRef] {
        (0..<MIDIGetNumberOfSources()).map(MIDIGetSource).filter(online)
    }

    private static func destinations() -> [MIDIEndpointRef] {
        (0..<MIDIGetNumberOfDestinations()).map(MIDIGetDestination).filter(online)
    }

    private static func online(_ e: MIDIEndpointRef) -> Bool {
        var offline: Int32 = 0
        MIDIObjectGetIntegerProperty(e, kMIDIPropertyOffline, &offline)
        return e != 0 && offline == 0
    }

    private static func id(_ e: MIDIEndpointRef) -> String {
        var uid: Int32 = 0
        MIDIObjectGetIntegerProperty(e, kMIDIPropertyUniqueID, &uid)
        return String(uid)
    }

    private static func name(_ e: MIDIEndpointRef) -> String {
        var s: Unmanaged<CFString>?
        guard MIDIObjectGetStringProperty(e, kMIDIPropertyDisplayName, &s) == noErr, let v = s else { return "MIDI device" }
        return v.takeRetainedValue() as String
    }
}
