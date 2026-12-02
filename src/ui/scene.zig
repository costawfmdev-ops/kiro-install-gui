//! Lista de primitivas de um quadro. A interface descreve o que quer ver e o renderizador desenha tudo
//! em poucas chamadas: um lote de quads, um de glifos e um de malha por camada.
const std = @import("std");

pub const Color = [4]f32;
pub const Rect = struct {
    x: f32 = 0,
    y: f32 = 0,
    w: f32 = 0,
    h: f32 = 0,

    pub fn contains(r: Rect, px: f32, py: f32) bool {
        return px >= r.x and px < r.x + r.w and py >= r.y and py < r.y + r.h;
    }
    pub fn intersect(a: Rect, b: Rect) Rect {
        const x0 = @max(a.x, b.x);
        const y0 = @max(a.y, b.y);
        const x1 = @min(a.x + a.w, b.x + b.w);
        const y1 = @min(a.y + a.h, b.y + b.h);
        return .{ .x = x0, .y = y0, .w = @max(0, x1 - x0), .h = @max(0, y1 - y0) };
    }
    pub fn arr(r: Rect) [4]f32 {
        return .{ r.x, r.y, r.w, r.h };
    }
};

pub fn rgb(r: u8, g: u8, b: u8) Color {
    return rgba(r, g, b, 255);
}
pub fn rgba(r: u8, g: u8, b: u8, a: u8) Color {
    return .{ @as(f32, @floatFromInt(r)) / 255, @as(f32, @floatFromInt(g)) / 255, @as(f32, @floatFromInt(b)) / 255, @as(f32, @floatFromInt(a)) / 255 };
}
pub const transparent: Color = .{ 0, 0, 0, 0 };

/// Instância de um quad (80 bytes). O layout precisa bater com os atributos de `quad.vert`.
pub const Quad = extern struct {
    rect: [4]f32,
    fill: Color,
    border_color: Color,
    clip: [4]f32,
    radius: f32,
    border: f32,
};
/// Instância de um glifo (64 bytes), como em `glyph.vert`.
pub const Glyph = extern struct {
    rect: [4]f32,
    uv: [4]f32,
    color: Color,
    clip: [4]f32,
};
/// Vértice da malha (24 bytes), como em `mesh.vert`.
pub const Vertex = extern struct {
    pos: [2]f32,
    color: Color,
};

/// Início de cada camada nos três vetores. Dentro da camada, quads ficam sob glifos e glifos sob malhas.
pub const LayerStart = struct { quads: u32, glyphs: u32, verts: u32 };

