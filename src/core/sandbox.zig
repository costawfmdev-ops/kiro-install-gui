//! Sandbox: um "mundo" inteiro de mentira para desenvolver e testar o instalador sem tocar no Kiro real.
//!
//! Tudo vive sob uma pasta raiz:
//!
//!   <raiz>/feed/        metadata.json e o pacote .tar.gz falso, no mesmo formato do servidor do Kiro
//!   <raiz>/opt/kiro     destino da instalação
//!   <raiz>/bin/kiro     symlink do comando
//!   <raiz>/applications/kiro.desktop
//!   <raiz>/tmp/         área de trabalho (download e extração)
//!
//! Assim dá para instalar, atualizar e reinstalar à vontade, mesmo com o Kiro de verdade em execução.
//! A pasta só é apagada se tiver o arquivo marcador criado por esta própria função.
const std = @import("std");
const feed = @import("feed.zig");
const install = @import("install.zig");
const Io = std.Io;
const Dir = Io.Dir;
const Allocator = std.mem.Allocator;

const marker = ".kiro-install-gui-sandbox";

pub const Error = error{NotASandbox};

pub const Options = struct {
    /// Versão que o servidor falso anuncia como a mais recente.
    latest: []const u8 = "1.5.50",
    /// Se informado, instala uma versão falsa no destino antes de começar. "none" apaga a instalação.
    installed: ?[]const u8 = null,
    /// Apaga a sandbox inteira antes de preparar.
    reset: bool = false,
    /// Tamanho do arquivo incompressível dentro do pacote, para o download durar alguns blocos.
    payload_mb: u32 = 6,
    /// Pausa por bloco baixado, em milissegundos.
    chunk_delay_ms: u32 = 0,
};

/// Caminhos da sandbox, na forma que o instalador espera.
pub fn config(arena: Allocator, root: []const u8, o: Options) !install.Config {
    return .{
        .install_dir = try std.fs.path.join(arena, &.{ root, "opt/kiro" }),
        .bin_link = try std.fs.path.join(arena, &.{ root, "bin/kiro" }),
        .desktop_file = try std.fs.path.join(arena, &.{ root, "applications/kiro.desktop" }),
        .tmp_base = try std.fs.path.join(arena, &.{ root, "tmp" }),
        .elevate = .none,
        .source = .{
            .metadata_url = try std.fmt.allocPrint(arena, "file://{s}/feed/metadata.json", .{root}),
            .trusted_prefix = try std.fmt.allocPrint(arena, "file://{s}/feed/", .{root}),
            .chunk_delay_ms = o.chunk_delay_ms,
        },
    };
}

/// Cria (ou atualiza) a sandbox em `root`, que precisa ser um caminho absoluto.
pub fn prepare(io: Io, arena: Allocator, root: []const u8, o: Options) !void {
    try install.validateInstallDir(root);
    const cwd = Dir.cwd();
    const marker_path = try std.fs.path.join(arena, &.{ root, marker });

    const exists = if (cwd.statFile(io, root, .{})) |_| true else |_| false;
    const is_ours = if (cwd.statFile(io, marker_path, .{})) |_| true else |_| false;
    if (exists and !is_ours and !(try isEmpty(io, root))) return Error.NotASandbox;
    if (o.reset and is_ours) try cwd.deleteTree(io, root);

    try cwd.createDirPath(io, root);
    try cwd.writeFile(io, .{ .sub_path = marker_path, .data = "Pasta de testes do kiro-install-gui. Pode apagar.\n" });

    const feed_dir = try std.fs.path.join(arena, &.{ root, "feed" });
    try cwd.deleteTree(io, feed_dir);
    try cwd.createDirPath(io, feed_dir);
    try writeFeed(io, arena, root, feed_dir, o);

    if (o.installed) |v| {
        const cfg = try config(arena, root, o);
        try cwd.deleteTree(io, cfg.install_dir);
        if (!std.mem.eql(u8, v, "none")) {
            try cwd.createDirPath(io, cfg.install_dir);
            try writeFakeKiro(io, arena, cfg.install_dir, v, 0);
        }
    }
}

fn isEmpty(io: Io, path: []const u8) !bool {
    var d = try Dir.cwd().openDir(io, path, .{ .iterate = true });
    defer d.close(io);
    var it = d.iterate();
    return (try it.next(io)) == null;
}

