// Gesicht in Standbildern finden (Apple Vision). Usage: swift gesicht.swift <bild.jpg> …
// Gibt JSON aus: pro Bild mit Gesicht [x, y, w, h] normiert 0..1, Ursprung UNTEN links (Vision-Konvention).
import AppKit
import Foundation
import Vision

var boxen: [[Double]] = []
for pfad in CommandLine.arguments.dropFirst() {
    guard let bild = NSImage(contentsOfFile: pfad),
          let cg = bild.cgImage(forProposedRect: nil, context: nil, hints: nil) else { continue }
    let anfrage = VNDetectFaceRectanglesRequest()
    try? VNImageRequestHandler(cgImage: cg, options: [:]).perform([anfrage])
    let groesstes = (anfrage.results ?? []).max { $0.boundingBox.width * $0.boundingBox.height < $1.boundingBox.width * $1.boundingBox.height }
    if let b = groesstes?.boundingBox {
        boxen.append([Double(b.origin.x), Double(b.origin.y), Double(b.width), Double(b.height)])
    }
}
let daten = try JSONSerialization.data(withJSONObject: boxen)
print(String(data: daten, encoding: .utf8)!)
