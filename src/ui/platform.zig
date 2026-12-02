//! Janela, eventos e relógio pela SDL3. Sem janela (modo captura), só inicializa o vídeo.
const std = @import("std");
const c = @import("c");

pub const Button = enum { left, right, middle };

/// Trabalho que uma thread pede para a thread principal executar.
pub const Message = struct {
    run: *const fn (ctx: *anyopaque) void,
    ctx: *anyopaque,
};

/// Capacidade em bytes de um Event.text. Textos maiores são divididos por `splitUtf8`.
pub const max_text_bytes = 32;

/// Capacidade do caminho de um arquivo solto. Caminhos maiores são descartados sem emitir evento.
pub const max_drop_path_bytes = 4096;

/// Estado de Shift, Ctrl e Alt no momento de uma tecla.
pub const Mods = packed struct { shift: bool = false, ctrl: bool = false, alt: bool = false };

/// Evento de entrada já traduzido. Coordenadas em unidades lógicas da janela.
pub const Event = union(enum) {
    mouse_move: [2]f32,
    mouse_down: struct { pos: [2]f32, button: Button },
    mouse_up: struct { pos: [2]f32, button: Button },
    wheel: struct { pos: [2]f32, dy: f32 },
    key_down: struct { key: u32, repeat: bool, mods: Mods = .{} },
    /// Texto digitado (UTF-8 válido), com `len` bytes úteis em `bytes`.
    text: struct { bytes: [max_text_bytes]u8, len: u8 },
    resized,
    /// A escala de tela (pixels por unidade lógica) mudou de verdade (tolerância 0,01). Traz a nova escala sanitizada.
    scale_changed: f32,
    expose,
    quit,
    /// Caminho UTF-8 do arquivo solto sobre a janela. Válido até o próximo Event `drop_file`
    /// (a Platform alterna dois buffers, então o caminho anterior também sobrevive a um segundo evento).
    drop_file: []const u8,
    /// A janela perdeu o foco do sistema operacional (SDL_EVENT_WINDOW_FOCUS_LOST).
    focus_lost,
    /// Uma thread de trabalho pediu para a interface acordar, sem mensagem.
    wake,
    /// Mensagem de uma thread de trabalho, para ser executada na thread principal.
    message: Message,
};