fn writeFeed(io: Io, arena: Allocator, root: []const u8, feed_dir: []const u8, o: Options) !void {
    const tmp_tree = try std.fs.path.join(arena, &.{ feed_dir, "Kiro" });
    try Dir.cwd().createDirPath(io, tmp_tree);
    try writeFakeKiro(io, arena, tmp_tree, o.latest, o.payload_mb);

    const name = try std.fmt.allocPrint(arena, "kiro-ide-{s}-stable-linux-x64.tar.gz", .{o.latest});
    const tarball = try std.fs.path.join(arena, &.{ feed_dir, name });
    var child = try std.process.spawn(io, .{
        .argv = &.{ "tar", "-czf", tarball, "-C", feed_dir, "Kiro" },
        .stdin = .ignore,
    });
    const term = try child.wait(io);
    if (!term.success()) return error.TarFailed;
    try Dir.cwd().deleteTree(io, tmp_tree);

    const json = try std.fmt.allocPrint(arena,
        \\{{"currentRelease":"{s}","releases":[{{"version":"{s}","updateTo":{{"version":"{s}","url":"file://{s}/feed/{s}"}}}}]}}
        \\
    , .{ o.latest, o.latest, o.latest, root, name });
    const meta = try std.fs.path.join(arena, &.{ feed_dir, "metadata.json" });
    try Dir.cwd().writeFile(io, .{ .sub_path = meta, .data = json });
}

// PNG 1x1 transparente, o suficiente para o atalho ter um ícone.
const tiny_png = [_]u8{
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
    0x89, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
    0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
    0x42, 0x60, 0x82,
};

/// Escreve em `dir` uma árvore parecida com a do Kiro: executável `kiro` na raiz, `resources/app/package.json`
/// com a versão e um ícone. `payload_mb` acrescenta bytes aleatórios para o pacote ter tamanho de verdade.
pub fn writeFakeKiro(io: Io, arena: Allocator, dir: []const u8, version: []const u8, payload_mb: u32) !void {
    const cwd = Dir.cwd();
    const app = try std.fs.path.join(arena, &.{ dir, "resources/app" });
    try cwd.createDirPath(io, app);

    const bin = try std.fs.path.join(arena, &.{ dir, "kiro" });
    const script = try std.fmt.allocPrint(arena, "#!/bin/sh\necho \"Kiro de mentira {s}\"\n", .{version});
    try cwd.writeFile(io, .{ .sub_path = bin, .data = script, .flags = .{ .permissions = .fromMode(0o755) } });

    const pkg = try std.fs.path.join(arena, &.{ app, "package.json" });
    const pkg_json = try std.fmt.allocPrint(arena, "{{\"name\":\"kiro\",\"version\":\"{s}\"}}\n", .{version});
    try cwd.writeFile(io, .{ .sub_path = pkg, .data = pkg_json });

    const icon = try std.fs.path.join(arena, &.{ dir, "resources/kiro.png" });
    try cwd.writeFile(io, .{ .sub_path = icon, .data = &tiny_png });

    if (payload_mb > 0) {
        const payload = try std.fs.path.join(arena, &.{ app, "payload.bin" });
        var f = try cwd.createFile(io, payload, .{});
        defer f.close(io);
        var buf: [64 * 1024]u8 = undefined;
        var w = f.writer(io, &buf);
        var chunk: [64 * 1024]u8 = undefined;
        var i: usize = 0;
        while (i < @as(usize, payload_mb) * 16) : (i += 1) {
            io.random(&chunk);
            try w.interface.writeAll(&chunk);
        }
        try w.interface.flush();
    }
}

// ---------------------------------------------------------------- testes

fn tmpRoot(io: Io, tmp: *std.testing.TmpDir, buf: []u8) ![]const u8 {
    const n = try tmp.dir.realPath(io, buf);
    return buf[0..n];
}

test "a sandbox instala, atualiza e reinstala sem sair da pasta" {
    const io = std.testing.io;
    const gpa = std.testing.allocator;
    var tmp = std.testing.tmpDir(.{});
    defer tmp.cleanup();
    var rb: [std.fs.max_path_bytes]u8 = undefined;
    const base = try tmpRoot(io, &tmp, &rb);

    var arena_state: std.heap.ArenaAllocator = .init(gpa);
    defer arena_state.deinit();
    const arena = arena_state.allocator();
    const root = try std.fs.path.join(arena, &.{ base, "sb" });

    const opts: Options = .{ .latest = "1.5.50", .installed = "1.5.49", .payload_mb = 0 };
    try prepare(io, arena, root, opts);
    const cfg = try config(arena, root, opts);
    const silent = @import("sink.zig").silent;

    // Instalada 1.5.49, servidor falso anuncia 1.5.50.
    const c1 = try install.check(io, gpa, arena, cfg, silent);
    try std.testing.expectEqual(install.Status.update_available, c1.status);
    try std.testing.expectEqualStrings("1.5.49", c1.installed.?);
    try std.testing.expectEqualStrings("1.5.50", c1.latest.version);

    try install.installRelease(io, gpa, arena, cfg, c1.latest, silent);

    const c2 = try install.check(io, gpa, arena, cfg, silent);
    try std.testing.expectEqual(install.Status.up_to_date, c2.status);
    try std.testing.expectEqualStrings("1.5.50", c2.installed.?);

    // Comando e atalho existem e apontam para o destino da sandbox.
    var link_buf: [std.fs.max_path_bytes]u8 = undefined;
    const ln = try Dir.readLinkAbsolute(io, cfg.bin_link, &link_buf);
    try std.testing.expect(std.mem.startsWith(u8, link_buf[0..ln], cfg.install_dir));
    const desktop = try Dir.cwd().readFileAlloc(io, cfg.desktop_file, gpa, .limited(1 << 16));
    defer gpa.free(desktop);
    try std.testing.expect(std.mem.indexOf(u8, desktop, cfg.install_dir) != null);

    // Sobra de staging ou de temporário seria vazamento.
    try std.testing.expectError(error.FileNotFound, Dir.cwd().statFile(io, try std.fmt.allocPrint(arena, "{s}.novo", .{cfg.install_dir}), .{}));
    var tmpd = try Dir.cwd().openDir(io, cfg.tmp_base, .{ .iterate = true });
    defer tmpd.close(io);
    var it = tmpd.iterate();
    try std.testing.expect((try it.next(io)) == null);
}

