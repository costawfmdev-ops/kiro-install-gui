//! Elevação por helper: a janela fica sempre sem privilégio. Só o passo final de escrita em local
//! protegido roda num processo auxiliar sem janela (`kiro-install-gui --apply ...`) iniciado com
//! `pkexec` (ou `sudo -A`). Este arquivo tem a escolha da ferramenta, o argv do helper, o protocolo de
//! linhas do stdout do helper e o executor que o inicia e repassa as linhas.
//!
//! Protocolo (uma linha por mensagem, UTF-8, `\n` no fim):
//!   `LOG <texto>`     andamento, repassado ao registro da janela
//!   `OK`              a aplicação terminou com sucesso (saída 0)
//!   `ERR <NomeDoErro>` falha (saída diferente de 0); o nome é um erro de `install.Error`
const std = @import("std");
const Io = std.Io;
const Dir = Io.Dir;
const Allocator = std.mem.Allocator;
const install = @import("install.zig");
/// Ambiente do processo (`init.environ_map` em `main`).
pub const Environ = std.process.Environ.Map;
pub const Tool = enum { none, pkexec, sudo };
/// Ferramenta escolhida e, para `sudo`, o Askpass encontrado.
pub const Selection = struct {
    tool: Tool,
    /// Sempre não nulo quando `tool == .sudo`.
    askpass: ?[]const u8 = null,
    /// `sudo` existe, mas não há Askpass (`tool == .none`).
    sudo_without_askpass: bool = false,
};
pub const HelperError = install.Error || error{
    NoElevationTool,
    NoAskpass,
    /// pkexec saiu com 126/127 (diálogo fechado ou sem autorização) ou o sudo foi cancelado.
    ElevationCancelled,
    /// Não deu para iniciar o helper ou ele morreu sem dizer o resultado.
    ElevationFailed,
    /// O helper saiu sem `OK` e sem `ERR` com código 0.
    HelperFailed,
    OutOfMemory,
};
pub const apply_flag = "--apply";
pub const bin_rel_flag = "--bin-rel";
/// Auxiliares de senha comuns, em ordem de preferência.
pub const common_askpass = [_][]const u8{
    "/usr/lib/ssh/ssh-askpass",
    "/usr/lib/ssh/x11-ssh-askpass",
    "/usr/lib/openssh/gnome-ssh-askpass",
    "/usr/lib/openssh/ssh-askpass",
    "/usr/libexec/openssh/gnome-ssh-askpass",
    "/usr/libexec/openssh/ssh-askpass",
    "/usr/bin/ssh-askpass",
    "/usr/bin/ksshaskpass",
    "/usr/bin/gnome-ssh-askpass",
    "/usr/bin/lxqt-openssh-askpass",
    "/usr/bin/x11-ssh-askpass",
    "/usr/lib/seahorse/ssh-askpass",
};

/// Decisão pura: eleva somente se não está na sandbox, não é root e o destino exige privilégio.
pub fn shouldElevate(in_sandbox: bool, already_root: bool, needs_elevation: bool) bool {
    return !in_sandbox and !already_root and needs_elevation;
}
/// Arquivo regular (seguindo links) com permissão de execução para o usuário atual.
fn isExecutableFile(io: Io, path: []const u8) bool {
    const st = Dir.cwd().statFile(io, path, .{}) catch return false;
    if (st.kind == .directory) return false;
    Dir.cwd().access(io, path, .{ .execute = true }) catch return false;
    return true;
}

/// Procura `name` executável em cada diretório de `path_env` (separado por `:`). Caminho devolvido
/// alocado em `arena`.
fn findInPath(io: Io, arena: Allocator, path_env: []const u8, name: []const u8) ?[]const u8 {
    var it = std.mem.tokenizeScalar(u8, path_env, ':');
    while (it.next()) |dir| {
        const full = std.fs.path.join(arena, &.{ dir, name }) catch return null;
        if (isExecutableFile(io, full)) return full;
    }
    return null;
}

