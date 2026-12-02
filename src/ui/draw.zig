//! Desenho em modo imediato sobre `Scene` e `TextSystem`. Sem árvore de elementos: a tela é uma função
//! que, a cada quadro, diz onde pôr retângulos e texto. O que precisa lembrar entre quadros (as áreas
//! clicáveis do quadro anterior e o botão apertado) fica em `Ui`.
const std = @import("std");
const scene_mod = @import("scene.zig");
const text_mod = @import("text.zig");
const platform = @import("platform.zig");
const Scene = scene_mod.Scene;
const Rect = scene_mod.Rect;
const Color = scene_mod.Color;
const rgb = scene_mod.rgb;

pub const theme = struct {
    pub const bg = rgb(0x0e, 0x0e, 0x13);
    pub const card = rgb(0x17, 0x17, 0x1f);
    pub const border = rgb(0x2a, 0x2a, 0x37);
    pub const text = rgb(0xec, 0xec, 0xf2);
    pub const dim = rgb(0x9a, 0x9a, 0xaa);
    pub const faint = rgb(0x5d, 0x5d, 0x6c);
    pub const accent = rgb(0x90, 0x46, 0xff);
    pub const accent_hover = rgb(0xa5, 0x68, 0xff);
    pub const accent_down = rgb(0x7a, 0x32, 0xe6);
    pub const neutral = rgb(0x26, 0x26, 0x32);
    pub const neutral_hover = rgb(0x31, 0x31, 0x40);
    pub const neutral_down = rgb(0x1d, 0x1d, 0x27);
    pub const green = rgb(0x4a, 0xde, 0x80);
    pub const amber = rgb(0xfb, 0xbf, 0x24);
    pub const red = rgb(0xf8, 0x71, 0x71);
    pub const on_accent = rgb(0xff, 0xff, 0xff);
    pub const disabled_fill = rgb(0x1f, 0x1f, 0x29);
};

pub fn alpha(c: Color, a: f32) Color {
    return .{ c[0], c[1], c[2], a };
}

const Hit = struct { id: []const u8, rect: Rect, enabled: bool };

pub const ButtonStyle = enum { primary, secondary };