pub const Scene = struct {
    gpa: std.mem.Allocator,
    quads: std.ArrayList(Quad) = .empty,
    glyphs: std.ArrayList(Glyph) = .empty,
    verts: std.ArrayList(Vertex) = .empty,
    layers: std.ArrayList(LayerStart) = .empty,
    /// Recorte atual, aplicado a cada primitiva nova.
    clip_stack: std.ArrayList(Rect) = .empty,
    clip: Rect = .{ .x = -1e6, .y = -1e6, .w = 2e6, .h = 2e6 },

    pub fn init(gpa: std.mem.Allocator) Scene {
        return .{ .gpa = gpa };
    }
    pub fn deinit(self: *Scene) void {
        self.quads.deinit(self.gpa);
        self.glyphs.deinit(self.gpa);
        self.verts.deinit(self.gpa);
        self.layers.deinit(self.gpa);
        self.clip_stack.deinit(self.gpa);
    }
    /// Limpa para o próximo quadro, mantendo a memória.
    pub fn reset(self: *Scene) void {
        self.quads.clearRetainingCapacity();
        self.glyphs.clearRetainingCapacity();
        self.verts.clearRetainingCapacity();
        self.layers.clearRetainingCapacity();
        self.clip_stack.clearRetainingCapacity();
        self.clip = .{ .x = -1e6, .y = -1e6, .w = 2e6, .h = 2e6 };
    }
    /// Começa uma camada nova: tudo o que vier depois fica por cima do que veio antes.
    pub fn newLayer(self: *Scene) !void {
        // A primeira camada começa no zero, mesmo que ninguém a tenha pedido.
        if (self.layers.items.len == 0) try self.layers.append(self.gpa, .{ .quads = 0, .glyphs = 0, .verts = 0 });
        try self.layers.append(self.gpa, .{
            .quads = @intCast(self.quads.items.len),
            .glyphs = @intCast(self.glyphs.items.len),
            .verts = @intCast(self.verts.items.len),
        });
    }
    pub fn pushClip(self: *Scene, r: Rect) !void {
        try self.clip_stack.append(self.gpa, self.clip);
        self.clip = self.clip.intersect(r);
    }
    pub fn popClip(self: *Scene) void {
        self.clip = self.clip_stack.pop().?;
    }

    pub const QuadOpts = struct {
        fill: Color = transparent,
        radius: f32 = 0,
        border: f32 = 0,
        border_color: Color = transparent,
    };
    pub fn addQuad(self: *Scene, r: Rect, o: QuadOpts) !void {
        if (r.w <= 0 or r.h <= 0) return;
        try self.quads.append(self.gpa, .{
            .rect = r.arr(),
            .fill = o.fill,
            .border_color = o.border_color,
            .clip = self.clip.arr(),
            .radius = o.radius,
            .border = o.border,
        });
    }
    /// Círculo de centro (cx, cy). Com `border` > 0 e preenchimento transparente vira um anel.
    pub fn addCircle(self: *Scene, cx: f32, cy: f32, radius: f32, o: QuadOpts) !void {
        var op = o;
        op.radius = radius;
        try self.addQuad(.{ .x = cx - radius, .y = cy - radius, .w = radius * 2, .h = radius * 2 }, op);
    }
    pub fn addGlyph(self: *Scene, r: Rect, uv: [4]f32, color: Color) !void {
        try self.glyphs.append(self.gpa, .{ .rect = r.arr(), .uv = uv, .color = color, .clip = self.clip.arr() });
    }
    pub fn addTriangle(self: *Scene, a: [2]f32, b: [2]f32, c: [2]f32, color: Color) !void {
        try self.verts.appendSlice(self.gpa, &.{
            .{ .pos = a, .color = color },
            .{ .pos = b, .color = color },
            .{ .pos = c, .color = color },
        });
    }
    /// Segmento com espessura: dois triângulos formando um retângulo orientado ao longo de a→b.
    /// Não gera nada se o comprimento for menor que 0,001.
    pub fn addLine(self: *Scene, a: [2]f32, b: [2]f32, thickness: f32, color: Color) !void {
        const dx = b[0] - a[0];
        const dy = b[1] - a[1];
        const len = @sqrt(dx * dx + dy * dy);
        if (len < 0.001) return;
        const h = thickness / 2;
        const nx = -dy / len * h;
        const ny = dx / len * h;
        const p0 = [2]f32{ a[0] + nx, a[1] + ny };
        const p1 = [2]f32{ a[0] - nx, a[1] - ny };
        const p2 = [2]f32{ b[0] - nx, b[1] - ny };
        const p3 = [2]f32{ b[0] + nx, b[1] + ny };
        try self.addTriangle(p0, p1, p2, color);
        try self.addTriangle(p0, p2, p3, color);
    }
    /// Anel de centro (cx, cy): círculo de raio `outer` com borda de espessura `outer - inner`, sem malha.
    pub fn addRing(self: *Scene, cx: f32, cy: f32, inner: f32, outer: f32, color: Color) !void {
        try self.addCircle(cx, cy, outer, .{ .border = outer - inner, .border_color = color });
    }
    /// Leque de triângulos a partir do primeiro ponto, qualquer que seja o sentido dos pontos.
    pub fn addConvexPolygon(self: *Scene, points: []const [2]f32, color: Color) !void {
        if (points.len < 3) return;
        var i: usize = 1;
        while (i + 1 < points.len) : (i += 1) {
            try self.addTriangle(points[0], points[i], points[i + 1], color);
        }
    }
    /// Seta de `from` até `to`: corpo por `addLine` e ponta triangular por `addConvexPolygon`.
    /// Não desenha nada se o comprimento for menor que 1.
    pub fn addArrow(self: *Scene, from: [2]f32, to: [2]f32, thickness: f32, color: Color) !void {
        const dx = to[0] - from[0];
        const dy = to[1] - from[1];
        const len = @sqrt(dx * dx + dy * dy);
        if (len < 1) return;
        const ux = dx / len;
        const uy = dy / len;
        const head = @min(thickness * 3.2, len);
        const half = head * 0.55;
        const base = [2]f32{ to[0] - ux * head, to[1] - uy * head };
        try self.addLine(from, base, thickness, color);
        try self.addConvexPolygon(&.{
            to,
            .{ base[0] - uy * half, base[1] + ux * half },
            .{ base[0] + uy * half, base[1] - ux * half },
        }, color);
    }
};

fn meshArea(verts: []const Vertex) f32 {
    var total: f32 = 0;
    var i: usize = 0;
    while (i + 2 < verts.len) : (i += 3) {
        const a = verts[i].pos;
        const b = verts[i + 1].pos;
        const c = verts[i + 2].pos;
        total += @abs((b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1])) / 2;
    }
    return total;
}

test "addLine gera dois triângulos com área comprimento × espessura" {
    var s = Scene.init(std.testing.allocator);
    defer s.deinit();
    try s.addLine(.{ 0, 0 }, .{ 3, 4 }, 2, .{ 1, 1, 1, 1 });
    try std.testing.expectEqual(@as(usize, 6), s.verts.items.len);
    try std.testing.expectApproxEqAbs(@as(f32, 10), meshArea(s.verts.items), 1e-3);
}

