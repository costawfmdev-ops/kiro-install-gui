//! Texto: FreeType rasteriza cada glifo uma vez por tamanho e escala, e guarda a cobertura (R8) num atlas.
//! Sem shaping: um glifo por ponto de código, o que basta para o português.
//!
//! Convenção de tamanho (a mesma do raylib atual, para comparar capturas): `size` é a altura da linha em pixels
//! lógicos, ou seja, ascendente mais descendente. O corpo (em) da fonte sai um pouco menor que isso.
const std = @import("std");
const c = @import("c");

/// Tamanho padrão (lado, em pixels) do atlas.
pub const default_atlas_size: u32 = 1024;

pub const GlyphInfo = struct {
    /// Região no atlas (0 a 1). Vazia para espaços.
    uv: [4]f32,
    /// Distância da origem do glifo ao canto esquerdo e ao topo do bitmap, em unidades lógicas.
    left: f32,
    top: f32,
    /// Tamanho do bitmap em unidades lógicas (físico dividido pela escala).
    w: f32,
    h: f32,
    advance: f32,
    empty: bool,
};

const Key = struct { size_px: u16, cp: u21 };

/// Tabela direta para os 256 primeiros pontos de código (ASCII e Latin-1, o que o português usa), por tamanho.
const FastTable = struct {
    size_px: u16,
    have: [256]bool = @splat(false),
    info: [256]GlyphInfo = undefined,
};
const max_fast = 8;

pub const Metrics = struct {
    /// Distância do topo da linha à linha de base e altura total da linha, em unidades lógicas.
    ascent: f32,
    height: f32,
};