/// Procura `pkexec` e depois `sudo` no `path_env`. Para `sudo`, exige um Askpass: `SUDO_ASKPASS`
/// (se executável) ou o primeiro auxiliar de `common_askpass` que existir. Requisitos 4.6, 4.7, 4.10.
pub fn chooseTool(io: Io, arena: Allocator, path_env: []const u8, environ: *const Environ) Selection {
    return chooseToolWith(io, arena, path_env, environ, &common_askpass);
}

/// Como `chooseTool`, com a lista de auxiliares comuns injetável (para testes).
pub fn chooseToolWith(
    io: Io,
    arena: Allocator,
    path_env: []const u8,
    environ: *const Environ,
    askpass_candidates: []const []const u8,
) Selection {
    if (findInPath(io, arena, path_env, "pkexec") != null) return .{ .tool = .pkexec };
    if (findInPath(io, arena, path_env, "sudo") == null) return .{ .tool = .none };
    if (environ.get("SUDO_ASKPASS")) |p| {
        if (p.len != 0 and isExecutableFile(io, p)) return .{ .tool = .sudo, .askpass = p };
    }
    for (askpass_candidates) |p| {
        if (isExecutableFile(io, p)) return .{ .tool = .sudo, .askpass = p };
    }
    return .{ .tool = .none, .sudo_without_askpass = true };
}

/// Argumentos do helper depois do executável: `--apply <origem> --bin-rel <rel> --install-dir <d>
/// --bin-link <l> [--desktop-file <f>]`. O `--desktop-file` só vai quando o helper escreve o atalho.
pub fn buildApplyArgs(arena: Allocator, cfg: install.Config, req: install.ApplyRequest) Allocator.Error![]const []const u8 {
    var args: std.ArrayList([]const u8) = .empty;
    try args.appendSlice(arena, &.{ apply_flag, req.source, bin_rel_flag, req.bin_rel, "--install-dir", cfg.install_dir, "--bin-link", cfg.bin_link });
    if (req.with_desktop) try args.appendSlice(arena, &.{ "--desktop-file", cfg.desktop_file });
    return args.toOwnedSlice(arena);
}

/// Monta o argv do helper:
///   pkexec: [pkexec, exe_path, apply_args...]
///   sudo:   [sudo, "-A", exe_path, apply_args...]   (nunca "-n")
/// Sem `env` nem variáveis: o helper não tem janela, e a política polkit só casa com o caminho do
/// binário. Cada argumento é um item separado, sem shell. Para `sudo`, o chamador define
/// `SUDO_ASKPASS=<sel.askpass>` no ambiente do filho.
pub fn buildHelperArgv(
    arena: Allocator,
    sel: Selection,
    exe_path: []const u8,
    apply_args: []const []const u8,
) error{ OutOfMemory, NoElevationTool, NoAskpass }![]const []const u8 {
    var argv: std.ArrayList([]const u8) = .empty;
    switch (sel.tool) {
        .none => return if (sel.sudo_without_askpass) error.NoAskpass else error.NoElevationTool,
        .pkexec => try argv.append(arena, "pkexec"),
        .sudo => {
            if (sel.askpass == null) return error.NoAskpass;
            try argv.append(arena, "sudo");
            try argv.append(arena, "-A");
        },
    }
    try argv.append(arena, exe_path);
    try argv.appendSlice(arena, apply_args);
    return argv.toOwnedSlice(arena);
}

// ---------------------------------------------------------------- protocolo de linhas

pub const Line = union(enum) {
    log: []const u8,
    ok,
    err: []const u8,
    /// Linha fora do protocolo (ruído de pkexec/sudo, por exemplo); ignorada.
    other,
};

pub fn parseLine(line: []const u8) Line {
    if (std.mem.eql(u8, line, "OK")) return .ok;
    if (std.mem.startsWith(u8, line, "LOG ")) return .{ .log = line[4..] };
    if (std.mem.startsWith(u8, line, "ERR ")) return .{ .err = line[4..] };
    return .other;
}