test "addLine com segmento nulo não gera vértices" {
    var s = Scene.init(std.testing.allocator);
    defer s.deinit();
    try s.addLine(.{ 5, 5 }, .{ 5, 5 }, 2, .{ 1, 1, 1, 1 });
    try std.testing.expectEqual(@as(usize, 0), s.verts.items.len);
}

// Feature: chess-studio-fase4-revisao-partida, Property 7: addLine gera área igual a comprimento × espessura para segmentos não degenerados
// **Validates: Requirements 1.11, 1.2**
test "propriedade: área de addLine = comprimento × espessura; degenerado não gera vértices" {
    var prng = std.Random.DefaultPrng.init(0x7A11_0007);
    const rnd = prng.random();
    const color: Color = .{ 1, 1, 1, 1 };
    var i: usize = 0;
    while (i < 200) : (i += 1) {
        var s = Scene.init(std.testing.allocator);
        defer s.deinit();
        const a = [2]f32{ rnd.float(f32) * 40 - 20, rnd.float(f32) * 40 - 20 };
        const thickness = 0.1 + rnd.float(f32) * 9.9;
        if (i % 2 == 0) {
            // Segmento não degenerado: comprimento entre 0,01 e 30.
            const len = 0.01 + rnd.float(f32) * 30;
            const ang = rnd.float(f32) * std.math.tau;
            const b = [2]f32{ a[0] + len * @cos(ang), a[1] + len * @sin(ang) };
            try s.addLine(a, b, thickness, color);
            const real = @sqrt((b[0] - a[0]) * (b[0] - a[0]) + (b[1] - a[1]) * (b[1] - a[1]));
            try std.testing.expectEqual(@as(usize, 6), s.verts.items.len);
            try std.testing.expectApproxEqAbs(real * thickness, meshArea(s.verts.items), 1e-3);
        } else {
            // Segmento degenerado: distância até 0,0009 (≤ 0,001).
            const len = rnd.float(f32) * 0.0009;
            const ang = rnd.float(f32) * std.math.tau;
            const b = [2]f32{ a[0] + len * @cos(ang), a[1] + len * @sin(ang) };
            try s.addLine(a, b, thickness, color);
            try std.testing.expectEqual(@as(usize, 0), s.verts.items.len);
        }
    }
}

test "addRing usa um quad com borda e nenhuma malha" {
    var s = Scene.init(std.testing.allocator);
    defer s.deinit();
    try s.addRing(10, 10, 6, 10, .{ 1, 0, 0, 1 });
    try std.testing.expectEqual(@as(usize, 1), s.quads.items.len);
    try std.testing.expectEqual(@as(usize, 0), s.verts.items.len);
    try std.testing.expectEqual(@as(f32, 4), s.quads.items[0].border);
    try std.testing.expectEqual(@as(f32, 10), s.quads.items[0].radius);
    try std.testing.expectEqual(@as(f32, 0), s.quads.items[0].fill[3]);
}

test "addConvexPolygon tem a mesma área com os pontos em ordem inversa" {
    var s = Scene.init(std.testing.allocator);
    defer s.deinit();
    const pts = [_][2]f32{ .{ 0, 0 }, .{ 4, 0 }, .{ 4, 3 }, .{ 0, 3 } };
    const rev = [_][2]f32{ .{ 0, 3 }, .{ 4, 3 }, .{ 4, 0 }, .{ 0, 0 } };
    try s.addConvexPolygon(&pts, .{ 1, 1, 1, 1 });
    try std.testing.expectEqual(@as(usize, 6), s.verts.items.len);
    const a = meshArea(s.verts.items);
    s.verts.clearRetainingCapacity();
    try s.addConvexPolygon(&rev, .{ 1, 1, 1, 1 });
    try std.testing.expectApproxEqAbs(a, meshArea(s.verts.items), 1e-4);
    try std.testing.expectApproxEqAbs(@as(f32, 12), a, 1e-4);
}

