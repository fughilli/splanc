// Parity harness for AdaptiveDiffuse.swift: reads <name>.f32 (reduced interleaved
// RGB, little-endian float32, w x h from <name>.dim) and writes <name>.swift.u8 (the
// dense RGBA8 detect buffer) for compare.py to diff against the TS reference.
//
// It also drives the camera's entry point, run(bgra:), on each frame quantized to
// BGRA8, and requires it to match run(reduced:) on the same quantized input exactly.
// That entry point once trapped on Swift's exclusivity check on every frame, which
// run(reduced:) alone never exercised.
import Foundation

let dir = CommandLine.arguments[1]
let names = try FileManager.default.contentsOfDirectory(atPath: dir).filter { $0.hasSuffix(".f32") }.sorted()
let det = AdaptiveDiffuse()
var total = 0.0
for f in names {
    let base = String(f.dropLast(4))
    let dims = try String(contentsOfFile: "\(dir)/\(base).dim", encoding: .utf8).split(separator: " ").map { Int($0.trimmingCharacters(in: .whitespacesAndNewlines))! }
    let (w, h) = (dims[0], dims[1])
    let data = try Data(contentsOf: URL(fileURLWithPath: "\(dir)/\(f)"))
    let floats: [Float] = data.withUnsafeBytes { Array($0.bindMemory(to: Float.self)) }
    var out = [UInt8](repeating: 0, count: w * h * 4)
    let t0 = Date()
    det.run(reduced: floats, w: w, h: h, params: AdaptiveDiffuse.Params()) { i, r, g, b, a in
        out[i * 4] = r; out[i * 4 + 1] = g; out[i * 4 + 2] = b; out[i * 4 + 3] = a
        return true
    }
    total += Date().timeIntervalSince(t0)
    try Data(out).write(to: URL(fileURLWithPath: "\(dir)/\(base).swift.u8"))

    // Camera entry point, at the app's downscale (ds = 2): each quantized pixel is
    // replicated 2x2 into a BGRA8 frame, so the box reduction gives back exactly the
    // quantized value (computed the same way here, so the floats are bit-identical).
    let ds = 2, sw = w * ds, sh = h * ds
    var bgra = [UInt8](repeating: 255, count: sw * sh * 4)
    var quant = [Float](repeating: 0, count: w * h * 3)
    let inv = 1.0 / Float(255 * ds * ds)
    for y in 0..<h {
        for x in 0..<w {
            let i = y * w + x
            for c in 0..<3 {
                let q = UInt8(max(0, min(255, (floats[i * 3 + c] * 255).rounded())))
                quant[i * 3 + c] = Float(Int(q) * ds * ds) * inv
                for dy in 0..<ds { for dx in 0..<ds {
                    bgra[((y * ds + dy) * sw + x * ds + dx) * 4 + (2 - c)] = q
                } }
            }
        }
    }
    var fromReduced = [UInt8](repeating: 0, count: w * h * 4)
    det.run(reduced: quant, w: w, h: h, params: AdaptiveDiffuse.Params()) { i, r, g, b, a in
        fromReduced[i * 4] = r; fromReduced[i * 4 + 1] = g; fromReduced[i * 4 + 2] = b; fromReduced[i * 4 + 3] = a
        return true
    }
    var fromBgra = [UInt8](repeating: 0, count: w * h * 4)
    bgra.withUnsafeBufferPointer { src in
        det.run(bgra: src.baseAddress!, srcW: sw, srcH: sh, bytesPerRow: sw * 4, ds: ds,
                params: AdaptiveDiffuse.Params()) { i, r, g, b, a in
            fromBgra[i * 4] = r; fromBgra[i * 4 + 1] = g; fromBgra[i * 4 + 2] = b; fromBgra[i * 4 + 3] = a
            return true
        }
    }
    if fromBgra != fromReduced {
        print("FAIL \(base): run(bgra:) differs from run(reduced:) on the same quantized frame")
        exit(1)
    }
}
print(String(format: "swift: %d frames, %.1f ms/frame (core, -O, this Mac)", names.count, total * 1000 / Double(max(1, names.count))))
