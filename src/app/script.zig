//! Roteiro de testes: uma lista de passos que o laço principal executa como se fossem eventos do usuário.
//! Exemplo: `click install; wait-idle; shot /tmp/depois.png`.
const std = @import("std");

pub const Step = union(enum) {
    /// Clica no botão com este id (o mesmo usado em `Ui.button`).
    click: []const u8,
    /// Solta um arquivo sobre a janela.
    drop: []const u8,
    wait: u32,
    /// Espera até nenhuma consulta nem instalação estar rodando.
    wait_idle,
    /// Grava um PNG do quadro atual.
    shot: []const u8,
    quit,
};

pub const Error = error{ UnknownStep, MissingArgument, BadNumber } || std.mem.Allocator.Error;

/// Passos separados por ";". Espaços em volta são ignorados. As strings apontam para `src`.
pub fn parse(arena: std.mem.Allocator, src: []const u8) Error![]const Step {
    var out: std.ArrayList(Step) = .empty;
    var it = std.mem.splitScalar(u8, src, ';');
    while (it.next()) |raw| {
        const s = std.mem.trim(u8, raw, " \t\r\n");
        if (s.len == 0) continue;
        const sp = std.mem.indexOfScalar(u8, s, ' ');
        const cmd = if (sp) |i| s[0..i] else s;
        const arg = if (sp) |i| std.mem.trim(u8, s[i + 1 ..], " \t") else "";
        if (std.mem.eql(u8, cmd, "wait-idle")) {
            try out.append(arena, .wait_idle);
        } else if (std.mem.eql(u8, cmd, "quit")) {
            try out.append(arena, .quit);
        } else if (std.mem.eql(u8, cmd, "click")) {
            if (arg.len == 0) return Error.MissingArgument;
            try out.append(arena, .{ .click = arg });
        } else if (std.mem.eql(u8, cmd, "drop")) {
            if (arg.len == 0) return Error.MissingArgument;
            try out.append(arena, .{ .drop = arg });
        } else if (std.mem.eql(u8, cmd, "shot")) {
            if (arg.len == 0) return Error.MissingArgument;
            try out.append(arena, .{ .shot = arg });
        } else if (std.mem.eql(u8, cmd, "wait")) {
            if (arg.len == 0) return Error.MissingArgument;
            try out.append(arena, .{ .wait = std.fmt.parseInt(u32, arg, 10) catch return Error.BadNumber });
        } else {
            return Error.UnknownStep;
        }
    }
    return out.items;
}

test "parse lê passos com e sem argumento" {
    var arena: std.heap.ArenaAllocator = .init(std.testing.allocator);
    defer arena.deinit();
    const steps = try parse(arena.allocator(), " click install ; wait-idle;shot /tmp/a b.png; wait 250 ;quit;");
    try std.testing.expectEqual(@as(usize, 5), steps.len);
    try std.testing.expectEqualStrings("install", steps[0].click);
    try std.testing.expect(steps[1] == .wait_idle);
    try std.testing.expectEqualStrings("/tmp/a b.png", steps[2].shot);
    try std.testing.expectEqual(@as(u32, 250), steps[3].wait);
    try std.testing.expect(steps[4] == .quit);
}

test "parse recusa passo desconhecido e argumento ausente" {
    var arena: std.heap.ArenaAllocator = .init(std.testing.allocator);
    defer arena.deinit();
    try std.testing.expectError(Error.UnknownStep, parse(arena.allocator(), "pular"));
    try std.testing.expectError(Error.MissingArgument, parse(arena.allocator(), "click"));
    try std.testing.expectError(Error.BadNumber, parse(arena.allocator(), "wait abc"));
}