pub const TextSystem = struct {
    gpa: std.mem.Allocator,
    lib: c.FT_Library,
    face: c.FT_Face,
    scale: f32,
    /// Lado do atlas quadrado, em pixels.
    atlas_size: u32,
    pixels: []u8,
    dirty: bool = true,
    cache: std.AutoHashMapUnmanaged(Key, GlyphInfo) = .empty,
    /// Métricas por tamanho em pixels físicos (`FT_Set_Pixel_Sizes` é caro para repetir a cada texto).
    metrics_cache: std.AutoHashMapUnmanaged(u16, Metrics) = .empty,
    fast: [max_fast]?*FastTable = @splat(null),
    // Empacotamento em prateleiras.
    pen_x: u32 = 1,
    pen_y: u32 = 1,
    row_h: u32 = 0,
    /// Relação entre o corpo (em) e a altura da linha, fixa por fonte.
    em_per_line: f32,
    /// Reinícios do atlas desde a criação, e os do quadro atual (zerado por `beginFrame`).
    resets: u32 = 0,
    resets_this_frame: u32 = 0,
    /// Quantas vezes um glifo maior que o atlas vazio caiu no glifo de substituição.
    oversized_glyphs: u32 = 0,
    /// Tamanhos (px) de glifos grandes demais já avisados no log.
    warned_px: [8]u16 = @splat(0),
    warned_n: u8 = 0,
    /// Verdadeiro quando o último `rasterize` devolveu o glifo de substituição (que não deve ser guardado).
    substituted: bool = false,

    pub fn init(gpa: std.mem.Allocator, font_bytes: []const u8, scale: f32, atlas_size: u32) !TextSystem {
        var lib: c.FT_Library = undefined;
        if (c.FT_Init_FreeType(&lib) != 0) return error.FreeType;
        errdefer _ = c.FT_Done_FreeType(lib);
        var face: c.FT_Face = undefined;
        if (c.FT_New_Memory_Face(lib, font_bytes.ptr, @intCast(font_bytes.len), 0, &face) != 0) return error.FreeType;
        errdefer _ = c.FT_Done_Face(face);
        const upem: f32 = @floatFromInt(face.*.units_per_EM);
        const asc: f32 = @floatFromInt(face.*.ascender);
        const desc: f32 = @floatFromInt(face.*.descender);
        const pixels = try gpa.alloc(u8, @as(usize, atlas_size) * atlas_size);
        @memset(pixels, 0);
        return .{
            .gpa = gpa,
            .lib = lib,
            .face = face,
            .scale = scale,
            .atlas_size = atlas_size,
            .pixels = pixels,
            .em_per_line = upem / (asc - desc),
        };
    }

    pub fn deinit(self: *TextSystem) void {
        self.cache.deinit(self.gpa);
        self.metrics_cache.deinit(self.gpa);
        for (self.fast) |t| if (t) |p| self.gpa.destroy(p);
        self.gpa.free(self.pixels);
        _ = c.FT_Done_Face(self.face);
        _ = c.FT_Done_FreeType(self.lib);
    }

    /// Marca o começo de um quadro: libera o direito a um novo Reinício_do_Atlas.
    pub fn beginFrame(self: *TextSystem) void {
        self.resets_this_frame = 0;
    }

    fn resetAtlas(self: *TextSystem) void {
        self.pen_x = 1;
        self.pen_y = 1;
        self.row_h = 0;
        self.cache.clearRetainingCapacity();
        for (self.fast) |t| if (t) |p| {
            p.have = @splat(false);
        };
        @memset(self.pixels, 0);
        self.dirty = true;
        self.resets += 1;
        self.resets_this_frame += 1;
    }

    fn warnOversized(self: *TextSystem, px: u16) void {
        for (self.warned_px[0..self.warned_n]) |w| if (w == px) return;
        if (self.warned_n < self.warned_px.len) {
            self.warned_px[self.warned_n] = px;
            self.warned_n += 1;
        }
        std.log.warn("glifo de {d}px não cabe no atlas de {d}x{d}; usando o glifo de substituição", .{ px, self.atlas_size, self.atlas_size });
    }

    fn sizePx(self: *const TextSystem, size: f32) u16 {
        // Corpo em pixels físicos.
        return @intFromFloat(@max(1, @round(size * self.em_per_line * self.scale)));
    }

    pub fn metrics(self: *TextSystem, size: f32) Metrics {
        const px = self.sizePx(size);
        if (self.metrics_cache.get(px)) |m| return m;
        _ = c.FT_Set_Pixel_Sizes(self.face, 0, px);
        const m = self.face.*.size.*.metrics;
        const asc: f32 = @as(f32, @floatFromInt(m.ascender)) / 64.0 / self.scale;
        const desc: f32 = @as(f32, @floatFromInt(m.descender)) / 64.0 / self.scale;
        const out: Metrics = .{ .ascent = asc, .height = asc - desc };
        self.metrics_cache.put(self.gpa, px, out) catch {};
        return out;
    }

    fn fastTable(self: *TextSystem, px: u16) ?*FastTable {
        for (self.fast) |t| if (t) |p| if (p.size_px == px) return p;
        for (&self.fast) |*slot| {
            if (slot.* == null) {
                const p = self.gpa.create(FastTable) catch return null;
                p.* = .{ .size_px = px };
                slot.* = p;
                return p;
            }
        }
        return null;
    }

    pub fn glyph(self: *TextSystem, size: f32, cp: u21) !GlyphInfo {
        const px = self.sizePx(size);
        if (cp < 256) {
            if (self.fastTable(px)) |t| {
                if (t.have[cp]) return t.info[cp];
                const g = try self.rasterize(px, cp);
                if (self.substituted) return g;
                // `rasterize` pode ter reiniciado o atlas; `t` continua válido (as tabelas só são zeradas).
                t.info[cp] = g;
                t.have[cp] = true;
                return g;
            }
        }
        return self.rasterize(px, cp);
    }

    /// Procura no cache geral e, se faltar, rasteriza e guarda no atlas.
    fn rasterize(self: *TextSystem, px: u16, cp: u21) !GlyphInfo {
        const key: Key = .{ .size_px = px, .cp = cp };
        self.substituted = false;
        if (self.cache.get(key)) |g| return g;

        _ = c.FT_Set_Pixel_Sizes(self.face, 0, px);
        var index = c.FT_Get_Char_Index(self.face, cp);
        if (index == 0 and cp != '?') index = c.FT_Get_Char_Index(self.face, '?');
        if (c.FT_Load_Glyph(self.face, index, c.FT_LOAD_RENDER | c.FT_LOAD_NO_HINTING) != 0) return error.FreeType;
        const slot = self.face.*.glyph;
        const bmp = slot.*.bitmap;
        const bw: u32 = bmp.width;
        const bh: u32 = bmp.rows;
        var info: GlyphInfo = .{
            .uv = .{ 0, 0, 0, 0 },
            .left = @as(f32, @floatFromInt(slot.*.bitmap_left)) / self.scale,
            .top = @as(f32, @floatFromInt(slot.*.bitmap_top)) / self.scale,
            .w = @as(f32, @floatFromInt(bw)) / self.scale,
            .h = @as(f32, @floatFromInt(bh)) / self.scale,
            .advance = @as(f32, @floatFromInt(slot.*.advance.x)) / 64.0 / self.scale,
            .empty = bw == 0 or bh == 0,
        };
        if (!info.empty) {
            const asz = self.atlas_size;
            if (bw + 2 > asz or bh + 2 > asz) {
                // Não cabe nem no atlas vazio: reiniciar não adianta.
                self.oversized_glyphs += 1;
                self.warnOversized(px);
                return self.substitute(info);
            }
            if (!self.place(bw, bh)) {
                if (self.resets_this_frame >= 1) return self.substitute(info);
                self.resetAtlas();
                if (!self.place(bw, bh)) return self.substitute(info);
            }
            const pitch: usize = @intCast(bmp.pitch);
            for (0..bh) |row| {
                const dst = (self.pen_y + row) * asz + self.pen_x;
                @memcpy(self.pixels[dst..][0..bw], bmp.buffer[row * pitch ..][0..bw]);
            }
            const s: f32 = @floatFromInt(asz);
            info.uv = .{
                @as(f32, @floatFromInt(self.pen_x)) / s,
                @as(f32, @floatFromInt(self.pen_y)) / s,
                @as(f32, @floatFromInt(self.pen_x + bw)) / s,
                @as(f32, @floatFromInt(self.pen_y + bh)) / s,
            };
            self.pen_x += bw + 1;
            self.row_h = @max(self.row_h, bh);
            self.dirty = true;
        }
        try self.cache.put(self.gpa, key, info);
        return info;
    }

    /// Glifo de substituição: não desenha nada, mas mantém o avanço; não vai para o cache.
    fn substitute(self: *TextSystem, info: GlyphInfo) GlyphInfo {
        self.substituted = true;
        var g = info;
        g.uv = .{ 0, 0, 0, 0 };
        g.w = 0;
        g.h = 0;
        g.empty = true;
        return g;
    }

    /// Reserva `bw`×`bh` na prateleira atual (ou numa nova); falso se não houver espaço.
    fn place(self: *TextSystem, bw: u32, bh: u32) bool {
        if (self.pen_x + bw + 1 > self.atlas_size) {
            self.pen_x = 1;
            self.pen_y += self.row_h + 1;
            self.row_h = 0;
        }
        return self.pen_y + bh + 1 <= self.atlas_size;
    }

    /// Largura do texto em unidades lógicas.
    pub fn measure(self: *TextSystem, size: f32, s: []const u8) f32 {
        var w: f32 = 0;
        var it = std.unicode.Utf8View.initUnchecked(s).iterator();
        while (it.nextCodepoint()) |cp| {
            const g = self.glyph(size, cp) catch continue;
            w += g.advance;
        }
        return w;
    }

    /// Devolve `s` inteiro se couber em `max_w`; senão, o maior prefixo seguido de "..", copiado para `buf`.
    pub fn fit(self: *TextSystem, size: f32, s: []const u8, max_w: f32, buf: []u8) []const u8 {
        if (self.measure(size, s) <= max_w) return s;
        const dots = "..";
        const dots_w = self.measure(size, dots);
        var w: f32 = 0;
        var end: usize = 0;
        var i: usize = 0;
        while (i < s.len) {
            const n = std.unicode.utf8ByteSequenceLength(s[i]) catch 1;
            const next = @min(i + n, s.len);
            const cp = std.unicode.utf8Decode(s[i..next]) catch '?';
            const g = self.glyph(size, cp) catch break;
            if (w + g.advance + dots_w > max_w or next + dots.len > buf.len) break;
            w += g.advance;
            end = next;
            i = next;
        }
        @memcpy(buf[0..end], s[0..end]);
        @memcpy(buf[end..][0..dots.len], dots);
        return buf[0 .. end + dots.len];
    }
};

