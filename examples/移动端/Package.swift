// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "ImageCacheExample",
    targets: [
        .executableTarget(
            name: "CheckCache",
            path: ".",
            exclude: ["README.md"],
            sources: ["Sources/Network", "Checks"]
        )
    ]
)
