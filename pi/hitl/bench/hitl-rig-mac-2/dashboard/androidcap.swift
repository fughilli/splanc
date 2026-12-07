// Decodes an Android phone's `screenrecord --output-format=h264` stream (on stdin) with
// VideoToolbox and writes JPEG frames for the bench dashboard. Built locally with Xcode's
// swiftc, like kiosk.swift:
//
//   swiftc -O -o ~/.local/bin/hitl-androidcap ~/.config/nix-darwin/dashboard/androidcap.swift
//   adb exec-out screenrecord --output-format=h264 --size 360x800 - | hitl-androidcap [--fps 10]
//
// Why not ffmpeg: screenrecord only sends a frame when the screen changes, and ffmpeg's raw
// H.264 input holds frames back until more data arrives, so the newest picture would
// show up late. Here a frame is complete when its data stops arriving (screenrecord writes
// each frame in one go) or the next frame starts, and it is decoded straight away.
//
// Output on stdout, at most --fps frames a second (the newest decoded frame each tick, so
// the end of a burst of changes is never dropped):
//   "F <jpeg bytes> <max channel 0-255 of a 8x16 thumbnail>\n" <jpeg>
import CoreImage
import CoreMedia
import Foundation
import VideoToolbox

var fps = 10.0, quality = 0.6
var argv = CommandLine.arguments.dropFirst().makeIterator()
while let a = argv.next() {
    let v = Double(argv.next() ?? "") ?? 0
    switch a {
    case "--fps": fps = v
    case "--quality": quality = v
    default: FileHandle.standardError.write("unknown argument \(a)\n".data(using: .utf8)!); exit(64)
    }
}
signal(SIGPIPE, SIG_IGN)
func log(_ s: String) { FileHandle.standardError.write("androidcap: \(s)\n".data(using: .utf8)!) }
func emit(_ d: Data) {
    d.withUnsafeBytes { (b: UnsafeRawBufferPointer) in
        var off = 0
        while off < b.count {
            let n = write(1, b.baseAddress! + off, b.count - off)
            if n <= 0 { if errno == EINTR { continue }; exit(0) }
            off += n
        }
    }
}

let ctx = CIContext(options: [.cacheIntermediates: false])
let srgb = CGColorSpace(name: CGColorSpace.sRGB)!
let lock = NSLock()
var latest: CVPixelBuffer?
var sps: Data?, pps: Data?
var format: CMVideoFormatDescription?
var session: VTDecompressionSession?

func makeSession() {
    guard let sps, let pps else { return }
    var fd: CMVideoFormatDescription?
    let st = sps.withUnsafeBytes { s in
        pps.withUnsafeBytes { p in
            let ptrs = [s.bindMemory(to: UInt8.self).baseAddress!, p.bindMemory(to: UInt8.self).baseAddress!]
            let sizes = [sps.count, pps.count]
            return CMVideoFormatDescriptionCreateFromH264ParameterSets(
                allocator: nil, parameterSetCount: 2, parameterSetPointers: ptrs, parameterSetSizes: sizes,
                nalUnitHeaderLength: 4, formatDescriptionOut: &fd)
        }
    }
    guard st == noErr, let fd else { log("bad parameter sets (\(st))"); return }
    if let session, let format, CMFormatDescriptionEqual(format, otherFormatDescription: fd) { _ = session; return }
    if let session { VTDecompressionSessionInvalidate(session) }
    format = fd
    let attrs = [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA] as CFDictionary
    var cb = VTDecompressionOutputCallbackRecord(decompressionOutputCallback: { _, _, status, _, image, _, _ in
        guard status == noErr, let image else { return }
        lock.lock(); latest = image; lock.unlock()
    }, decompressionOutputRefCon: nil)
    var s: VTDecompressionSession?
    let rc = VTDecompressionSessionCreate(allocator: nil, formatDescription: fd, decoderSpecification: nil,
                                          imageBufferAttributes: attrs, outputCallback: &cb, decompressionSessionOut: &s)
    if rc != noErr { log("decoder: \(rc)") }
    session = s
}