// Feature: chess-studio-fase4-revisao-partida, Property 8: addConvexPolygon tem a mesma área para a lista de pontos e para a lista invertida
// **Validates: Requirements 1.12**
test "propriedade: addConvexPolygon tem a mesma área com a lista invertida" {
    var prng = std.Random.DefaultPrng.init(0x7A11_0008);
    const rnd = prng.random();
    const color: Color = .{ 1, 1, 1, 1 };
    var i: usize = 0;
    while (i < 200) : (i += 1) {
        // Polígono convexo: pontos numa circunferência, com ângulos crescentes.
        const n = 3 + rnd.uintLessThan(usize, 6);
        const cx = rnd.float(f32) * 40 - 20;
        const cy = rnd.float(f32) * 40 - 20;
        const r = 1 + rnd.float(f32) * 19;
        var pts: [8][2]f32 = undefined;
        var rev: [8][2]f32 = undefined;
        const step = std.math.tau / @as(f32, @floatFromInt(n));
        const start = rnd.float(f32) * std.math.tau;
        for (0..n) |k| {
            // Sorteia o ângulo dentro da k-ésima fatia, para variar as formas sem perder a convexidade.
            const ang = start + step * (@as(f32, @floatFromInt(k)) + 0.1 + rnd.float(f32) * 0.8);
            pts[k] = .{ cx + r * @cos(ang), cy + r * @sin(ang) };
        }
        for (0..n) |k| rev[k] = pts[n - 1 - k];

        var s = Scene.init(std.testing.allocator);
        defer s.deinit();
        try s.addConvexPolygon(pts[0..n], color);
        const a = meshArea(s.verts.items);
        try std.testing.expectEqual(@as(usize, (n - 2) * 3), s.verts.items.len);
        s.verts.clearRetainingCapacity();
        try s.addConvexPolygon(rev[0..n], color);
        try std.testing.expectEqual(@as(usize, (n - 2) * 3), s.verts.items.len);
        try std.testing.expectApproxEqAbs(a, meshArea(s.verts.items), 1e-2);
    }
}

test "addArrow desenha corpo e ponta, e ignora seta menor que 1" {
    var s = Scene.init(std.testing.allocator);
    defer s.deinit();
    try s.addArrow(.{ 0, 0 }, .{ 0.5, 0 }, 1, .{ 1, 1, 1, 1 });
    try std.testing.expectEqual(@as(usize, 0), s.verts.items.len);
    try s.addArrow(.{ 0, 0 }, .{ 20, 0 }, 2, .{ 1, 1, 1, 1 });
    try std.testing.expectEqual(@as(usize, 9), s.verts.items.len);
    // corpo: (20 - 6,4) × 2; ponta: 6,4 × (2 × 0,55 × 6,4) / 2
    try std.testing.expectApproxEqAbs(@as(f32, 13.6 * 2 + 6.4 * 3.52), meshArea(s.verts.items), 1e-3);
}

test "recorte empilhado intersecta e restaura" {
    var s = Scene.init(std.testing.allocator);
    defer s.deinit();
    try s.pushClip(.{ .x = 0, .y = 0, .w = 100, .h = 100 });
    try s.pushClip(.{ .x = 50, .y = 50, .w = 100, .h = 100 });
    try std.testing.expectEqual(@as(f32, 50), s.clip.w);
    s.popClip();
    try std.testing.expectEqual(@as(f32, 100), s.clip.w);
}

test "a primeira camada explícita não descarta o que veio antes" {
    var s = Scene.init(std.testing.allocator);
    defer s.deinit();
    try s.addQuad(.{ .x = 0, .y = 0, .w = 10, .h = 10 }, .{});
    try s.newLayer();
    try s.addQuad(.{ .x = 0, .y = 0, .w = 10, .h = 10 }, .{});
    try std.testing.expectEqual(@as(usize, 2), s.layers.items.len);
    try std.testing.expectEqual(@as(u32, 0), s.layers.items[0].quads);
    try std.testing.expectEqual(@as(u32, 1), s.layers.items[1].quads);
}

test "recorte ativo é gravado em quads e glifos e deixa de valer após popClip" {
    var s = Scene.init(std.testing.allocator);
    defer s.deinit();
    const clip = Rect{ .x = 10, .y = 20, .w = 30, .h = 40 };
    try s.pushClip(clip);
    try s.addQuad(.{ .x = 0, .y = 0, .w = 5, .h = 5 }, .{});
    try s.addGlyph(.{ .x = 0, .y = 0, .w = 5, .h = 5 }, .{ 0, 0, 1, 1 }, .{ 1, 1, 1, 1 });
    try s.addRing(10, 10, 2, 4, .{ 1, 0, 0, 1 });
    s.popClip();
    try s.addQuad(.{ .x = 0, .y = 0, .w = 5, .h = 5 }, .{});

    try std.testing.expectEqualSlices(f32, &clip.arr(), &s.quads.items[0].clip);
    try std.testing.expectEqualSlices(f32, &clip.arr(), &s.glyphs.items[0].clip);
    try std.testing.expectEqualSlices(f32, &clip.arr(), &s.quads.items[1].clip);
    // Fora do recorte, o quad volta ao recorte amplo inicial.
    try std.testing.expectEqual(@as(f32, 2e6), s.quads.items[2].clip[2]);

    // reset descarta recortes pendentes.
    try s.pushClip(clip);
    s.reset();
    try std.testing.expectEqual(@as(f32, 2e6), s.clip.w);
    try std.testing.expectEqual(@as(usize, 0), s.clip_stack.items.len);
}