pub const Platform = struct {
    window: ?*c.SDL_Window = null,
    wake_type: u32 = 0,
    /// A entrada de texto está ligada (evita chamar a SDL a cada quadro).
    text_input: bool = false,
    /// Guarda o caminho do último arquivo solto; dois buffers alternados para que o evento anterior continue válido.
    drop_bufs: [2][max_drop_path_bytes]u8 = undefined,
    drop_next: u1 = 0,
    /// Última escala já informada à interface; base para decidir se emite `scale_changed`.
    last_scale: f32 = 1,
    /// Com `--scale` fixo, a escala não segue o sistema e nenhum `scale_changed` é emitido.
    fixed_scale: bool = false,

    pub fn init(title: [:0]const u8, w: i32, h: i32, headless: bool) !Platform {
        if (!c.SDL_Init(c.SDL_INIT_VIDEO)) return sdlFail("SDL_Init");
        var p: Platform = .{};
        p.wake_type = c.SDL_RegisterEvents(1);
        if (!headless) {
            const flags: u64 = c.SDL_WINDOW_RESIZABLE | c.SDL_WINDOW_HIGH_PIXEL_DENSITY;
            p.window = c.SDL_CreateWindow(title.ptr, w, h, flags) orelse return sdlFail("SDL_CreateWindow");
            _ = c.SDL_SetWindowMinimumSize(p.window, 380, 480);
            setIcon(p.window);
            p.last_scale = p.scale();
        }
        return p;
    }

    /// Ícone da janela: RGBA bruto 128x128 embutido no binário (gerado de release/kiro-install-gui.svg).
    fn setIcon(win: ?*c.SDL_Window) void {
        const rgba = @embedFile("icon_rgba");
        const surf = c.SDL_CreateSurfaceFrom(128, 128, c.SDL_PIXELFORMAT_RGBA32, @constCast(@ptrCast(rgba.ptr)), 128 * 4) orelse return;
        defer c.SDL_DestroySurface(surf);
        _ = c.SDL_SetWindowIcon(win, surf);
    }
    pub fn deinit(self: *Platform) void {
        if (self.window) |win| c.SDL_DestroyWindow(win);
        c.SDL_Quit();
    }

    /// Tamanho da área de desenho em pixels físicos.
    pub fn pixelSize(self: *const Platform) [2]u32 {
        var w: c_int = 0;
        var h: c_int = 0;
        if (self.window) |win| _ = c.SDL_GetWindowSizeInPixels(win, &w, &h);
        return .{ @intCast(@max(w, 1)), @intCast(@max(h, 1)) };
    }

    /// Pixels físicos por unidade lógica (1 em tela comum, 2 em HiDPI).
    pub fn scale(self: *const Platform) f32 {
        if (self.window) |win| {
            const d = c.SDL_GetWindowPixelDensity(win);
            return sanitizeScale(d);
        }
        return 1;
    }

    /// Compara a escala atual com `last_scale`. Se mudou, atualiza `last_scale` e devolve o evento.
    pub fn checkScale(self: *Platform) ?Event {
        return scaleChange(&self.last_scale, self.scale(), self.fixed_scale);
    }

    pub fn setTitle(self: *Platform, title: [:0]const u8) void {
        if (self.window) |win| _ = c.SDL_SetWindowTitle(win, title.ptr);
    }

    /// Espera eventos por até `wait_ms` milissegundos (negativo bloqueia até chegar um) e anexa os que chegaram.
    pub fn poll(self: *Platform, gpa: std.mem.Allocator, out: *std.ArrayList(Event), wait_ms: i32) !void {
        var ev: c.SDL_Event = undefined;
        var have = false;
        if (wait_ms < 0) {
            have = c.SDL_WaitEvent(&ev);
        } else if (wait_ms > 0) {
            have = c.SDL_WaitEventTimeout(&ev, wait_ms);
        } else {
            have = c.SDL_PollEvent(&ev);
        }
        while (have) : (have = c.SDL_PollEvent(&ev)) {
            if (@as(u32, ev.type) == c.SDL_EVENT_TEXT_INPUT) {
                if (ev.text.text) |ptr| try appendText(gpa, out, std.mem.span(ptr));
            } else {
                if (self.translate(&ev)) |e| try out.append(gpa, e);
                const t: u32 = ev.type;
                if (t == c.SDL_EVENT_WINDOW_DISPLAY_SCALE_CHANGED or t == c.SDL_EVENT_WINDOW_PIXEL_SIZE_CHANGED) {
                    if (self.checkScale()) |e| try out.append(gpa, e);
                }
            }
        }
    }

    fn translate(self: *Platform, ev: *const c.SDL_Event) ?Event {
        const t: u32 = ev.type;
        if (t == self.wake_type) {
            if (ev.user.data1 != null and ev.user.data2 != null) {
                return .{ .message = .{ .run = @ptrFromInt(@intFromPtr(ev.user.data1)), .ctx = ev.user.data2.? } };
            }
            return .wake;
        }
        return switch (t) {
            c.SDL_EVENT_QUIT, c.SDL_EVENT_WINDOW_CLOSE_REQUESTED => .quit,
            c.SDL_EVENT_WINDOW_RESIZED, c.SDL_EVENT_WINDOW_PIXEL_SIZE_CHANGED => .resized,
            c.SDL_EVENT_WINDOW_EXPOSED => .expose,
            c.SDL_EVENT_MOUSE_MOTION => .{ .mouse_move = .{ ev.motion.x, ev.motion.y } },
            c.SDL_EVENT_WINDOW_FOCUS_LOST => blk: {
                self.captureMouse(false);
                break :blk .focus_lost;
            },
            c.SDL_EVENT_DROP_FILE => self.dropEvent(ev),
            c.SDL_EVENT_MOUSE_BUTTON_DOWN => self.mouseDown(ev),
            c.SDL_EVENT_MOUSE_BUTTON_UP => self.mouseUp(ev),
            c.SDL_EVENT_MOUSE_WHEEL => .{ .wheel = .{ .pos = .{ ev.wheel.mouse_x, ev.wheel.mouse_y }, .dy = ev.wheel.y } },
            c.SDL_EVENT_KEY_DOWN => .{ .key_down = .{ .key = ev.key.key, .repeat = ev.key.repeat, .mods = mods(ev.key.mod) } },
            else => null,
        };
    }

    fn mouseDown(self: *Platform, ev: *const c.SDL_Event) Event {
        const b = button(ev.button.button);
        if (b == .left) self.captureMouse(true);
        return .{ .mouse_down = .{ .pos = .{ ev.button.x, ev.button.y }, .button = b } };
    }

    fn mouseUp(self: *Platform, ev: *const c.SDL_Event) Event {
        const b = button(ev.button.button);
        if (b == .left) self.captureMouse(false);
        return .{ .mouse_up = .{ .pos = .{ ev.button.x, ev.button.y }, .button = b } };
    }

    /// Copia o caminho solto para um buffer da Platform; caminhos grandes demais são descartados.
    fn dropEvent(self: *Platform, ev: *const c.SDL_Event) ?Event {
        const ptr = ev.drop.data orelse return null;
        const path = std.mem.span(@as([*:0]const u8, @ptrCast(ptr)));
        if (!acceptDropPath(path.len)) return null;
        const buf = &self.drop_bufs[self.drop_next];
        self.drop_next +%= 1;
        @memcpy(buf[0..path.len], path);
        return .{ .drop_file = buf[0..path.len] };
    }

    /// Liga ou desliga a captura do ponteiro (o arrasto continua recebendo movimento fora da janela).
    pub fn captureMouse(self: *Platform, capture: bool) void {
        _ = self;
        _ = c.SDL_CaptureMouse(capture);
    }

    /// Pode ser chamada de qualquer thread: acorda o laço principal.
    pub fn wake(self: *const Platform) void {
        var ev = std.mem.zeroes(c.SDL_Event);
        ev.type = self.wake_type;
        _ = c.SDL_PushEvent(&ev);
    }

    /// Pode ser chamada de qualquer thread: pede para `run(ctx)` ser executada na thread principal,
    /// que também acorda se estiver dormindo.
    pub fn post(self: *const Platform, run: *const fn (ctx: *anyopaque) void, ctx: *anyopaque) void {
        var ev = std.mem.zeroes(c.SDL_Event);
        ev.type = self.wake_type;
        ev.user.type = self.wake_type;
        ev.user.data1 = @ptrFromInt(@intFromPtr(run));
        ev.user.data2 = ctx;
        _ = c.SDL_PushEvent(&ev);
    }

    /// Começa a receber `Event.text` (chamar quando um campo de texto ganha o foco).
    pub fn startTextInput(self: *Platform) void {
        if (self.text_input) return;
        self.text_input = true;
        if (self.window) |win| _ = c.SDL_StartTextInput(win);
    }

    /// Para de receber `Event.text` (chamar quando nenhum campo tem o foco).
    pub fn stopTextInput(self: *Platform) void {
        if (!self.text_input) return;
        self.text_input = false;
        if (self.window) |win| _ = c.SDL_StopTextInput(win);
    }

    /// Lê o texto da área de transferência para `buf` (truncado em fronteira UTF-8).
    /// Devolve texto vazio se não há texto.
    pub fn clipboardGet(self: *const Platform, buf: []u8) []const u8 {
        _ = self;
        if (!c.SDL_HasClipboardText()) return buf[0..0];
        const raw = c.SDL_GetClipboardText() orelse return buf[0..0];
        defer c.SDL_free(raw);
        const src = std.mem.span(@as([*:0]const u8, @ptrCast(raw)));
        return copyClamped(src, buf).text;
    }

    /// Lê a área de transferência para `buf` (cortado em fronteira UTF-8) e indica se o texto era maior que `buf`.
    pub fn clipboardGetLarge(self: *const Platform, buf: []u8) Clamped {
        _ = self;
        if (!c.SDL_HasClipboardText()) return .{ .text = buf[0..0], .truncated = false };
        const raw = c.SDL_GetClipboardText() orelse return .{ .text = buf[0..0], .truncated = false };
        defer c.SDL_free(raw);
        return copyClamped(std.mem.span(@as([*:0]const u8, @ptrCast(raw))), buf);
    }

    /// Grava `text` na área de transferência.
    pub fn clipboardSet(self: *const Platform, text: []const u8) void {
        _ = self;
        var tmp: [4096]u8 = undefined;
        if (text.len < tmp.len) {
            @memcpy(tmp[0..text.len], text);
            tmp[text.len] = 0;
            _ = c.SDL_SetClipboardText(@ptrCast(&tmp));
            return;
        }
        const z = std.heap.page_allocator.alloc(u8, text.len + 1) catch return;
        defer std.heap.page_allocator.free(z);
        @memcpy(z[0..text.len], text);
        z[text.len] = 0;
        _ = c.SDL_SetClipboardText(@ptrCast(z.ptr));
    }

    /// Shift está pressionado agora (o evento de mouse não traz modificadores).
    pub fn shiftHeld(self: *const Platform) bool {
        _ = self;
        return @as(u32, c.SDL_GetModState()) & c.SDL_KMOD_SHIFT != 0;
    }

    pub fn nowNs() u64 {
        return c.SDL_GetTicksNS();
    }
};