test "medir e cortar texto com acentos" {
    const font = @embedFile("font_ttf");
    var ts = try TextSystem.init(std.testing.allocator, font, 1, default_atlas_size);
    defer ts.deinit();
    const w = ts.measure(14, "Abertura do Peão");
    try std.testing.expect(w > 50 and w < 200);
    // "ão" conta como dois caracteres, não quatro bytes.
    try std.testing.expect(ts.measure(14, "ão") < ts.measure(14, "aaaa"));
    var buf: [64]u8 = undefined;
    const cut = ts.fit(14, "Abertura do Peão do Rei", 80, &buf);
    try std.testing.expect(std.mem.endsWith(u8, cut, ".."));
    try std.testing.expect(ts.measure(14, cut) <= 80);
    // Cabendo, devolve o texto original.
    try std.testing.expectEqualStrings("ok", ts.fit(14, "ok", 80, &buf));
}

test "a escala dobra o bitmap físico mas mantém a largura lógica" {
    const font = @embedFile("font_ttf");
    var a = try TextSystem.init(std.testing.allocator, font, 1, default_atlas_size);
    defer a.deinit();
    var b = try TextSystem.init(std.testing.allocator, font, 2, default_atlas_size);
    defer b.deinit();
    const wa = a.measure(18, "Partidas");
    const wb = b.measure(18, "Partidas");
    try std.testing.expect(@abs(wa - wb) < 2);
}

