//! Canal pelo qual o motor de instalação conta o que está fazendo. O motor não imprime nada:
//! quem o chama (a janela, os testes) decide o que fazer com cada aviso.
const std = @import("std");

pub const Stage = enum(u8) {
    idle,
    checking,
    verifying,
    downloading,
    extracting,
    installing,
    shortcut,
    done,

    pub fn label(s: Stage) []const u8 {
        return switch (s) {
            .idle => "Parado",
            .checking => "Consultando a versão mais recente",
            .verifying => "Verificando o pacote",
            .downloading => "Baixando",
            .extracting => "Extraindo",
            .installing => "Instalando",
            .shortcut => "Criando o atalho do aplicativo",
            .done => "Concluído",
        };
    }
};

pub const Sink = struct {
    ctx: *anyopaque,
    stage_fn: *const fn (ctx: *anyopaque, s: Stage) void,
    progress_fn: *const fn (ctx: *anyopaque, done: u64, total: u64) void,
    log_fn: *const fn (ctx: *anyopaque, line: []const u8) void,
    cancelled_fn: *const fn (ctx: *anyopaque) bool,

    pub fn stage(self: Sink, s: Stage) void {
        self.stage_fn(self.ctx, s);
    }
    pub fn progress(self: Sink, done: u64, total: u64) void {
        self.progress_fn(self.ctx, done, total);
    }
    pub fn log(self: Sink, comptime fmt: []const u8, args: anytype) void {
        var buf: [240]u8 = undefined;
        const line = std.fmt.bufPrint(&buf, fmt, args) catch buf[0..];
        self.log_fn(self.ctx, line);
    }
    pub fn cancelled(self: Sink) bool {
        return self.cancelled_fn(self.ctx);
    }
};

var dummy: u8 = 0;

fn noStage(_: *anyopaque, _: Stage) void {}
fn noProgress(_: *anyopaque, _: u64, _: u64) void {}
fn noLog(_: *anyopaque, _: []const u8) void {}
fn never(_: *anyopaque) bool {
    return false;
}

/// Ignora tudo e nunca cancela.
pub const silent: Sink = .{
    .ctx = &dummy,
    .stage_fn = noStage,
    .progress_fn = noProgress,
    .log_fn = noLog,
    .cancelled_fn = never,
};