/// Monta `<kind> <texto>\n` em `buf` (texto truncado; quebras de linha viram espaço). Para o helper.
pub fn formatLine(buf: []u8, kind: []const u8, text: []const u8) []const u8 {
    std.debug.assert(buf.len > kind.len + 2);
    @memcpy(buf[0..kind.len], kind);
    buf[kind.len] = ' ';
    const n = @min(text.len, buf.len - kind.len - 2);
    for (text[0..n], buf[kind.len + 1 ..][0..n]) |ch, *d| d.* = if (ch == '\n' or ch == '\r') ' ' else ch;
    buf[kind.len + 1 + n] = '\n';
    return buf[0 .. kind.len + n + 2];
}

/// Traduz o nome de `ERR` para um erro de `install.Error`; desconhecido vira `HelperFailed`.
fn errorFromName(name: []const u8) HelperError {
    inline for (@typeInfo(install.Error).error_set.error_names.?) |e| {
        if (std.mem.eql(u8, name, e)) return @field(install.Error, e);
    }
    return error.HelperFailed;
}

/// Resultado final do helper a partir do que se viu no stdout e do código de saída. Pura, para teste.
pub fn classify(exit_code: ?u8, saw_ok: bool, err_name: ?[]const u8) HelperError!void {
    if (exit_code == 0 and saw_ok) return;
    if (err_name) |n| return errorFromName(n);
    const code = exit_code orelse return error.ElevationFailed;
    // pkexec: 126 = diálogo dispensado/não autorizado, 127 = não foi possível autenticar.
    if (code == 126 or code == 127) return error.ElevationCancelled;
    return if (code == 0) error.HelperFailed else error.ElevationFailed;
}

pub const LogFn = *const fn (ctx: *anyopaque, text: []const u8) void;

/// Inicia o helper (`std.process.spawn`, sem shell), repassa cada `LOG` a `onLog` e devolve o
/// resultado. Bloqueia até o fim do helper: chamar fora da thread de interface.
pub fn runHelper(io: Io, argv: []const []const u8, child_env: *const Environ, ctx: *anyopaque, onLog: LogFn) HelperError!void {
    var child = std.process.spawn(io, .{
        .argv = argv,
        .environ_map = child_env,
        .stdin = .ignore,
        .stdout = .pipe,
        .stderr = .ignore,
    }) catch return error.ElevationFailed;
    var saw_ok = false;
    var err_buf: [64]u8 = undefined;
    var err_name: ?[]const u8 = null;
    var buf: [1024]u8 = undefined;
    var fr = child.stdout.?.reader(io, &buf);
    while (true) {
        const line = fr.interface.takeDelimiter('\n') catch {
            child.kill(io);
            return error.ElevationFailed;
        } orelse break;
        switch (parseLine(line)) {
            .log => |t| onLog(ctx, t),
            .ok => saw_ok = true,
            .err => |n| { // `line` só vale até a próxima leitura: copia o nome.
                const m = @min(n.len, err_buf.len);
                @memcpy(err_buf[0..m], n[0..m]);
                err_name = err_buf[0..m];
            },
            .other => {},
        }
    }
    const term = child.wait(io) catch return error.ElevationFailed;
    const code: ?u8 = switch (term) {
        .exited => |c| c,
        else => null,
    };
    return classify(code, saw_ok, err_name);
}