test "atlas pequeno reinicia no máximo uma vez por quadro e nunca devolve AtlasFull" {
    var ts = try TextSystem.init(std.testing.allocator, @embedFile("font_ttf"), 1, 64);
    defer ts.deinit();
    var cp: u21 = 'A';
    while (cp < 'A' + 120) : (cp += 1) _ = try ts.glyph(20, cp);
    try std.testing.expectEqual(@as(u32, 1), ts.resets_this_frame);
    ts.beginFrame();
    try std.testing.expectEqual(@as(u32, 0), ts.resets_this_frame);
    try std.testing.expect(ts.resets >= 1);
}

test "glifo maior que o atlas vazio usa substituição sem reiniciar" {
    var ts = try TextSystem.init(std.testing.allocator, @embedFile("font_ttf"), 1, 16);
    defer ts.deinit();
    const g = try ts.glyph(60, 'W');
    try std.testing.expect(g.empty and g.advance > 0);
    try std.testing.expectEqual(@as(u32, 0), ts.resets);
    try std.testing.expectEqual(@as(u32, 1), ts.oversized_glyphs);
}

// Feature: chess-studio-fase6-acabamento-aposentadoria, Property 13: o Reinício_do_Atlas nunca devolve error.AtlasFull, mesmo com atlas pequeno
// **Validates: Requirements 6.2, 6.3, 6.10**
test "propriedade: atlas de 64x64 nunca devolve AtlasFull e cada reinício soma exatamente 1" {
    var prng = std.Random.DefaultPrng.init(0x13A71A5);
    const rnd = prng.random();
    const sizes = [_]f32{ 8, 10, 12, 14, 18, 20, 24, 30 };
    var iter: usize = 0;
    while (iter < 120) : (iter += 1) {
        var ts = try TextSystem.init(std.testing.allocator, @embedFile("font_ttf"), 1, 64);
        defer ts.deinit();
        var since_reset: usize = 0;
        const n = rnd.intRangeAtMost(usize, 20, 200);
        for (0..n) |_| {
            if (rnd.boolean()) ts.beginFrame();
            const size = sizes[rnd.uintLessThan(usize, sizes.len)];
            const cp: u21 = if (rnd.boolean()) rnd.intRangeAtMost(u21, 33, 255) else rnd.intRangeAtMost(u21, 256, 0x17F);
            const before = ts.resets;
            since_reset += 1;
            _ = ts.glyph(size, cp) catch |e| {
                try std.testing.expect(e != error.AtlasFull);
                return e;
            };
            const delta = ts.resets - before;
            try std.testing.expect(delta <= 1);
            if (delta == 1) since_reset = 1;
            try std.testing.expect(ts.cache.count() <= since_reset);
        }
    }
}