fn mods(m: c.SDL_Keymod) Mods {
    const v: u32 = m;
    return .{
        .shift = v & c.SDL_KMOD_SHIFT != 0,
        .ctrl = v & c.SDL_KMOD_CTRL != 0,
        .alt = v & c.SDL_KMOD_ALT != 0,
    };
}

/// Cópia local de `app/scale_cache.escalaMudou` (a camada ui não importa app).
fn escalaMudou(atlas_scale: f32, window_scale: f32) bool {
    return @abs(atlas_scale - window_scale) >= 0.01;
}

/// Cópia local de `app/scale_cache.sanitizeScale`: zero, negativa ou não finita vira 1.
fn sanitizeScale(raw: f32) f32 {
    if (!std.math.isFinite(raw) or raw <= 0) return 1;
    return raw;
}

/// Decide se emite `scale_changed`: nunca com escala fixa; senão só se `escalaMudou`.
/// Atualiza `last` ao emitir.
pub fn scaleChange(last: *f32, current: f32, fixed: bool) ?Event {
    if (fixed) return null;
    const cur = sanitizeScale(current);
    if (!escalaMudou(last.*, cur)) return null;
    last.* = cur;
    return .{ .scale_changed = cur };
}

fn isContinuation(b: u8) bool {
    return b & 0xC0 == 0x80;
}