pub const Ui = struct {
    gpa: std.mem.Allocator,
    scene: *Scene,
    ts: *text_mod.TextSystem,
    scale: f32 = 1,
    mouse: [2]f32 = .{ -1, -1 },
    prev: std.ArrayList(Hit) = .empty,
    cur: std.ArrayList(Hit) = .empty,
    pressed: ?[]const u8 = null,
    clicked: ?[]const u8 = null,

    pub fn init(gpa: std.mem.Allocator, scene: *Scene, ts: *text_mod.TextSystem) Ui {
        return .{ .gpa = gpa, .scene = scene, .ts = ts };
    }

    pub fn deinit(self: *Ui) void {
        self.prev.deinit(self.gpa);
        self.cur.deinit(self.gpa);
    }

    /// As áreas registradas durante o quadro passam a valer para os eventos do próximo.
    pub fn beginFrame(self: *Ui) void {
        std.mem.swap(std.ArrayList(Hit), &self.prev, &self.cur);
        self.cur.clearRetainingCapacity();
    }

    fn hitAt(self: *const Ui, pos: [2]f32) ?Hit {
        var i = self.prev.items.len;
        while (i > 0) {
            i -= 1;
            const h = self.prev.items[i];
            if (h.enabled and h.rect.contains(pos[0], pos[1])) return h;
        }
        return null;
    }

    pub fn rectOf(self: *const Ui, id: []const u8) ?Rect {
        for (self.prev.items) |h| if (std.mem.eql(u8, h.id, id)) return h.rect;
        return null;
    }

    /// Alimenta o estado de ponteiro. Um clique só vale se o botão foi apertado e solto sobre o mesmo id.
    pub fn event(self: *Ui, ev: platform.Event) void {
        switch (ev) {
            .mouse_move => |p| self.mouse = p,
            .mouse_down => |d| {
                self.mouse = d.pos;
                if (d.button != .left) return;
                self.pressed = if (self.hitAt(d.pos)) |h| h.id else null;
            },
            .mouse_up => |d| {
                self.mouse = d.pos;
                if (d.button != .left) return;
                const was = self.pressed;
                self.pressed = null;
                if (was) |id| {
                    if (self.hitAt(d.pos)) |h| {
                        if (std.mem.eql(u8, h.id, id)) self.clicked = id;
                    }
                }
            },
            .focus_lost => self.pressed = null,
            else => {},
        }
    }

    pub fn takeClick(self: *Ui) ?[]const u8 {
        const c = self.clicked;
        self.clicked = null;
        return c;
    }

    // ------------------------------------------------------------ primitivas

    pub fn panel(self: *Ui, r: Rect, fill: Color, border: Color, radius: f32) !void {
        try self.scene.addQuad(r, .{ .fill = fill, .radius = radius, .border = if (border[3] > 0) 1 else 0, .border_color = border });
    }

    fn snap(self: *const Ui, v: f32) f32 {
        return @round(v * self.scale) / self.scale;
    }

    pub fn lineHeight(self: *Ui, size: f32) f32 {
        return self.ts.metrics(size).height;
    }

    /// Texto numa linha, com o topo da linha em `y`. Devolve a largura desenhada.
    pub fn text(self: *Ui, x: f32, y: f32, size: f32, color: Color, s: []const u8) !f32 {
        const m = self.ts.metrics(size);
        const baseline = y + m.ascent;
        var pen = x;
        var it = std.unicode.Utf8View.initUnchecked(s).iterator();
        while (it.nextCodepoint()) |cp| {
            const g = self.ts.glyph(size, cp) catch continue;
            if (!g.empty) {
                try self.scene.addGlyph(.{
                    .x = self.snap(pen + g.left),
                    .y = self.snap(baseline - g.top),
                    .w = g.w,
                    .h = g.h,
                }, g.uv, color);
            }
            pen += g.advance;
        }
        return pen - x;
    }

    pub const Align = enum { start, center, end };

    /// Texto numa caixa: centrado na vertical, cortado com ".." se não couber.
    pub fn textIn(self: *Ui, r: Rect, size: f32, color: Color, s: []const u8, al: Align) !void {
        var buf: [512]u8 = undefined;
        const shown = self.ts.fit(size, s, r.w, &buf);
        const w = self.ts.measure(size, shown);
        const x = switch (al) {
            .start => r.x,
            .center => r.x + (r.w - w) / 2,
            .end => r.x + r.w - w,
        };
        const m = self.ts.metrics(size);
        _ = try self.text(x, r.y + (r.h - m.height) / 2, size, color, shown);
    }

    /// Quebra `s` em linhas de até `max_w` e desenha. Devolve a altura usada.
    pub fn paragraph(self: *Ui, x: f32, y: f32, max_w: f32, size: f32, color: Color, s: []const u8) !f32 {
        const lh = self.ts.metrics(size).height;
        var yy = y;
        var start: usize = 0;
        while (start < s.len) {
            var end = start;
            var last_space: ?usize = null;
            var w: f32 = 0;
            while (end < s.len) {
                const n = std.unicode.utf8ByteSequenceLength(s[end]) catch 1;
                const next = @min(end + n, s.len);
                const cp = std.unicode.utf8Decode(s[end..next]) catch '?';
                const g = self.ts.glyph(size, cp) catch break;
                if (w + g.advance > max_w and end > start) break;
                if (cp == ' ') last_space = end;
                w += g.advance;
                end = next;
            }
            var brk = end;
            if (end < s.len) {
                if (last_space) |sp| brk = sp;
            }
            _ = try self.text(x, yy, size, color, s[start..brk]);
            yy += lh;
            start = brk;
            while (start < s.len and s[start] == ' ') start += 1;
        }
        return yy - y;
    }

    /// Altura que `paragraph` usaria, sem desenhar.
    pub fn paragraphHeight(self: *Ui, max_w: f32, size: f32, s: []const u8) f32 {
        const lh = self.ts.metrics(size).height;
        var lines: f32 = 0;
        var start: usize = 0;
        while (start < s.len) {
            var end = start;
            var last_space: ?usize = null;
            var w: f32 = 0;
            while (end < s.len) {
                const n = std.unicode.utf8ByteSequenceLength(s[end]) catch 1;
                const next = @min(end + n, s.len);
                const cp = std.unicode.utf8Decode(s[end..next]) catch '?';
                const g = self.ts.glyph(size, cp) catch break;
                if (w + g.advance > max_w and end > start) break;
                if (cp == ' ') last_space = end;
                w += g.advance;
                end = next;
            }
            var brk = end;
            if (end < s.len) {
                if (last_space) |sp| brk = sp;
            }
            lines += 1;
            start = brk;
            while (start < s.len and s[start] == ' ') start += 1;
        }
        return lines * lh;
    }

    // ------------------------------------------------------------ componentes

    pub fn button(self: *Ui, id: []const u8, r: Rect, label: []const u8, style: ButtonStyle, enabled: bool) !void {
        try self.cur.append(self.gpa, .{ .id = id, .rect = r, .enabled = enabled });
        const hovered = enabled and r.contains(self.mouse[0], self.mouse[1]);
        const down = enabled and self.pressed != null and std.mem.eql(u8, self.pressed.?, id) and hovered;
        const fill: Color = if (!enabled) theme.disabled_fill else switch (style) {
            .primary => if (down) theme.accent_down else if (hovered) theme.accent_hover else theme.accent,
            .secondary => if (down) theme.neutral_down else if (hovered) theme.neutral_hover else theme.neutral,
        };
        const fg: Color = if (!enabled) theme.faint else if (style == .primary) theme.on_accent else theme.text;
        try self.panel(r, fill, if (style == .secondary and enabled) theme.border else scene_mod.transparent, 8);
        try self.textIn(.{ .x = r.x + 12, .y = r.y, .w = r.w - 24, .h = r.h }, 15, fg, label, .center);
    }

    pub fn chip(self: *Ui, right: f32, y: f32, color: Color, label: []const u8) !void {
        const size: f32 = 12;
        const w = self.ts.measure(size, label) + 20;
        const r: Rect = .{ .x = right - w, .y = y, .w = w, .h = 22 };
        try self.panel(r, alpha(color, 0.16), alpha(color, 0.5), 11);
        try self.textIn(r, size, color, label, .center);
    }

    /// Barra de progresso. `frac` nulo desenha um trecho que corre, para quando não há total conhecido.
    pub fn progressBar(self: *Ui, r: Rect, frac: ?f32, t_ms: u64) !void {
        try self.panel(r, theme.neutral, scene_mod.transparent, r.h / 2);
        if (frac) |f| {
            const w = r.w * std.math.clamp(f, 0, 1);
            if (w >= r.h) try self.panel(.{ .x = r.x, .y = r.y, .w = w, .h = r.h }, theme.accent, scene_mod.transparent, r.h / 2);
        } else {
            const seg = r.w * 0.28;
            const phase = @as(f32, @floatFromInt(t_ms % 1400)) / 1400;
            const x = r.x - seg + (r.w + seg) * phase;
            const x0 = @max(x, r.x);
            const x1 = @min(x + seg, r.x + r.w);
            if (x1 > x0) try self.panel(.{ .x = x0, .y = r.y, .w = x1 - x0, .h = r.h }, theme.accent, scene_mod.transparent, r.h / 2);
        }
    }

    pub const StepState = enum { pending, active, done };

    /// Marcador de etapa: círculo cinza, anel roxo ou círculo verde com um visto.
    pub fn stepMarker(self: *Ui, cx: f32, cy: f32, st: StepState) !void {
        switch (st) {
            .pending => try self.scene.addRing(cx, cy, 6, 8, theme.faint),
            .active => {
                try self.scene.addRing(cx, cy, 6, 8, theme.accent);
                try self.scene.addCircle(cx, cy, 3.5, .{ .fill = theme.accent });
            },
            .done => {
                try self.scene.addCircle(cx, cy, 8, .{ .fill = theme.green });
                try self.scene.addLine(.{ cx - 3.6, cy + 0.2 }, .{ cx - 1, cy + 3 }, 1.8, theme.bg);
                try self.scene.addLine(.{ cx - 1, cy + 3 }, .{ cx + 4, cy - 2.8 }, 1.8, theme.bg);
            },
        }
    }
};