// Feature: chess-studio-fase6-acabamento-aposentadoria, Property 14: o número de Reinícios_do_Atlas por quadro nunca passa de 1
// **Validates: Requirements 6.6, 6.7**
test "propriedade: no máximo 1 reinício do atlas por quadro" {
    var prng = std.Random.DefaultPrng.init(0x14B0E5);
    const rnd = prng.random();
    const sizes = [_]f32{ 8, 10, 12, 14, 18, 20, 24, 30 };
    var iter: usize = 0;
    while (iter < 120) : (iter += 1) {
        var ts = try TextSystem.init(std.testing.allocator, @embedFile("font_ttf"), 1, 64);
        defer ts.deinit();
        const frames = rnd.intRangeAtMost(usize, 3, 15);
        for (0..frames) |_| {
            ts.beginFrame();
            const resets_at_start = ts.resets;
            const n = rnd.intRangeAtMost(usize, 5, 80);
            for (0..n) |_| {
                const size = sizes[rnd.uintLessThan(usize, sizes.len)];
                const cp: u21 = rnd.intRangeAtMost(u21, 33, 0x17F);
                _ = try ts.glyph(size, cp);
                try std.testing.expect(ts.resets_this_frame <= 1);
            }
            try std.testing.expect(ts.resets - resets_at_start <= 1);
        }
    }
}

// Feature: chess-studio-fase6-acabamento-aposentadoria, Property 15: regiões de glifos diferentes no atlas nunca se sobrepõem, mesmo depois de um Reinício_do_Atlas
// **Validates: Requirements 6.8**
test "propriedade: regiões de glifos diferentes no atlas nunca se sobrepõem" {
    var prng = std.Random.DefaultPrng.init(0x15D15A01);
    const rnd = prng.random();
    const sizes = [_]f32{ 8, 10, 12, 14, 18, 20, 24, 30 };
    var saw_reset = false;
    var iter: usize = 0;
    while (iter < 120) : (iter += 1) {
        var ts = try TextSystem.init(std.testing.allocator, @embedFile("font_ttf"), 1, 64);
        defer ts.deinit();
        const n = rnd.intRangeAtMost(usize, 20, 200);
        for (0..n) |_| {
            if (rnd.boolean()) ts.beginFrame();
            const size = sizes[rnd.uintLessThan(usize, sizes.len)];
            const cp: u21 = rnd.intRangeAtMost(u21, 33, 0x17F);
            _ = try ts.glyph(size, cp);
        }
        if (ts.resets > 0) saw_reset = true;

        const s: f32 = @floatFromInt(ts.atlas_size);
        const Rect = struct { x0: i64, y0: i64, x1: i64, y1: i64 };
        var rects: std.ArrayList(Rect) = .empty;
        defer rects.deinit(std.testing.allocator);
        var it = ts.cache.valueIterator();
        while (it.next()) |g| {
            if (g.empty) continue;
            const r: Rect = .{
                .x0 = @intFromFloat(@round(g.uv[0] * s)),
                .y0 = @intFromFloat(@round(g.uv[1] * s)),
                .x1 = @intFromFloat(@round(g.uv[2] * s)),
                .y1 = @intFromFloat(@round(g.uv[3] * s)),
            };
            try std.testing.expect(r.x0 >= 0 and r.y0 >= 0 and r.x1 <= ts.atlas_size and r.y1 <= ts.atlas_size);
            try rects.append(std.testing.allocator, r);
        }
        for (rects.items, 0..) |a, i| {
            for (rects.items[i + 1 ..]) |b| {
                const overlap = a.x0 < b.x1 and b.x0 < a.x1 and a.y0 < b.y1 and b.y0 < a.y1;
                try std.testing.expect(!overlap);
            }
        }
    }
    try std.testing.expect(saw_reset);
}