/// Resultado de `copyClamped`: a fatia copiada (dentro do destino) e se a origem não coube inteira.
pub const Clamped = struct { text: []const u8, truncated: bool };

/// Copia o máximo de `src` que cabe em `dst`, cortando numa fronteira de caractere UTF-8.
/// Devolve a fatia copiada (dentro de `dst`) e se `src` era maior que `dst` (truncado).
pub fn copyClamped(src: []const u8, dst: []u8) Clamped {
    var n = @min(src.len, dst.len);
    while (n > 0 and n < src.len and isContinuation(src[n])) n -= 1;
    @memcpy(dst[0..n], src[0..n]);
    return .{ .text = dst[0..n], .truncated = n < src.len };
}

/// Decide se um caminho solto de `len` bytes cabe no limite; caminhos maiores são descartados.
pub fn acceptDropPath(len: usize) bool {
    return len <= max_drop_path_bytes;
}

/// Divide `text` em fatias de no máximo `max_len` bytes, cortando só em fronteiras de caractere UTF-8.
/// Concatenar as fatias reproduz `text`. Com `max_len` menor que o primeiro caractere, ele sai inteiro
/// (nunca corta no meio de um caractere nem trava).
pub fn splitUtf8(text: []const u8, max_len: usize, out: *std.ArrayList([]const u8), gpa: std.mem.Allocator) !void {
    std.debug.assert(max_len > 0);
    var i: usize = 0;
    while (i < text.len) {
        var end = @min(i + max_len, text.len);
        while (end < text.len and end > i and isContinuation(text[end])) end -= 1;
        if (end == i) { // caractere maior que max_len: entrega inteiro
            end = i + 1;
            while (end < text.len and isContinuation(text[end])) end += 1;
        }
        try out.append(gpa, text[i..end]);
        i = end;
    }
}

fn appendText(gpa: std.mem.Allocator, out: *std.ArrayList(Event), text: []const u8) !void {
    var parts: std.ArrayList([]const u8) = .empty;
    defer parts.deinit(gpa);
    try splitUtf8(text, max_text_bytes, &parts, gpa);
    for (parts.items) |part| {
        var e: Event = .{ .text = .{ .bytes = undefined, .len = @intCast(part.len) } };
        @memcpy(e.text.bytes[0..part.len], part);
        try out.append(gpa, e);
    }
}

