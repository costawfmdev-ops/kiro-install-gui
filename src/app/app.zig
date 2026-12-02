//! Estado e telas do instalador. Uma tela só: versões, destino, ação, andamento e registro.
const std = @import("std");
const core = @import("core");
const install = core.install;
const feed = core.feed;
const Stage = core.sink.Stage;
const draw = @import("../ui/draw.zig");
const platform = @import("../ui/platform.zig");
const scene_mod = @import("../ui/scene.zig");
const job_mod = @import("job.zig");
const Job = job_mod.Job;
const Ui = draw.Ui;
const theme = draw.theme;
const Rect = scene_mod.Rect;

const View = struct {
    installed: ?[]const u8,
    release: feed.Release,
    status: install.Status,
};

const BannerKind = enum { none, ok, err, info };

const Banner = struct {
    kind: BannerKind = .none,
    buf: [360]u8 = undefined,
    len: usize = 0,

    fn set(self: *Banner, kind: BannerKind, comptime fmt: []const u8, args: anytype) void {
        const s = std.fmt.bufPrint(&self.buf, fmt, args) catch self.buf[0..];
        self.len = s.len;
        self.kind = kind;
    }
    fn text(self: *const Banner) []const u8 {
        return self.buf[0..self.len];
    }
};

/// Dados para iniciar o helper privilegiado; nulo desliga a elevação (testes).
pub const Elevation = struct {
    exe_path: []const u8,
    environ: *const core.elevate.Environ,
    already_root: bool,
};