fn glyphPixels(ts: *const TextSystem, g: GlyphInfo, out: []u8) []const u8 {
    const s: f32 = @floatFromInt(ts.atlas_size);
    const x0: usize = @intFromFloat(@round(g.uv[0] * s));
    const y0: usize = @intFromFloat(@round(g.uv[1] * s));
    const x1: usize = @intFromFloat(@round(g.uv[2] * s));
    const y1: usize = @intFromFloat(@round(g.uv[3] * s));
    const w = x1 - x0;
    var n: usize = 0;
    for (y0..y1) |y| {
        @memcpy(out[n..][0..w], ts.pixels[y * ts.atlas_size + x0 ..][0..w]);
        n += w;
    }
    return out[0..n];
}

// Feature: chess-studio-fase6-acabamento-aposentadoria, Property 16: o glifo rasterizado depois de um reinício tem os mesmos pixels que a mesma rasterização num atlas novo e vazio
// **Validates: Requirements 6.9**
test "propriedade: glifo após reinício tem os mesmos pixels que num atlas novo" {
    var prng = std.Random.DefaultPrng.init(0x16C0FFEE);
    const rnd = prng.random();
    const sizes = [_]f32{ 8, 10, 12, 14, 18, 20, 24, 30 };
    var buf_a: [64 * 64]u8 = undefined;
    var buf_b: [64 * 64]u8 = undefined;
    var iter: usize = 0;
    while (iter < 120) : (iter += 1) {
        var used = try TextSystem.init(std.testing.allocator, @embedFile("font_ttf"), 1, 64);
        defer used.deinit();
        var fresh = try TextSystem.init(std.testing.allocator, @embedFile("font_ttf"), 1, 64);
        defer fresh.deinit();

        // Enche o atlas até acontecer ao menos um reinício.
        var guard: usize = 0;
        while (used.resets == 0 and guard < 2000) : (guard += 1) {
            used.beginFrame();
            const size = sizes[rnd.uintLessThan(usize, sizes.len)];
            _ = try used.glyph(size, rnd.intRangeAtMost(u21, 33, 0x17F));
        }
        try std.testing.expect(used.resets >= 1);

        const size = sizes[rnd.uintLessThan(usize, sizes.len)];
        const cp = rnd.intRangeAtMost(u21, 33, 0x17F);
        used.beginFrame();
        const a = try used.glyph(size, cp);
        const b = try fresh.glyph(size, cp);
        try std.testing.expectEqual(b.empty, a.empty);
        try std.testing.expectEqual(b.w, a.w);
        try std.testing.expectEqual(b.h, a.h);
        try std.testing.expectEqual(b.left, a.left);
        try std.testing.expectEqual(b.top, a.top);
        try std.testing.expectEqual(b.advance, a.advance);
        if (!a.empty) {
            const pa = glyphPixels(&used, a, &buf_a);
            const pb = glyphPixels(&fresh, b, &buf_b);
            try std.testing.expect(pa.len > 0);
            try std.testing.expectEqualSlices(u8, pb, pa);
        }
    }
}
