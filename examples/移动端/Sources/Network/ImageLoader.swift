import Foundation
struct Image { let id: String }
struct ImageLoader {
    private var cache: [String: Data] = [:]

    mutating func loadImage(_ image: Image, fetch: () -> Data) -> Data {
        if let existing = cache[image.id] { return existing }
        let bytes = fetch()
        cache[image.id] = bytes
        return bytes
    }
}