pub const App = struct {
    gpa: std.mem.Allocator,
    io: std.Io,
    plat: *const platform.Platform,
    cfg: install.Config,
    /// Raiz da sandbox, ou nulo quando o instalador aponta para o sistema de verdade.
    sandbox_root: ?[]const u8,
    ui: *Ui,

    check_job: ?*Job = null,
    check_handled: bool = true,
    job: ?*Job = null,
    job_handled: bool = true,

    view_arena: std.heap.ArenaAllocator,
    view: ?View = null,
    banner: Banner = .{},
    local_archive: ?[]u8 = null,
    quit: bool = false,
    /// Como pedir privilégio só para o passo final de escrita; nulo desliga a elevação.
    elevation: ?Elevation = null,

    pub fn init(
        gpa: std.mem.Allocator,
        io: std.Io,
        plat: *const platform.Platform,
        ui: *Ui,
        cfg: install.Config,
        sandbox_root: ?[]const u8,
    ) App {
        return .{
            .gpa = gpa,
            .io = io,
            .plat = plat,
            .ui = ui,
            .cfg = cfg,
            .sandbox_root = sandbox_root,
            .view_arena = .init(gpa),
        };
    }

    pub fn deinit(self: *App) void {
        self.cancelAndJoin();
        if (self.check_job) |j| j.destroy();
        if (self.job) |j| j.destroy();
        self.view_arena.deinit();
        if (self.local_archive) |p| self.gpa.free(p);
    }

    fn cancelAndJoin(self: *App) void {
        if (self.job) |j| j.requestCancel();
        if (self.check_job) |j| j.requestCancel();
        if (self.job) |j| if (j.thread) |t| {
            t.join();
            j.thread = null;
        };
        if (self.check_job) |j| if (j.thread) |t| {
            t.join();
            j.thread = null;
        };
    }

    fn wakeCb(ctx: *const anyopaque) void {
        const plat: *const platform.Platform = @ptrCast(@alignCast(ctx));
        plat.wake();
    }

    pub fn checking(self: *const App) bool {
        return if (self.check_job) |j| j.running() else false;
    }

    pub fn working(self: *const App) bool {
        return if (self.job) |j| j.running() else false;
    }

    /// Verdadeiro quando a tela tem animação e precisa de quadros contínuos.
    pub fn animating(self: *const App) bool {
        return self.checking() or self.working();
    }

    /// Nada rodando em segundo plano.
    pub fn idle(self: *const App) bool {
        return !self.checking() and !self.working() and self.check_handled and self.job_handled;
    }

    pub fn startCheck(self: *App) void {
        if (self.checking() or self.working()) return;
        if (self.check_job) |j| j.destroy();
        self.check_job = Job.start(.{
            .kind = .check,
            .io = self.io,
            .gpa = self.gpa,
            .cfg = self.cfg,
            .wake_ctx = self.plat,
            .wake_fn = wakeCb,
        }) catch {
            self.check_job = null;
            self.banner.set(.err, "Sem memória para iniciar a consulta.", .{});
            return;
        };
        self.check_handled = false;
    }

    /// Decide se o passo final de escrita precisa do helper privilegiado. `error.NoElevationTool` e
    /// `error.NoAskpass` avisam antes de baixar qualquer coisa.
    fn chooseHelper(self: *App) error{ NoElevationTool, NoAskpass }!?job_mod.Helper {
        const e = self.elevation orelse return null;
        const in_sandbox = self.sandbox_root != null;
        const needs = !in_sandbox and !e.already_root and
            (install.needsElevation(self.io, self.cfg.install_dir, self.cfg.bin_link) or
                install.desktopNeedsElevation(self.io, self.cfg.desktop_file));
        if (!core.elevate.shouldElevate(in_sandbox, e.already_root, needs)) return null;
        var tmp: std.heap.ArenaAllocator = .init(self.gpa);
        defer tmp.deinit();
        const sel = core.elevate.chooseTool(self.io, tmp.allocator(), e.environ.get("PATH") orelse "", e.environ);
        if (sel.tool == .none) return if (sel.sudo_without_askpass) error.NoAskpass else error.NoElevationTool;
        // `sel.askpass` aponta para o ambiente ou para uma constante, não para `tmp`.
        return .{ .exe_path = e.exe_path, .sel = sel, .environ = e.environ };
    }

    fn startInstall(self: *App, kind: job_mod.Kind) void {
        if (self.working()) return;
        const helper = self.chooseHelper() catch |err| {
            self.banner.set(.err, "{s}", .{install.describe(err)});
            return;
        };
        if (self.job) |j| j.destroy();
        self.job = null;
        var cfg = self.cfg;
        cfg.force = true;
        self.job = Job.start(.{
            .kind = kind,
            .io = self.io,
            .gpa = self.gpa,
            .cfg = cfg,
            .wake_ctx = self.plat,
            .wake_fn = wakeCb,
            .release = if (kind == .install_release) (if (self.view) |v| v.release else null) else null,
            .archive = if (kind == .install_archive) self.local_archive else null,
            .helper = helper,
        }) catch {
            self.banner.set(.err, "Sem memória para iniciar a instalação.", .{});
            return;
        };
        self.job_handled = false;
        self.banner.kind = .none;
    }

    /// Eventos que não são de ponteiro: arquivos soltos e fechamento.
    pub fn event(self: *App, ev: platform.Event) void {
        self.ui.event(ev);
        switch (ev) {
            .quit => self.quit = true,
            .drop_file => |path| self.dropped(path),
            else => {},
        }
    }

    fn dropped(self: *App, path: []const u8) void {
        if (self.working()) return;
        if (!std.mem.endsWith(u8, path, ".tar.gz") and !std.mem.endsWith(u8, path, ".tgz")) {
            self.banner.set(.err, "Só aceito arquivos .tar.gz. Recebi: {s}", .{std.fs.path.basename(path)});
            return;
        }
        const copy = self.gpa.dupe(u8, path) catch return;
        if (self.local_archive) |old| self.gpa.free(old);
        self.local_archive = copy;
        self.banner.kind = .none;
    }

    /// Chamado a cada volta do laço: executa cliques e recolhe o resultado dos trabalhos que terminaram.
    pub fn update(self: *App) void {
        if (self.ui.takeClick()) |id| self.clicked(id);
        if (!self.check_handled) if (self.check_job) |j| if (!j.running()) self.checkFinished(j);
        if (!self.job_handled) if (self.job) |j| if (!j.running()) self.installFinished(j);
    }

    fn clicked(self: *App, id: []const u8) void {
        if (std.mem.eql(u8, id, "install")) {
            self.startInstall(.install_release);
        } else if (std.mem.eql(u8, id, "install-local")) {
            self.startInstall(.install_archive);
        } else if (std.mem.eql(u8, id, "discard")) {
            if (self.local_archive) |p| self.gpa.free(p);
            self.local_archive = null;
        } else if (std.mem.eql(u8, id, "recheck")) {
            self.banner.kind = .none;
            self.startCheck();
        } else if (std.mem.eql(u8, id, "cancel")) {
            if (self.job) |j| j.requestCancel();
        } else if (std.mem.eql(u8, id, "quit")) {
            self.quit = true;
        }
    }

    fn lastLine(j: *const Job) []const u8 {
        const n = j.lineCount();
        return if (n == 0) "" else j.line(n - 1);
    }

    fn checkFinished(self: *App, j: *Job) void {
        self.check_handled = true;
        if (j.check_result) |c| {
            _ = self.view_arena.reset(.retain_capacity);
            const a = self.view_arena.allocator();
            self.view = .{
                .installed = if (c.installed) |i| a.dupe(u8, i) catch null else null,
                .release = .{
                    .version = a.dupe(u8, c.latest.version) catch "",
                    .url = a.dupe(u8, c.latest.url) catch "",
                },
                .status = c.status,
            };
        } else {
            self.view = null;
            const detail = lastLine(j);
            self.banner.set(.err, "{s}{s}{s}", .{
                install.describe(j.err orelse error.Unexpected),
                if (detail.len > 0) " " else "",
                detail,
            });
        }
    }

    fn installFinished(self: *App, j: *Job) void {
        self.job_handled = true;
        switch (j.state.load(.acquire)) {
            .done => {
                const v = if (self.view) |v| v.release.version else "";
                if (j.kind == .install_archive) {
                    self.banner.set(.ok, "Pacote instalado em {s}.", .{self.cfg.install_dir});
                    if (self.local_archive) |p| self.gpa.free(p);
                    self.local_archive = null;
                } else {
                    self.banner.set(.ok, "Kiro {s} instalado em {s}.", .{ v, self.cfg.install_dir });
                }
            },
            .canceled => self.banner.set(.info, "{s}", .{install.describe(error.Canceled)}),
            .failed => {
                // Falha de autorização: a última linha do registro é de outra etapa, não ajuda.
                const err = j.err orelse error.Unexpected;
                const detail = if (err == error.ElevationCancelled or err == error.ElevationFailed) "" else lastLine(j);
                self.banner.set(.err, "{s}{s}{s}", .{
                    install.describe(j.err orelse error.Unexpected),
                    if (detail.len > 0) " " else "",
                    detail,
                });
            },
            .running => unreachable,
        }
        // O estado em disco mudou (ou não): relê a versão instalada.
        self.startCheck();
    }

    pub fn rectOf(self: *const App, id: []const u8) ?Rect {
        return self.ui.rectOf(id);
    }

    // ------------------------------------------------------------ desenho

    pub fn paint(self: *App, w: f32, h: f32, t_ms: u64) !void {
        const ui = self.ui;
        ui.beginFrame();

        const pad: f32 = 24;
        const cw = @min(w - 2 * pad, 620);
        const x = (w - cw) / 2;
        var y: f32 = 22;

        // Cabeçalho
        _ = try ui.text(x, y, 26, theme.text, "Instalador do Kiro");
        if (self.sandbox_root != null) try ui.chip(x + cw, y + 8, theme.amber, "SANDBOX");
        y += ui.lineHeight(26) + 2;
        const sub = if (self.sandbox_root) |r| r else "Instala e atualiza o Kiro IDE neste computador";
        try ui.textIn(.{ .x = x, .y = y, .w = cw, .h = ui.lineHeight(13) }, 13, theme.dim, sub, .start);
        y += ui.lineHeight(13) + 18;

        y = try self.paintVersions(x, y, cw);
        y += 12;
        y = try self.paintTarget(x, y, cw);
        y += 12;

        if (self.banner.kind != .none) y = try self.paintBanner(x, y, cw) + 12;

        if (self.working()) {
            y = try self.paintProgress(x, y, cw, t_ms) + 12;
        } else {
            y = try self.paintActions(x, y, cw) + 12;
        }

        const footer_h: f32 = 22;
        try self.paintLog(x, y, cw, h - y - footer_h - 10);
        try ui.textIn(.{ .x = x, .y = h - footer_h - 6, .w = cw, .h = footer_h }, 12, theme.faint, "Arraste um arquivo .tar.gz para cá para instalar um pacote local", .center);
    }

    fn card(self: *App, x: f32, y: f32, w: f32, h: f32, title: []const u8) !void {
        try self.ui.panel(.{ .x = x, .y = y, .w = w, .h = h }, theme.card, theme.border, 12);
        _ = try self.ui.text(x + 16, y + 12, 12, theme.dim, title);
    }

    fn row(self: *App, x: f32, y: f32, w: f32, label: []const u8, value: []const u8, color: scene_mod.Color) !void {
        const ui = self.ui;
        const lh = ui.lineHeight(14);
        _ = try ui.text(x + 16, y, 14, theme.dim, label);
        try ui.textIn(.{ .x = x + 130, .y = y, .w = w - 146, .h = lh }, 14, color, value, .start);
    }

    fn paintVersions(self: *App, x: f32, y: f32, w: f32) !f32 {
        const ui = self.ui;
        const lh = ui.lineHeight(14);
        const h: f32 = 12 + ui.lineHeight(12) + 12 + (lh + 10) * 2 + 6;
        try self.card(x, y, w, h, "VERSÃO");

        const status: struct { text: []const u8, color: scene_mod.Color } = if (self.checking())
            .{ .text = "Verificando…", .color = theme.dim }
        else if (self.view) |v| switch (v.status) {
            .not_installed => .{ .text = "Não instalado", .color = theme.amber },
            .update_available => .{ .text = "Atualização disponível", .color = theme.accent_hover },
            .up_to_date => .{ .text = "Atualizado", .color = theme.green },
        } else .{ .text = "Sem resposta", .color = theme.red };
        try ui.chip(x + w - 16, y + 10, status.color, status.text);

        var ry = y + 12 + ui.lineHeight(12) + 12;
        const installed = if (self.view) |v| (v.installed orelse "não instalado") else "—";
        const latest = if (self.view) |v| v.release.version else "—";
        try self.row(x, ry, w, "Instalada", installed, theme.text);
        ry += lh + 10;
        try self.row(x, ry, w, "Mais recente", latest, theme.text);
        return y + h;
    }

    fn paintTarget(self: *App, x: f32, y: f32, w: f32) !f32 {
        const ui = self.ui;
        const lh = ui.lineHeight(14);
        const h: f32 = 12 + ui.lineHeight(12) + 12 + (lh + 10) * 3 + 6;
        try self.card(x, y, w, h, "DESTINO");
        var ry = y + 12 + ui.lineHeight(12) + 12;
        try self.row(x, ry, w, "Pasta", self.cfg.install_dir, theme.text);
        ry += lh + 10;
        try self.row(x, ry, w, "Comando", self.cfg.bin_link, theme.text);
        ry += lh + 10;
        try self.row(x, ry, w, "Atalho", self.cfg.desktop_file, theme.text);
        return y + h;
    }

    fn paintBanner(self: *App, x: f32, y: f32, w: f32) !f32 {
        const ui = self.ui;
        const color = switch (self.banner.kind) {
            .ok => theme.green,
            .err => theme.red,
            else => theme.dim,
            // `none` não chega aqui.
        };
        const th = ui.paragraphHeight(w - 32, 14, self.banner.text());
        const h = th + 24;
        try ui.panel(.{ .x = x, .y = y, .w = w, .h = h }, draw.alpha(color, 0.12), draw.alpha(color, 0.45), 10);
        _ = try ui.paragraph(x + 16, y + 12, w - 32, 14, theme.text, self.banner.text());
        return y + h;
    }

    fn paintActions(self: *App, x: f32, y: f32, w: f32) !f32 {
        const ui = self.ui;
        const bh: f32 = 44;
        const gap: f32 = 10;
        const busy = self.checking();

        if (self.local_archive) |p| {
            var buf: [300]u8 = undefined;
            const label = std.fmt.bufPrint(&buf, "Pacote local: {s}", .{std.fs.path.basename(p)}) catch "Pacote local";
            try ui.textIn(.{ .x = x, .y = y, .w = w, .h = ui.lineHeight(14) }, 14, theme.dim, label, .start);
            const by = y + ui.lineHeight(14) + 8;
            const dw: f32 = 120;
            try ui.button("install-local", .{ .x = x, .y = by, .w = w - dw - gap, .h = bh }, "Instalar este pacote", .primary, !busy);
            try ui.button("discard", .{ .x = x + w - dw, .y = by, .w = dw, .h = bh }, "Descartar", .secondary, true);
            return by + bh;
        }

        const rw: f32 = 150;
        const main_w = w - rw - gap;
        const rect: Rect = .{ .x = x, .y = y, .w = main_w, .h = bh };
        const re: Rect = .{ .x = x + main_w + gap, .y = y, .w = rw, .h = bh };
        if (self.view) |v| {
            var buf: [96]u8 = undefined;
            switch (v.status) {
                .not_installed => try ui.button("install", rect, std.fmt.bufPrint(&buf, "Instalar o Kiro {s}", .{v.release.version}) catch "Instalar", .primary, !busy),
                .update_available => try ui.button("install", rect, std.fmt.bufPrint(&buf, "Atualizar para {s}", .{v.release.version}) catch "Atualizar", .primary, !busy),
                .up_to_date => try ui.button("install", rect, "Reinstalar a versão atual", .secondary, !busy),
            }
        } else {
            try ui.button("install", rect, "Instalar", .primary, false);
        }
        try ui.button("recheck", re, "Verificar de novo", .secondary, !busy);
        return y + bh;
    }

    fn stepLabels(kind: job_mod.Kind) [4][]const u8 {
        return if (kind == .install_archive)
            .{ "Verificar o pacote", "Extrair", "Instalar", "Criar o atalho" }
        else
            .{ "Baixar o pacote", "Extrair", "Instalar", "Criar o atalho" };
    }

    fn stepIndex(s: Stage) usize {
        return switch (s) {
            .idle, .checking, .verifying, .downloading => 0,
            .extracting => 1,
            .installing => 2,
            .shortcut => 3,
            .done => 4,
        };
    }

    fn paintProgress(self: *App, x: f32, y: f32, w: f32, t_ms: u64) !f32 {
        const ui = self.ui;
        const j = self.job.?;
        const stage = j.stage.load(.acquire);
        const idx = stepIndex(stage);
        const labels = stepLabels(j.kind);
        const rh: f32 = 28;
        const bar_h: f32 = 8;
        const bh: f32 = 40;
        const h: f32 = 16 + rh * 4 + 6 + bar_h + 8 + ui.lineHeight(13) + 14 + bh + 14;
        try ui.panel(.{ .x = x, .y = y, .w = w, .h = h }, theme.card, theme.border, 12);

        var ry = y + 16;
        for (labels, 0..) |label, i| {
            const st: Ui.StepState = if (i < idx) .done else if (i == idx) .active else .pending;
            try ui.stepMarker(x + 26, ry + rh / 2, st);
            const col = if (st == .pending) theme.faint else theme.text;
            _ = try ui.text(x + 46, ry + (rh - ui.lineHeight(14)) / 2, 14, col, label);
            ry += rh;
        }
        ry += 6;

        const done = j.done.load(.acquire);
        const total = j.total.load(.acquire);
        const frac: ?f32 = if (stage == .downloading and total > 0)
            @as(f32, @floatFromInt(done)) / @as(f32, @floatFromInt(total))
        else
            null;
        try ui.progressBar(.{ .x = x + 16, .y = ry, .w = w - 32, .h = bar_h }, frac, t_ms);
        ry += bar_h + 8;

        var buf: [160]u8 = undefined;
        const detail = if (stage == .downloading and total > 0)
            std.fmt.bufPrint(&buf, "{d} de {d} MB ({d}%)", .{ done >> 20, total >> 20, done * 100 / total }) catch ""
        else
            stage.label();
        try ui.textIn(.{ .x = x + 16, .y = ry, .w = w - 32, .h = ui.lineHeight(13) }, 13, theme.dim, detail, .start);
        ry += ui.lineHeight(13) + 14;

        const can = j.canCancel();
        try ui.button("cancel", .{ .x = x + 16, .y = ry, .w = w - 32, .h = bh }, if (can) "Cancelar" else "Finalizando…", .secondary, can);
        return y + h;
    }

    fn paintLog(self: *App, x: f32, y: f32, w: f32, h: f32) !void {
        const ui = self.ui;
        const j = self.job orelse return;
        const lh = ui.lineHeight(12);
        const head = 12 + ui.lineHeight(12) + 8;
        if (h < head + lh + 12) return;
        try self.card(x, y, w, h, "REGISTRO");
        const fit: usize = @intFromFloat(@max(0, @floor((h - head - 10) / lh)));
        const n = j.lineCount();
        const first = if (n > fit) n - fit else 0;
        var ly = y + head + 12 - 4;
        var i = first;
        while (i < n) : (i += 1) {
            try ui.textIn(.{ .x = x + 16, .y = ly, .w = w - 32, .h = lh }, 12, theme.dim, j.line(i), .start);
            ly += lh;
        }
    }
};
