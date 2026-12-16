// SPDX-License-Identifier: AGPL-3.0-or-later
import AudioToolbox
import Foundation

struct ValidationError: Error, CustomStringConvertible {
    let description: String
    init(_ message: String) { description = message }
}

func run(_ executable: String, _ arguments: [String]) throws {
    let process = Process()
    process.executableURL = URL(fileURLWithPath: executable)
    process.arguments = arguments
    try process.run()
    process.waitUntilExit()
    guard process.terminationStatus == 0 else {
        throw ValidationError("\(executable) failed (status \(process.terminationStatus))")
    }
}

func systemTool(_ name: String) throws -> String {
    let searchPath = ProcessInfo.processInfo.environment["PATH"] ?? ""
    for directory in searchPath.split(separator: ":") where directory.hasPrefix("/") {
        let path = URL(fileURLWithPath: String(directory)).appendingPathComponent(name).path
        if FileManager.default.isExecutableFile(atPath: path) { return path }
    }
    throw ValidationError("Missing macOS tool on PATH: \(name)")
}

func fourCC(_ code: String) -> UInt32 {
    code.utf8.reduce(0) { ($0 << 8) | UInt32($1) }
}

func validate(version: String, source: URL?) throws {
    let files = FileManager.default
    let installed = files.homeDirectoryForCurrentUser
        .appendingPathComponent("Library/Audio/Plug-Ins/Components/Lorenz.component")
    let bundle = source ?? installed
    let data = try Data(contentsOf: bundle.appendingPathComponent("Contents/Info.plist"))
    guard let plist = try PropertyListSerialization.propertyList(from: data, format: nil) as? [String: Any],
          let components = plist["AudioComponents"] as? [[String: Any]],
          let au = components.first, components.count == 1,
          au["type"] as? String == "aumi", au["subtype"] as? String == "LzSq",
          au["manufacturer"] as? String == "LnFr", au["name"] as? String == "Rheosoft: Lorenz" else {
        throw ValidationError("Expected Rheosoft: Lorenz (aumi LzSq LnFr) in \(bundle.path)")
    }
    guard au["sandboxSafe"] as? Bool == true, au["resourceUsage"] == nil else {
        throw ValidationError("AU must declare sandboxSafe without resource exceptions")
    }
    let parts = version.split(separator: ".", omittingEmptySubsequences: false)
    guard parts.count == 3, let major = UInt16(parts[0]), let minor = UInt8(parts[1]),
          let patch = UInt8(parts[2]),
          plist["CFBundleShortVersionString"] as? String == version else {
        throw ValidationError("Expected AU version \(version), found \(plist["CFBundleShortVersionString"] ?? "unknown")")
    }
    let expected = (UInt32(major) << 16) | (UInt32(minor) << 8) | UInt32(patch)
    guard au["version"] as? UInt32 == expected else {
        throw ValidationError("AudioComponents version does not match \(version)")
    }

    // A release runner must never validate a previous installation by mistake.
    if let source = source {
        guard !files.fileExists(atPath: installed.path) else {
            throw ValidationError("Refusing to overwrite \(installed.path)")
        }
        try files.createDirectory(at: installed.deletingLastPathComponent(), withIntermediateDirectories: true)
        try files.copyItem(at: source, to: installed) // fails if the destination exists
    }
    defer {
        if source != nil { try? files.removeItem(at: installed) }
    }
    try run(systemTool("codesign"), ["--verify", "--strict", "--verbose", installed.path])

    var query = AudioComponentDescription(componentType: kAudioUnitType_MIDIProcessor,
        componentSubType: fourCC("LzSq"), componentManufacturer: fourCC("LnFr"),
        componentFlags: 0, componentFlagsMask: 0)
    // Registration can lag behind installation. Retry discovery, never a failed validation.
    for attempt in 1...15 {
        if let component = AudioComponentFindNext(nil, &query) {
            var registered = AudioComponentDescription()
            var name: Unmanaged<CFString>?
            var actual: UInt32 = 0
            guard AudioComponentGetDescription(component, &registered) == noErr,
                  AudioComponentCopyName(component, &name) == noErr,
                  AudioComponentGetVersion(component, &actual) == noErr else {
                throw ValidationError("Could not read the registered Audio Unit")
            }
            let label = name?.takeRetainedValue() as String? ?? ""
            print("Registered AU: \(label), version \(actual), flags \(registered.componentFlags)")
            guard label == "Rheosoft: Lorenz", actual == expected,
                  registered.componentFlags & AudioComponentFlags.sandboxSafe.rawValue != 0 else {
                throw ValidationError("Expected sandbox-safe Rheosoft: Lorenz \(version) in the AU registry")
            }
            try run(systemTool("auval"), ["-v", "aumi", "LzSq", "LnFr"])
            // Use the registered AU identifier before the staged component is removed.
            if let pluginval = ProcessInfo.processInfo.environment["PLUGINVAL"] {
                try run(pluginval, ["--strictness-level", "10", "--validate", "AudioUnit:MidiEffects/aumi,LzSq,LnFr"])
            }
            return
        }
        if attempt < 15 { Thread.sleep(forTimeInterval: 1) }
    }
    throw ValidationError("macOS did not register Lorenz")
}

do {
    let args = CommandLine.arguments
    guard args.count == 2 || args.count == 3 else {
        throw ValidationError("Usage: swift validate-au.swift VERSION [SIGNED_COMPONENT_TO_INSTALL]")
    }
    try validate(version: args[1], source: args.count == 3 ? URL(fileURLWithPath: args[2]) : nil)
} catch {
    fputs("AU validation failed: \(error)\n", stderr)
    exit(1)
}
