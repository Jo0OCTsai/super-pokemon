import Foundation

var loader = ImageLoader()
var reads = 0
func lookup(_ id: String) -> Data {
    loader.loadImage(Image(id: id)) {
        reads += 1
        return Data([UInt8(reads)])
    }
}

precondition(lookup("first") == lookup("first") && reads == 1)
print("✓ 相同 ID 再次请求时复用已有数据")

precondition(lookup("other") != lookup("first") && reads == 2)
print("✓ 不同 ID 各自取图")

// 空 ID 是否应被接受，需要另行确认。这里只检查当前的实现。
precondition(lookup("") == lookup("") && reads == 3)
print("✓ 两个空 ID 也会共用缓存")