fn button(b: u8) Button {
    return switch (b) {
        c.SDL_BUTTON_LEFT => .left,
        c.SDL_BUTTON_RIGHT => .right,
        else => .middle,
    };
}

pub fn sdlFail(what: []const u8) error{Sdl} {
    std.debug.print("erro: {s}: {s}\n", .{ what, c.SDL_GetError() });
    return error.Sdl;
}

test "splitUtf8 reproduz o texto e corta em fronteira de caractere" {
    const gpa = std.testing.allocator;
    const text = "aé€😀bç";
    var max: usize = 4;
    while (max <= text.len) : (max += 1) {
        var parts: std.ArrayList([]const u8) = .empty;
        defer parts.deinit(gpa);
        try splitUtf8(text, max, &parts, gpa);
        var total: usize = 0;
        for (parts.items) |p| {
            try std.testing.expect(p.len <= max);
            try std.testing.expect(std.unicode.utf8ValidateSlice(p));
            try std.testing.expectEqualStrings(text[total..][0..p.len], p);
            total += p.len;
        }
        try std.testing.expectEqual(text.len, total);
    }
}

test "splitUtf8 de texto vazio não produz fatias" {
    var parts: std.ArrayList([]const u8) = .empty;
    defer parts.deinit(std.testing.allocator);
    try splitUtf8("", 8, &parts, std.testing.allocator);
    try std.testing.expectEqual(@as(usize, 0), parts.items.len);
}

fn checkSplitRoundTrip(gpa: std.mem.Allocator, text: []const u8, max_len: usize) !void {
    var parts: std.ArrayList([]const u8) = .empty;
    defer parts.deinit(gpa);
    try splitUtf8(text, max_len, &parts, gpa);
    var total: usize = 0;
    for (parts.items) |p| {
        try std.testing.expect(p.len > 0);
        try std.testing.expect(std.unicode.utf8ValidateSlice(p));
        // Só excede max_len quando é um único caractere maior que max_len.
        if (p.len > max_len) {
            const n = try std.unicode.utf8ByteSequenceLength(p[0]);
            try std.testing.expectEqual(@as(usize, n), p.len);
        }
        try std.testing.expectEqualStrings(text[total..][0..p.len], p);
        total += p.len;
    }
    try std.testing.expectEqual(text.len, total);
}

// Feature: chess-studio-fase2-texto-foco-importar-online, Property 1: Divisão de texto em fronteiras UTF-8 é um round trip
// **Validates: Requirements 1.2**
test "Property 1: splitUtf8 é um round trip em fronteiras UTF-8" {
    const gpa = std.testing.allocator;

    // Casos de borda.
    try checkSplitRoundTrip(gpa, "", 1);
    try checkSplitRoundTrip(gpa, "", max_text_bytes);
    try checkSplitRoundTrip(gpa, "a", 1);
    try checkSplitRoundTrip(gpa, "😀", 1); // caractere maior que max_len
    try checkSplitRoundTrip(gpa, "😀😀", 3);
    try checkSplitRoundTrip(gpa, "€€€", 4);
    try checkSplitRoundTrip(gpa, "abc", 100);

    var prng = std.Random.DefaultPrng.init(0x5EED_0001);
    const rand = prng.random();
    var buf: [256]u8 = undefined;
    var case: usize = 0;
    while (case < 300) : (case += 1) {
        var len: usize = 0;
        const n_chars = rand.uintLessThan(usize, 40);
        var k: usize = 0;
        while (k < n_chars) : (k += 1) {
            const cp: u21 = switch (rand.uintLessThan(u8, 4)) {
                0 => rand.intRangeAtMost(u21, 0x00, 0x7F),
                1 => rand.intRangeAtMost(u21, 0x80, 0x7FF),
                2 => blk: {
                    const v = rand.intRangeAtMost(u21, 0x800, 0xFFFF);
                    break :blk if (v >= 0xD800 and v <= 0xDFFF) 0x20AC else v;
                },
                else => rand.intRangeAtMost(u21, 0x10000, 0x10FFFF),
            };
            len += try std.unicode.utf8Encode(cp, buf[len..]);
        }
        const max_len = rand.intRangeAtMost(usize, 1, 48);
        try checkSplitRoundTrip(gpa, buf[0..len], max_len);
    }
}