// ---------------------------------------------------------------- testes
const testing = std.testing;
test "shouldElevate só eleva fora da sandbox, sem root e com destino protegido" {
    try testing.expect(shouldElevate(false, false, true));
    try testing.expect(!shouldElevate(true, false, true));
    try testing.expect(!shouldElevate(false, true, true));
    try testing.expect(!shouldElevate(false, false, false));
}
test "buildHelperArgv com pkexec: exe e argumentos como itens separados, sem env" {
    var arena_state = std.heap.ArenaAllocator.init(testing.allocator);
    defer arena_state.deinit();
    const a = arena_state.allocator();
    const cfg: install.Config = .{ .install_dir = "/opt/k b; $(x)", .bin_link = "/usr/local/bin/kiro", .desktop_file = "/usr/share/applications/kiro.desktop", .tmp_base = "/t" };
    const args = try buildApplyArgs(a, cfg, .{ .source = "/t/x/extract", .bin_rel = "kiro", .with_desktop = false });
    const argv = try buildHelperArgv(a, .{ .tool = .pkexec }, "/usr/local/bin/kiro-install-gui", args);
    const want = [_][]const u8{
        "pkexec",      "/usr/local/bin/kiro-install-gui", "--apply",      "/t/x/extract",
        "--bin-rel",   "kiro",                            "--install-dir", "/opt/k b; $(x)",
        "--bin-link",  "/usr/local/bin/kiro",
    };
    try testing.expectEqual(want.len, argv.len);
    for (want, argv) |w, g| try testing.expectEqualStrings(w, g);
}
test "buildHelperArgv com sudo usa -A, nunca -n, e leva --desktop-file quando pedido" {
    var arena_state = std.heap.ArenaAllocator.init(testing.allocator);
    defer arena_state.deinit();
    const a = arena_state.allocator();
    const cfg: install.Config = .{ .install_dir = "/opt/kiro", .bin_link = "/usr/bin/kiro", .desktop_file = "/usr/share/applications/kiro.desktop", .tmp_base = "/t" };
    const args = try buildApplyArgs(a, cfg, .{ .source = "/s", .bin_rel = "bin/kiro", .with_desktop = true });
    const argv = try buildHelperArgv(a, .{ .tool = .sudo, .askpass = "/x/askpass" }, "/bin/k", args);
    try testing.expectEqualStrings("sudo", argv[0]);
    try testing.expectEqualStrings("-A", argv[1]);
    try testing.expectEqualStrings("/bin/k", argv[2]);
    try testing.expectEqualStrings("--apply", argv[3]);
    for (argv) |s| try testing.expect(!std.mem.eql(u8, s, "-n") and !std.mem.eql(u8, s, "env") and !std.mem.startsWith(u8, s, "--elevated"));
    try testing.expectEqualStrings("--desktop-file", argv[argv.len - 2]);
    try testing.expectEqualStrings("/usr/share/applications/kiro.desktop", argv[argv.len - 1]);
}
test "buildHelperArgv recusa seleção sem ferramenta" {
    var arena_state = std.heap.ArenaAllocator.init(testing.allocator);
    defer arena_state.deinit();
    const a = arena_state.allocator();
    try testing.expectError(error.NoElevationTool, buildHelperArgv(a, .{ .tool = .none }, "/b", &.{}));
    try testing.expectError(error.NoAskpass, buildHelperArgv(a, .{ .tool = .none, .sudo_without_askpass = true }, "/b", &.{}));
    try testing.expectError(error.NoAskpass, buildHelperArgv(a, .{ .tool = .sudo }, "/b", &.{}));
}
test "protocolo de linhas: parse, formatação e classificação do resultado" {
    try testing.expectEqualStrings("copiando x", parseLine("LOG copiando x").log);
    try testing.expect(parseLine("OK") == .ok);
    try testing.expectEqualStrings("CommandFailed", parseLine("ERR CommandFailed").err);
    try testing.expect(parseLine("OKAY") == .other);
    try testing.expect(parseLine("LOG") == .other);
    try testing.expect(parseLine("") == .other);
    var buf: [16]u8 = undefined;
    try testing.expectEqualStrings("LOG a b\n", formatLine(&buf, "LOG", "a\nb"));
    try testing.expectEqualStrings("LOG 12345678901\n", formatLine(&buf, "LOG", "123456789012345678"));
    try classify(0, true, null);
    try testing.expectError(error.CommandFailed, classify(1, false, "CommandFailed"));
    try testing.expectError(error.HelperFailed, classify(1, false, "Inventado"));
    try testing.expectError(error.ElevationCancelled, classify(126, false, null));
    try testing.expectError(error.ElevationCancelled, classify(127, false, null));
    try testing.expectError(error.ElevationFailed, classify(1, false, null));
    try testing.expectError(error.ElevationFailed, classify(null, false, null));
    try testing.expectError(error.HelperFailed, classify(0, false, null));
}
test "runHelper repassa LOG e devolve o resultado de um helper de mentira" {
    const io = testing.io;
    var arena_state = std.heap.ArenaAllocator.init(testing.allocator);
    defer arena_state.deinit();
    const a = arena_state.allocator();
    var env = Environ.init(a);
    try env.put("PATH", "/usr/bin:/bin");
    const Cap = struct {
        n: usize = 0,
        first: [32]u8 = undefined,
        len: usize = 0,
        fn log(ctx: *anyopaque, t: []const u8) void {
            const self: *@This() = @ptrCast(@alignCast(ctx));
            if (self.n == 0) {
                self.len = t.len;
                @memcpy(self.first[0..t.len], t);
            }
            self.n += 1;
        }
    };
    var cap: Cap = .{};
    // Se não houver /bin/sh, o teste não tem o que provar.
    Dir.cwd().access(io, "/bin/sh", .{ .execute = true }) catch return;
    try runHelper(io, &.{ "/bin/sh", "-c", "echo 'LOG um'; echo ruido; echo 'LOG dois'; echo OK" }, &env, &cap, Cap.log);
    try testing.expectEqual(@as(usize, 2), cap.n);
    try testing.expectEqualStrings("um", cap.first[0..cap.len]);
    try testing.expectError(error.CommandFailed, runHelper(io, &.{ "/bin/sh", "-c", "echo 'ERR CommandFailed'; exit 1" }, &env, &cap, Cap.log));
    try testing.expectError(error.ElevationCancelled, runHelper(io, &.{ "/bin/sh", "-c", "exit 126" }, &env, &cap, Cap.log));
    try testing.expectError(error.ElevationFailed, runHelper(io, &.{"/nao/existe/helper"}, &env, &cap, Cap.log));
}
test "chooseTool: pkexec, sudo com e sem Askpass, nenhum" {
    const io = testing.io;
    var arena_state = std.heap.ArenaAllocator.init(testing.allocator);
    defer arena_state.deinit();
    const a = arena_state.allocator();

    var tmp = testing.tmpDir(.{});
    defer tmp.cleanup();
    const base = try tmp.dir.realPathFileAlloc(io, ".", a);
    try tmp.dir.writeFile(io, .{ .sub_path = "sudo", .data = "", .flags = .{ .permissions = .executable_file } });
    try tmp.dir.writeFile(io, .{ .sub_path = "askpass", .data = "", .flags = .{ .permissions = .executable_file } });
    const askpass = try std.fs.path.join(a, &.{ base, "askpass" });
    const none = [_][]const u8{};

    var env = Environ.init(a);
    // só sudo, sem Askpass
    var sel = chooseToolWith(io, a, base, &env, &none);
    try testing.expectEqual(Tool.none, sel.tool);
    try testing.expect(sel.sudo_without_askpass);
    // sudo com SUDO_ASKPASS
    try env.put("SUDO_ASKPASS", askpass);
    sel = chooseToolWith(io, a, base, &env, &none);
    try testing.expectEqual(Tool.sudo, sel.tool);
    try testing.expectEqualStrings(askpass, sel.askpass.?);
    // pkexec tem prioridade
    try tmp.dir.writeFile(io, .{ .sub_path = "pkexec", .data = "", .flags = .{ .permissions = .executable_file } });
    try testing.expectEqual(Tool.pkexec, chooseToolWith(io, a, base, &env, &none).tool);
    // PATH vazio
    sel = chooseToolWith(io, a, "", &env, &none);
    try testing.expectEqual(Tool.none, sel.tool);
    try testing.expect(!sel.sudo_without_askpass);
}