test "sem instalação a sandbox reporta not_installed e instalar cria tudo" {
    const io = std.testing.io;
    const gpa = std.testing.allocator;
    var tmp = std.testing.tmpDir(.{});
    defer tmp.cleanup();
    var rb: [std.fs.max_path_bytes]u8 = undefined;
    const base = try tmpRoot(io, &tmp, &rb);
    var arena_state: std.heap.ArenaAllocator = .init(gpa);
    defer arena_state.deinit();
    const arena = arena_state.allocator();
    const root = try std.fs.path.join(arena, &.{ base, "sb" });

    const opts: Options = .{ .payload_mb = 0 };
    try prepare(io, arena, root, opts);
    const cfg = try config(arena, root, opts);
    const silent = @import("sink.zig").silent;
    const c = try install.check(io, gpa, arena, cfg, silent);
    try std.testing.expectEqual(install.Status.not_installed, c.status);
    try install.installRelease(io, gpa, arena, cfg, c.latest, silent);
    try std.testing.expectEqualStrings("1.5.50", feed.installedVersion(io, arena, cfg.install_dir).?);
}

test "um pacote local inválido não altera a instalação existente" {
    const io = std.testing.io;
    const gpa = std.testing.allocator;
    var tmp = std.testing.tmpDir(.{});
    defer tmp.cleanup();
    var rb: [std.fs.max_path_bytes]u8 = undefined;
    const base = try tmpRoot(io, &tmp, &rb);
    var arena_state: std.heap.ArenaAllocator = .init(gpa);
    defer arena_state.deinit();
    const arena = arena_state.allocator();
    const root = try std.fs.path.join(arena, &.{ base, "sb" });

    const opts: Options = .{ .installed = "1.5.49", .payload_mb = 0 };
    try prepare(io, arena, root, opts);
    const cfg = try config(arena, root, opts);
    const silent = @import("sink.zig").silent;

    const lixo = try std.fs.path.join(arena, &.{ base, "lixo.tar.gz" });
    try Dir.cwd().writeFile(io, .{ .sub_path = lixo, .data = "isto nao e gzip" });
    try std.testing.expectError(install.Error.NotGzip, install.installArchive(io, arena, cfg, lixo, silent));
    try std.testing.expectError(install.Error.ArchiveNotFound, install.installArchive(io, arena, cfg, "/nao/existe.tar.gz", silent));
    try std.testing.expectEqualStrings("1.5.49", feed.installedVersion(io, arena, cfg.install_dir).?);

    // gzip válido por fora e corrompido por dentro: a extração falha antes de tocar no destino.
    const quebrado = try std.fs.path.join(arena, &.{ base, "quebrado.tar.gz" });
    try Dir.cwd().writeFile(io, .{ .sub_path = quebrado, .data = "\x1f\x8b\x08\x00 corrompido" });
    try std.testing.expectError(install.Error.ExtractFailed, install.installArchive(io, arena, cfg, quebrado, silent));
    try std.testing.expectEqualStrings("1.5.49", feed.installedVersion(io, arena, cfg.install_dir).?);
}

test "prepare recusa uma pasta que não é sandbox e só apaga a que é" {
    const io = std.testing.io;
    var tmp = std.testing.tmpDir(.{});
    defer tmp.cleanup();
    var rb: [std.fs.max_path_bytes]u8 = undefined;
    const base = try tmpRoot(io, &tmp, &rb);
    var arena_state: std.heap.ArenaAllocator = .init(std.testing.allocator);
    defer arena_state.deinit();
    const arena = arena_state.allocator();

    const alheia = try std.fs.path.join(arena, &.{ base, "meus-documentos" });
    try Dir.cwd().createDirPath(io, alheia);
    try Dir.cwd().writeFile(io, .{ .sub_path = try std.fs.path.join(arena, &.{ alheia, "importante.txt" }), .data = "x" });
    try std.testing.expectError(Error.NotASandbox, prepare(io, arena, alheia, .{ .reset = true, .payload_mb = 0 }));
    // O arquivo continua lá.
    _ = try Dir.cwd().statFile(io, try std.fs.path.join(arena, &.{ alheia, "importante.txt" }), .{});
}