/// One NAL unit (no start code).
func nal(_ n: Data) {
    guard let h = n.first else { return }
    switch h & 0x1f {
    case 7: sps = n; makeSession()
    case 8: pps = n; makeSession()
    case 1, 5:
        guard let session, let format else { return }
        var len = UInt32(n.count).bigEndian
        var avcc = Data(bytes: &len, count: 4); avcc.append(n)
        var block: CMBlockBuffer?
        let count = avcc.count
        let mem = UnsafeMutableRawPointer.allocate(byteCount: count, alignment: 16)
        avcc.copyBytes(to: mem.assumingMemoryBound(to: UInt8.self), count: count)
        guard CMBlockBufferCreateWithMemoryBlock(allocator: nil, memoryBlock: mem, blockLength: count,
                                                 blockAllocator: kCFAllocatorDefault, customBlockSource: nil,
                                                 offsetToData: 0, dataLength: count, flags: 0,
                                                 blockBufferOut: &block) == noErr, let block else { mem.deallocate(); return }
        var sample: CMSampleBuffer?
        var size = count
        guard CMSampleBufferCreateReady(allocator: nil, dataBuffer: block, formatDescription: format,
                                        sampleCount: 1, sampleTimingEntryCount: 0, sampleTimingArray: nil,
                                        sampleSizeEntryCount: 1, sampleSizeArray: &size,
                                        sampleBufferOut: &sample) == noErr, let sample else { return }
        let st = VTDecompressionSessionDecodeFrame(session, sampleBuffer: sample, flags: [], frameRefcon: nil, infoFlagsOut: nil)
        if st != noErr { log("decode: \(st)") }
    default: break
    }
}

// Encoder: every 1/fps, JPEG the newest decoded frame if there is a new one.
let tick = DispatchSource.makeTimerSource(queue: DispatchQueue(label: "encode"))
tick.schedule(deadline: .now(), repeating: 1.0 / fps)
tick.setEventHandler {
    lock.lock(); let pb = latest; latest = nil; lock.unlock()
    guard let pb else { return }
    autoreleasepool {
        let img = CIImage(cvPixelBuffer: pb)
        guard let jpg = ctx.jpegRepresentation(of: img, colorSpace: srgb,
            options: [CIImageRepresentationOption(rawValue: kCGImageDestinationLossyCompressionQuality as String): quality])
        else { return }
        let t = img.transformed(by: CGAffineTransform(scaleX: 8 / img.extent.width, y: 16 / img.extent.height))
        var px = [UInt8](repeating: 0, count: 8 * 16 * 4)
        ctx.render(t, toBitmap: &px, rowBytes: 32, bounds: CGRect(x: 0, y: 0, width: 8, height: 16),
                   format: .RGBA8, colorSpace: srgb)
        var mx = 0
        for i in 0..<px.count where i % 4 != 3 { mx = max(mx, Int(px[i])) }
        emit(Data("F \(jpg.count) \(mx)\n".utf8) + jpg)
    }
}
tick.resume()

// Annex-B parser. Everything before the last start code is complete; the tail is complete
// once the input pauses (screenrecord writes each encoded frame in one go).
var buf = Data()
let startCode = Data([0, 0, 1])
func split(final: Bool) {
    var starts: [Int] = []
    var i = buf.startIndex
    while let r = buf.range(of: startCode, in: i..<buf.endIndex) { starts.append(r.upperBound); i = r.upperBound }
    guard !starts.isEmpty else { return }
    for (k, s) in starts.enumerated() {
        var e: Int
        if k + 1 < starts.count {
            e = starts[k + 1] - 3
            if e > s && buf[e - 1] == 0 { e -= 1 }  // 4-byte start code
        } else if final {
            e = buf.endIndex
        } else {
            buf = Data(buf[(s - 3)...]); return
        }
        if e > s { nal(Data(buf[s..<e])) }
    }
    buf = Data()
}

var fdset = pollfd(fd: 0, events: Int16(POLLIN), revents: 0)
var chunk = [UInt8](repeating: 0, count: 1 << 16)
var pendingTail = false
while true {
    let r = poll(&fdset, 1, pendingTail ? 20 : -1)
    if r == 0 { split(final: true); pendingTail = false; continue }
    if r < 0 { if errno == EINTR { continue }; break }
    let n = read(0, &chunk, chunk.count)
    if n <= 0 { break }
    buf.append(contentsOf: chunk[0..<n])
    split(final: false)
    pendingTail = true
}
split(final: true)
if let session { VTDecompressionSessionWaitForAsynchronousFrames(session) }
Thread.sleep(forTimeInterval: 2.0 / fps)  // let the last frame go out
