//! Elevação por relançamento: a janela abre sem privilégio e, ao instalar, o processo sem privilégio
//! inicia o próprio binário com `pkexec` (ou `sudo -A`). Este arquivo tem a parte pura e testável:
//! escolha da ferramenta, montagem do argv e decisão de relançar. Nada aqui cria processos.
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

/// Ação a retomar no Processo_Elevado.
pub const Resume = union(enum) {
    install_release,
    /// Caminho absoluto do `.tar.gz`.
    install_archive: []const u8,
};

pub const RelaunchError = error{ NoElevationTool, NoAskpass, ElevationFailed };

pub const resume_release_flag = "--resume-install-release";
pub const resume_archive_flag = "--resume-install-archive";

/// Opção interna que carrega uma variável de ambiente para o Processo_Elevado: dois itens de argv,
/// `--elevated-env` e `NOME=VALOR`.
pub const elevated_env_flag = "--elevated-env";
/// Variáveis repassadas (só se definidas) e únicas aceitas por `--elevated-env` em `main`.
pub const elevated_env_names = [_][]const u8{ "DISPLAY", "WAYLAND_DISPLAY", "XDG_RUNTIME_DIR", "HOME" };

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

/// Decisão pura (Requisitos 4.3-4.5): relança somente se não está na sandbox, não é root e o
/// destino exige privilégio.
pub fn shouldRelaunch(in_sandbox: bool, already_root: bool, needs_elevation: bool) bool {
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

/// Monta o argv completo do relançamento:
///   pkexec: [pkexec, exe_path, args..., "--elevated-env", "VAR=valor"..., resume_flag...]
///   sudo:   [sudo, "-A", exe_path, args..., "--elevated-env", "VAR=valor"..., resume_flag...]   (nunca "-n")
/// Sem `env`: a política polkit só pode casar com o caminho do próprio binário.
/// Cada argumento é um item separado, sem passar por shell. Para `sudo`, o chamador define
/// `SUDO_ASKPASS=<sel.askpass>` no ambiente do processo filho. Requisitos 4.7, 5.1-5.5, 6.1, 6.2.
pub fn buildRelaunch(
    arena: Allocator,
    sel: Selection,
    exe_path: []const u8,
    original_args: []const []const u8,
    environ: *const Environ,
    action: Resume,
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
    try argv.appendSlice(arena, original_args);
    for (elevated_env_names) |name| {
        if (environ.get(name)) |v| {
            try argv.append(arena, elevated_env_flag);
            try argv.append(arena, try std.fmt.allocPrint(arena, "{s}={s}", .{ name, v }));
        }
    }
    switch (action) {
        .install_release => try argv.append(arena, resume_release_flag),
        .install_archive => |path| {
            try argv.append(arena, resume_archive_flag);
            try argv.append(arena, path);
        },
    }
    return argv.toOwnedSlice(arena);
}

pub const Outcome = enum { not_needed, elevated_ok };

/// Executa `argv` com o ambiente `child_env` e devolve o código de saída, ou `null` se o processo
/// não pôde ser iniciado ou não terminou normalmente. Injetável para testes.
pub const RunFn = *const fn (io: Io, argv: []const []const u8, child_env: *const Environ) ?u8;

/// Implementação real de `RunFn`: `std.process.spawn` + `wait` (nunca `replace`).
pub fn spawnAndWait(io: Io, argv: []const []const u8, child_env: *const Environ) ?u8 {
    var child = std.process.spawn(io, .{
        .argv = argv,
        .environ_map = child_env,
        .stdin = .ignore,
        .stdout = .ignore,
        .stderr = .ignore,
    }) catch return null;
    const term = child.wait(io) catch return null;
    return switch (term) {
        .exited => |code| code,
        else => null,
    };
}

/// Decide e, se preciso, executa o relançamento elevado. `.not_needed`: rodar a Acao neste processo.
/// `.elevated_ok`: o Processo_Elevado terminou com código 0 (o chamador encerra). Requisitos
/// 4.2-4.5, 4.8-4.10. Bloqueia até o fim do processo elevado: chamar fora da thread de interface.
pub fn maybeRelaunch(
    io: Io,
    arena: Allocator,
    cfg: install.Config,
    exe_path: []const u8,
    original_args: []const []const u8,
    environ: *const Environ,
    action: Resume,
    in_sandbox: bool,
    already_root: bool,
    runFn: RunFn,
) RelaunchError!Outcome {
    // Curto-circuito: só consulta o disco se os outros sinais ainda deixam a decisão em aberto.
    const needs = !in_sandbox and !already_root and install.needsElevation(io, cfg.install_dir, cfg.bin_link);
    if (!shouldRelaunch(in_sandbox, already_root, needs)) return .not_needed;

    const sel = chooseTool(io, arena, environ.get("PATH") orelse "", environ);
    const argv = buildRelaunch(arena, sel, exe_path, original_args, environ, action) catch |err| switch (err) {
        error.NoElevationTool => return error.NoElevationTool,
        error.NoAskpass => return error.NoAskpass,
        error.OutOfMemory => return error.ElevationFailed,
    };

    var child_env = environ.clone(arena) catch return error.ElevationFailed;
    if (sel.tool == .sudo) child_env.put("SUDO_ASKPASS", sel.askpass.?) catch return error.ElevationFailed;

    const code = runFn(io, argv, &child_env) orelse return error.ElevationFailed;
    return if (code == 0) .elevated_ok else error.ElevationFailed;
}

// ---------------------------------------------------------------- testes
const testing = std.testing;

fn testEnviron(a: Allocator, pairs: []const [2][]const u8) !Environ {
    var m = Environ.init(a);
    for (pairs) |p| try m.put(p[0], p[1]);
    return m;
}

test "shouldRelaunch só relança fora da sandbox, sem root e com destino protegido" {
    try testing.expect(shouldRelaunch(false, false, true));
    try testing.expect(!shouldRelaunch(true, false, true));
    try testing.expect(!shouldRelaunch(false, true, true));
    try testing.expect(!shouldRelaunch(false, false, false));
}

test "buildRelaunch com pkexec preserva argumentos e omite variáveis ausentes" {
    var arena_state = std.heap.ArenaAllocator.init(testing.allocator);
    defer arena_state.deinit();
    const a = arena_state.allocator();
    var env = try testEnviron(a, &.{ .{ "DISPLAY", ":0" }, .{ "HOME", "/home/u" } });
    const args = [_][]const u8{ "--force", "a b; $(x)" };
    const argv = try buildRelaunch(a, .{ .tool = .pkexec }, "/usr/bin/kiro-install-gui", &args, &env, .install_release);
    const want = [_][]const u8{
        "pkexec",         "/usr/bin/kiro-install-gui", "--force",       "a b; $(x)",
        "--elevated-env", "DISPLAY=:0",                "--elevated-env", "HOME=/home/u",
        resume_release_flag,
    };
    try testing.expectEqual(want.len, argv.len);
    for (want, argv) |w, g| try testing.expectEqualStrings(w, g);
}

test "buildRelaunch com sudo usa -A, nunca -n, e acrescenta o caminho do arquivo" {
    var arena_state = std.heap.ArenaAllocator.init(testing.allocator);
    defer arena_state.deinit();
    const a = arena_state.allocator();
    var env = try testEnviron(a, &.{ .{ "HOME", "/h" }, .{ "WAYLAND_DISPLAY", "wayland-0" } });
    const argv = try buildRelaunch(a, .{ .tool = .sudo, .askpass = "/x/askpass" }, "/bin/k", &.{}, &env, .{ .install_archive = "/tmp/k.tar.gz" });
    try testing.expectEqualStrings("sudo", argv[0]);
    try testing.expectEqualStrings("-A", argv[1]);
    try testing.expectEqualStrings("/bin/k", argv[2]);
    for (argv) |s| try testing.expect(!std.mem.eql(u8, s, "-n") and !std.mem.eql(u8, s, "env"));
    try testing.expectEqualStrings("--elevated-env", argv[3]);
    try testing.expectEqualStrings("WAYLAND_DISPLAY=wayland-0", argv[4]);
    try testing.expectEqualStrings("HOME=/h", argv[6]);
    try testing.expectEqualStrings(resume_archive_flag, argv[argv.len - 2]);
    try testing.expectEqualStrings("/tmp/k.tar.gz", argv[argv.len - 1]);
}

test "buildRelaunch recusa seleção sem ferramenta" {
    var arena_state = std.heap.ArenaAllocator.init(testing.allocator);
    defer arena_state.deinit();
    const a = arena_state.allocator();
    var env = Environ.init(a);
    try testing.expectError(error.NoElevationTool, buildRelaunch(a, .{ .tool = .none }, "/b", &.{}, &env, .install_release));
    try testing.expectError(error.NoAskpass, buildRelaunch(a, .{ .tool = .none, .sudo_without_askpass = true }, "/b", &.{}, &env, .install_release));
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
