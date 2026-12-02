//! Gravação de PNG sem compressão (blocos "stored" do zlib). Basta para capturas de teste.
const std = @import("std");

fn chunk(out: *std.ArrayList(u8), gpa: std.mem.Allocator, kind: *const [4]u8, data: []const u8) !void {
    var len: [4]u8 = undefined;
    std.mem.writeInt(u32, &len, @intCast(data.len), .big);
    try out.appendSlice(gpa, &len);
    try out.appendSlice(gpa, kind);
    try out.appendSlice(gpa, data);
    var crc = std.hash.Crc32.init();
    crc.update(kind);
    crc.update(data);
    var c4: [4]u8 = undefined;
    std.mem.writeInt(u32, &c4, crc.final(), .big);
    try out.appendSlice(gpa, &c4);
}

/// Codifica pixels RGBA (8 bits por canal, linhas coladas) como PNG.
pub fn encode(gpa: std.mem.Allocator, width: u32, height: u32, rgba: []const u8) ![]u8 {
    std.debug.assert(rgba.len == @as(usize, width) * height * 4);
    // Cada linha começa com o byte de filtro 0.
    const row = @as(usize, width) * 4;
    var raw = try std.ArrayList(u8).initCapacity(gpa, (row + 1) * height);
    defer raw.deinit(gpa);
    for (0..height) |y| {
        raw.appendAssumeCapacity(0);
        raw.appendSliceAssumeCapacity(rgba[y * row ..][0..row]);
    }
    // zlib: cabeçalho, blocos stored de até 65535 bytes, Adler-32.
    var z: std.ArrayList(u8) = .empty;
    defer z.deinit(gpa);
    try z.appendSlice(gpa, &.{ 0x78, 0x01 });
    var pos: usize = 0;
    while (true) {
        const n = @min(raw.items.len - pos, 65535);
        const last = pos + n == raw.items.len;
        try z.append(gpa, if (last) 1 else 0);
        var hdr: [4]u8 = undefined;
        std.mem.writeInt(u16, hdr[0..2], @intCast(n), .little);
        std.mem.writeInt(u16, hdr[2..4], ~@as(u16, @intCast(n)), .little);
        try z.appendSlice(gpa, &hdr);
        try z.appendSlice(gpa, raw.items[pos..][0..n]);
        pos += n;
        if (last) break;
    }
    var a4: [4]u8 = undefined;
    std.mem.writeInt(u32, &a4, std.hash.Adler32.hash(raw.items), .big);
    try z.appendSlice(gpa, &a4);

    var out: std.ArrayList(u8) = .empty;
    errdefer out.deinit(gpa);
    try out.appendSlice(gpa, &.{ 0x89, 'P', 'N', 'G', 0x0d, 0x0a, 0x1a, 0x0a });
    var ihdr: [13]u8 = undefined;
    std.mem.writeInt(u32, ihdr[0..4], width, .big);
    std.mem.writeInt(u32, ihdr[4..8], height, .big);
    ihdr[8] = 8; // bits por canal
    ihdr[9] = 6; // RGBA
    ihdr[10] = 0;
    ihdr[11] = 0;
    ihdr[12] = 0;
    try chunk(&out, gpa, "IHDR", &ihdr);
    try chunk(&out, gpa, "IDAT", z.items);
    try chunk(&out, gpa, "IEND", &.{});
    return out.toOwnedSlice(gpa);
}

test "PNG tem assinatura, IHDR e termina com IEND" {
    const px = [_]u8{ 255, 0, 0, 255, 0, 255, 0, 255 };
    const out = try encode(std.testing.allocator, 2, 1, &px);
    defer std.testing.allocator.free(out);
    try std.testing.expectEqualSlices(u8, &.{ 0x89, 'P', 'N', 'G' }, out[0..4]);
    try std.testing.expectEqualStrings("IHDR", out[12..16]);
    try std.testing.expectEqualStrings("IEND", out[out.len - 8 .. out.len - 4]);
}