test "copyClamped corta em fronteira UTF-8 e sinaliza truncamento" {
    var buf: [8]u8 = undefined;
    const r1 = copyClamped("abc", &buf);
    try std.testing.expectEqualStrings("abc", r1.text);
    try std.testing.expect(!r1.truncated);
    const r2 = copyClamped("aé€€", buf[0..4]); // a(1) é(2) €(3): o € não cabe
    try std.testing.expectEqualStrings("aé", r2.text);
    try std.testing.expect(r2.truncated);
    const r3 = copyClamped("😀", buf[0..3]);
    try std.testing.expectEqual(@as(usize, 0), r3.text.len);
    try std.testing.expect(r3.truncated);
}

// Feature: chess-studio-fase3-editor-pgn, Property 2: Fatiar a área de transferência é um round trip com truncamento sinalizado em fronteira UTF-8
// **Validates: Requirements 1.5, 1.6**
test "Property 2: copyClamped é prefixo UTF-8 válido, com truncamento sinalizado em fronteira" {
    var prng = std.Random.DefaultPrng.init(0x5EED_0002);
    const rand = prng.random();
    var src_buf: [256]u8 = undefined;
    var dst_buf: [300]u8 = undefined;
    var case: usize = 0;
    while (case < 300) : (case += 1) {
        var len: usize = 0;
        const n_chars = rand.uintLessThan(usize, 60);
        var k: usize = 0;
        while (k < n_chars) : (k += 1) {
            const cp: u21 = switch (rand.uintLessThan(u8, 4)) {
                0 => rand.intRangeAtMost(u21, 0x00, 0x7F),
                1 => rand.intRangeAtMost(u21, 0x80, 0x7FF),
                2 => blk: {
                    const v = rand.intRangeAtMost(u21, 0x800, 0xFFFF);
                    break :blk if (v >= 0xD800 and v <= 0xDFFF) 0x20AC else v;
                },
                else => rand.intRangeAtMost(u21, 0x10000, 0x10FFFF),
            };
            len += try std.unicode.utf8Encode(cp, src_buf[len..]);
        }
        const src = src_buf[0..len];
        const dst_len = rand.intRangeAtMost(usize, 1, 300);
        const r = copyClamped(src, dst_buf[0..dst_len]);

        try std.testing.expect(std.unicode.utf8ValidateSlice(r.text));
        try std.testing.expect(r.text.len <= dst_len);
        try std.testing.expect(std.mem.startsWith(u8, src, r.text));
        if (len <= dst_len) {
            try std.testing.expectEqualStrings(src, r.text);
            try std.testing.expect(!r.truncated);
        } else {
            try std.testing.expect(r.truncated);
            // Termina numa fronteira de caractere e é o maior prefixo que cabe.
            try std.testing.expect(!isContinuation(src[r.text.len]));
            const next_len = std.unicode.utf8ByteSequenceLength(src[r.text.len]) catch unreachable;
            try std.testing.expect(r.text.len + next_len > dst_len);
        }
    }
}

test "acceptDropPath aceita até max_drop_path_bytes" {
    try std.testing.expect(acceptDropPath(0));
    try std.testing.expect(acceptDropPath(max_drop_path_bytes));
    try std.testing.expect(!acceptDropPath(max_drop_path_bytes + 1));
}

test "scaleChange emite só quando a escala mudou e atualiza last_scale" {
    var last: f32 = 1;
    try std.testing.expect(scaleChange(&last, 1.005, false) == null);
    const e = scaleChange(&last, 2, false).?;
    try std.testing.expectEqual(@as(f32, 2), e.scale_changed);
    try std.testing.expectEqual(@as(f32, 2), last);
    try std.testing.expect(scaleChange(&last, 2, false) == null);
    try std.testing.expectEqual(@as(f32, 1), scaleChange(&last, 0, false).?.scale_changed);
}

test "scaleChange com escala fixa nunca emite" {
    var last: f32 = 1;
    try std.testing.expect(scaleChange(&last, 2, true) == null);
    try std.testing.expectEqual(@as(f32, 1), last);
}
