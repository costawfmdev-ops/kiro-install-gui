//! Instalação do Kiro: validar o pacote, checar espaço e processos, extrair, copiar para o destino,
//! criar o comando e o atalho `.desktop`. Reescrita do núcleo do `kiro-install` (CLI) sem `print`:
//! tudo o que o usuário precisa saber sai pelo `Sink`.
const std = @import("std");
const feed = @import("feed.zig");
const sink_mod = @import("sink.zig");
const Sink = sink_mod.Sink;
const Io = std.Io;
const Dir = Io.Dir;
const linux = std.os.linux;
const Allocator = std.mem.Allocator;

pub const Config = struct {
    install_dir: []const u8 = "/opt/kiro",
    bin_link: []const u8 = "/usr/local/bin/kiro",
    desktop_file: []const u8,
    /// Base dos diretórios temporários. Fora de /tmp, que costuma ser tmpfs pequeno.
    tmp_base: []const u8,
    source: feed.Source = .{},
    force: bool = false,
    /// Quando presente, a parte privilegiada (copiar, trocar, link, atalho em local protegido) é
    /// delegada a este executor em vez de rodar neste processo.
    applier: ?Applier = null,
};

/// O que o executor privilegiado precisa saber além de `Config`.
pub const ApplyRequest = struct {
    /// Pasta extraída com a raiz do aplicativo.
    source: []const u8,
    /// Caminho do executável relativo a `source` (e a `install_dir`).
    bin_rel: []const u8,
    /// O executor também deve escrever o `.desktop` (o destino dele exige privilégio).
    with_desktop: bool,
};

pub const Applier = struct {
    ctx: *anyopaque,
    run: *const fn (ctx: *anyopaque, cfg: Config, req: ApplyRequest, sink: Sink) anyerror!void,
};

pub const Error = error{
    ArchiveNotFound,
    NotGzip,
    NotEnoughSpace,
    KiroRunning,
    BinaryNotFound,
    UnsafeInstallDir,
    UnsafeSource,
    CommandFailed,
    StatfsFailed,
    ExtractFailed,
};

/// Texto para mostrar ao usuário quando a operação falha com `err`.
pub fn describe(err: anyerror) []const u8 {
    return switch (err) {
        error.Canceled => "Cancelado. Nada foi alterado.",
        error.ArchiveNotFound => "Arquivo do pacote não encontrado.",
        error.NotGzip => "O arquivo não parece ser um .tar.gz válido.",
        error.NotEnoughSpace => "Pouco espaço em disco para baixar e instalar.",
        error.KiroRunning => "O Kiro está em execução. Feche-o e tente de novo.",
        error.BinaryNotFound => "Não encontrei o executável 'kiro' no pacote. Nada foi alterado.",
        error.UnsafeInstallDir => "A pasta de instalação não é segura.",
        error.UnsafeSource => "A pasta de origem da instalação não é segura.",
        error.ElevationCancelled => "A autorização foi cancelada. Nada foi instalado.",
        error.ElevationFailed => "Não consegui obter permissão para instalar. Nada foi instalado.",
        error.NoElevationTool => "Não encontrei pkexec nem sudo para pedir permissão. Instale o polkit (pkexec) ou escolha uma pasta de destino do seu usuário.",
        error.NoAskpass => "Encontrei o sudo, mas não há um auxiliar de senha gráfico. Defina SUDO_ASKPASS ou instale o polkit (pkexec).",
        error.HelperFailed => "O processo privilegiado terminou sem informar o resultado.",
        error.CommandFailed => "Um comando de instalação falhou (permissão negada?).",
        error.ExtractFailed => "Falha ao extrair. O pacote está corrompido ou incompleto. Nada foi instalado.",
        error.HttpFailed => "Não consegui falar com o servidor do Kiro.",
        error.DownloadIncomplete => "O download foi interrompido.",
        error.UntrustedUrl => "O endereço do pacote não é do domínio do Kiro.",
        error.MetadataInvalid, error.NoLinuxPackage => "A resposta do servidor não tem um pacote Linux.",
        else => "Erro inesperado.",
    };
}

/// O pacote ocupa cerca de 2,5x o tamanho do .tar.gz depois de extraído.
/// Exigimos 4x para ter folga, tanto no diretório temporário quanto no destino.
const space_factor = 4;

pub const Status = enum { not_installed, update_available, up_to_date };

pub const Check = struct {
    installed: ?[]const u8,
    latest: feed.Release,
    status: Status,
};

/// Consulta a versão mais recente e compara com a instalada. Não altera nada no disco.
pub fn check(io: Io, gpa: Allocator, arena: Allocator, cfg: Config, sink: Sink) !Check {
    sink.stage(.checking);
    const latest = try feed.fetchLatest(io, gpa, arena, cfg.source, sink);
    const installed = feed.installedVersion(io, arena, cfg.install_dir);
    const status: Status = if (installed) |i|
        (if (feed.isNewer(latest.version, i)) .update_available else .up_to_date)
    else
        .not_installed;
    return .{ .installed = installed, .latest = latest, .status = status };
}

/// Baixa `release` e instala.
pub fn installRelease(io: Io, gpa: Allocator, arena: Allocator, cfg: Config, release: feed.Release, sink: Sink) !void {
    try validateInstallDir(cfg.install_dir);
    try Dir.cwd().createDirPath(io, cfg.tmp_base);
    // Verifica antes de baixar 400 MB.
    try checkKiroNotRunning(io, cfg.install_dir, sink);

    const work = try makeTempDir(io, arena, cfg.tmp_base);
    defer Dir.cwd().deleteTree(io, work) catch {};
    const archive = try std.fs.path.join(arena, &.{ work, std.fs.path.basename(release.url) });

    sink.stage(.downloading);
    sink.log("Baixando {s}", .{std.fs.path.basename(release.url)});
    const Ctx = struct {
        cfg: Config,
        sink: Sink,
        fn run(ctx: *const anyopaque, length: u64) anyerror!void {
            const self: *const @This() = @ptrCast(@alignCast(ctx));
            try checkSpaceFor(self.cfg, length, self.sink);
        }
    };
    const ctx: Ctx = .{ .cfg = cfg, .sink = sink };
    try feed.download(io, gpa, cfg.source, release.url, archive, .{ .ctx = &ctx, .run = Ctx.run }, sink);
    try installFrom(io, arena, cfg, archive, work, sink);
}

/// Instala um `.tar.gz` que já está no disco.
pub fn installArchive(io: Io, arena: Allocator, cfg: Config, path: []const u8, sink: Sink) !void {
    try validateInstallDir(cfg.install_dir);
    try Dir.cwd().createDirPath(io, cfg.tmp_base);
    sink.stage(.verifying);
    const size = try checkArchive(io, path, sink);
    try checkSpaceFor(cfg, size, sink);
    try checkKiroNotRunning(io, cfg.install_dir, sink);
    const work = try makeTempDir(io, arena, cfg.tmp_base);
    defer Dir.cwd().deleteTree(io, work) catch {};
    try installFrom(io, arena, cfg, path, work, sink);
}

fn checkSpaceFor(cfg: Config, archive_size: u64, sink: Sink) !void {
    try checkFreeSpace(cfg.tmp_base, archive_size * space_factor, sink);
    try checkFreeSpace(std.fs.path.dirname(cfg.install_dir) orelse "/", archive_size * space_factor, sink);
}

fn installFrom(io: Io, arena: Allocator, cfg: Config, archive: []const u8, work: []const u8, sink: Sink) !void {
    if (sink.cancelled()) return feed.Error.Canceled;
    sink.stage(.extracting);
    const extract_path = try std.fs.path.join(arena, &.{ work, "extract" });
    try Dir.cwd().createDir(io, extract_path, .default_dir);
    var root = try Dir.cwd().openDir(io, extract_path, .{ .iterate = true });
    defer root.close(io);
    extract(io, archive, root) catch |err| {
        sink.log("Falha ao extrair ({s}).", .{@errorName(err)});
        return Error.ExtractFailed;
    };
    const found = try findBinary(io, arena, root, sink);
    const source_abs = if (found.source.len == 0)
        extract_path
    else
        try std.fs.path.join(arena, &.{ extract_path, found.source });

    // Daqui em diante o destino é alterado, então não dá mais para cancelar.
    if (sink.cancelled()) return feed.Error.Canceled;
    sink.stage(.installing);
    sink.log("Copiando para {s}", .{cfg.install_dir});
    const installed_bin = try std.fs.path.join(arena, &.{ cfg.install_dir, found.bin_rel });
    // Com executor, ele também escreve o atalho quando este fica em local protegido.
    const helper_desktop = cfg.applier != null and desktopNeedsElevation(io, cfg.desktop_file);
    if (cfg.applier) |ap| {
        try ap.run(ap.ctx, cfg, .{ .source = source_abs, .bin_rel = found.bin_rel, .with_desktop = helper_desktop }, sink);
    } else {
        try applyToSystem(io, arena, cfg, source_abs, installed_bin, sink);
        sink.log("Comando: {s}", .{cfg.bin_link});
    }
    if (!helper_desktop) try writeShortcut(io, arena, cfg, installed_bin, sink);
    sink.stage(.done);
}

fn writeShortcut(io: Io, arena: Allocator, cfg: Config, installed_bin: []const u8, sink: Sink) !void {
    sink.stage(.shortcut);
    const icon = try findIcon(io, arena, cfg.install_dir) orelse installed_bin;
    try writeDesktopFile(io, arena, cfg.desktop_file, installed_bin, icon);
    sink.log("Atalho: {s}", .{cfg.desktop_file});
}

/// Parte privilegiada, executada pelo helper `--apply` (como root): copia, troca, cria o comando e,
/// se pedido, o atalho. `validateApply` já deve ter aprovado os argumentos.
pub fn applyPrivileged(io: Io, arena: Allocator, cfg: Config, req: ApplyRequest, sink: Sink) !void {
    try checkKiroNotRunning(io, cfg.install_dir, sink);
    const installed_bin = try std.fs.path.join(arena, &.{ cfg.install_dir, req.bin_rel });
    try applyToSystem(io, arena, cfg, req.source, installed_bin, sink);
    sink.log("Comando: {s}", .{cfg.bin_link});
    if (req.with_desktop) try writeShortcut(io, arena, cfg, installed_bin, sink);
}

/// Caminho absoluto sem `.`, `..`, barras repetidas nem barra final: base segura para `isInside`.
fn isCanonicalAbs(path: []const u8) bool {
    if (!std.fs.path.isAbsolute(path) or path.len < 2 or path[path.len - 1] == '/') return false;
    var it = std.mem.splitScalar(u8, path[1..], '/');
    while (it.next()) |part| {
        if (part.len == 0 or std.mem.eql(u8, part, ".") or std.mem.eql(u8, part, "..")) return false;
    }
    return true;
}

fn overlaps(a: []const u8, b: []const u8) bool {
    return isInside(a, b) or isInside(b, a);
}

/// Confere os argumentos do helper privilegiado. Roda como root com valores controlados pelo usuário:
/// recusa tudo que não for caminho canônico, origem que não seja uma pasta de verdade (nem link),
/// executável fora da origem e sobreposição entre origem, destino, comando e atalho.
pub fn validateApply(io: Io, cfg: Config, req: ApplyRequest) Error!void {
    try validateInstallDir(cfg.install_dir);
    try validateInstallDir(cfg.bin_link);
    if (!isCanonicalAbs(cfg.install_dir) or !isCanonicalAbs(cfg.bin_link)) return Error.UnsafeInstallDir;
    if (!isCanonicalAbs(req.source)) return Error.UnsafeSource;
    if (req.with_desktop) {
        try validateInstallDir(cfg.desktop_file);
        if (!isCanonicalAbs(cfg.desktop_file)) return Error.UnsafeInstallDir;
    }
    const st = Dir.cwd().statFile(io, req.source, .{ .follow_symlinks = false }) catch return Error.UnsafeSource;
    if (st.kind != .directory) return Error.UnsafeSource;
    // Executável relativo, sem `..`, existente dentro da origem.
    if (req.bin_rel.len == 0 or std.fs.path.isAbsolute(req.bin_rel)) return Error.UnsafeSource;
    var it = std.mem.splitScalar(u8, req.bin_rel, '/');
    while (it.next()) |part| {
        if (part.len == 0 or std.mem.eql(u8, part, ".") or std.mem.eql(u8, part, "..")) return Error.UnsafeSource;
    }
    var buf: [std.fs.max_path_bytes]u8 = undefined;
    const bin_abs = std.fmt.bufPrint(&buf, "{s}/{s}", .{ req.source, req.bin_rel }) catch return Error.UnsafeSource;
    _ = Dir.cwd().statFile(io, bin_abs, .{ .follow_symlinks = false }) catch return Error.UnsafeSource;
    // O swap usa `<dest>.novo` e `<dest>.antigo` e apaga os dois: a origem não pode estar neles.
    var sbuf: [2][std.fs.max_path_bytes]u8 = undefined;
    const novo = std.fmt.bufPrint(&sbuf[0], "{s}.novo", .{cfg.install_dir}) catch return Error.UnsafeInstallDir;
    const antigo = std.fmt.bufPrint(&sbuf[1], "{s}.antigo", .{cfg.install_dir}) catch return Error.UnsafeInstallDir;
    if (overlaps(req.source, cfg.install_dir) or overlaps(req.source, novo) or overlaps(req.source, antigo)) return Error.UnsafeSource;
    if (overlaps(cfg.bin_link, cfg.install_dir) or overlaps(cfg.bin_link, novo) or overlaps(cfg.bin_link, antigo)) return Error.UnsafeInstallDir;
    if (req.with_desktop and (overlaps(cfg.desktop_file, cfg.install_dir) or overlaps(cfg.desktop_file, novo) or overlaps(cfg.desktop_file, antigo)))
        return Error.UnsafeInstallDir;
}

/// O destino é apagado com `rm -rf`. Exige caminho absoluto com ao menos dois níveis.
pub fn validateInstallDir(path: []const u8) Error!void {
    if (!std.fs.path.isAbsolute(path)) return Error.UnsafeInstallDir;
    var levels: usize = 0;
    var it = std.mem.tokenizeScalar(u8, path, '/');
    while (it.next()) |part| {
        if (std.mem.eql(u8, part, ".") or std.mem.eql(u8, part, "..")) return Error.UnsafeInstallDir;
        levels += 1;
    }
    if (levels < 2) return Error.UnsafeInstallDir;
}

/// Confirma que o arquivo existe e começa com o número mágico do gzip.
/// A integridade completa é verificada na extração, que ocorre antes de qualquer alteração no destino.
fn checkArchive(io: Io, path: []const u8, sink: Sink) !u64 {
    var file = Dir.cwd().openFile(io, path, .{}) catch |err| {
        sink.log("Arquivo não encontrado: {s}", .{path});
        return if (err == error.FileNotFound) Error.ArchiveNotFound else err;
    };
    defer file.close(io);
    var buf: [2]u8 = undefined;
    var fr = file.reader(io, &buf);
    const magic = fr.interface.take(2) catch return Error.NotGzip;
    if (magic[0] != 0x1f or magic[1] != 0x8b) return Error.NotGzip;
    return (try file.stat(io)).size;
}

/// Layout de `struct statfs` no Linux 64 bits (x86_64 e aarch64).
const Statfs = extern struct {
    f_type: i64,
    f_bsize: i64,
    f_blocks: u64,
    f_bfree: u64,
    f_bavail: u64,
    f_files: u64,
    f_ffree: u64,
    f_fsid: [2]i32,
    f_namelen: i64,
    f_frsize: i64,
    f_flags: i64,
    f_spare: [4]i64,
};

fn availableBytes(path: []const u8) !u64 {
    var buf: [std.fs.max_path_bytes:0]u8 = undefined;
    if (path.len >= buf.len) return Error.StatfsFailed;
    @memcpy(buf[0..path.len], path);
    buf[path.len] = 0;
    var st: Statfs = undefined;
    const rc = linux.syscall2(.statfs, @intFromPtr(&buf), @intFromPtr(&st));
    if (linux.errno(rc) != .SUCCESS) return Error.StatfsFailed;
    return st.f_bavail * @as(u64, @intCast(st.f_bsize));
}

fn checkFreeSpace(path: []const u8, needed: u64, sink: Sink) !void {
    // Se o diretório ainda não existe (ex.: /opt em sistema atípico), não bloqueia.
    const available = availableBytes(path) catch return;
    if (available < needed) {
        sink.log("Pouco espaço em {s}: {d} MB livres, preciso de cerca de {d} MB.", .{ path, available >> 20, needed >> 20 });
        return Error.NotEnoughSpace;
    }
}

/// Recusa seguir se algum processo executa um binário dentro de `install_dir`.
fn checkKiroNotRunning(io: Io, install_dir: []const u8, sink: Sink) !void {
    var proc = Dir.openDirAbsolute(io, "/proc", .{ .iterate = true }) catch return;
    defer proc.close(io);
    var it = proc.iterate();
    while (try it.next(io)) |entry| {
        if (entry.kind != .directory) continue;
        const pid = std.fmt.parseInt(u32, entry.name, 10) catch continue;
        var path_buf: [64]u8 = undefined;
        const link = std.fmt.bufPrint(&path_buf, "/proc/{d}/exe", .{pid}) catch continue;
        var target_buf: [std.fs.max_path_bytes]u8 = undefined;
        const n = Dir.readLinkAbsolute(io, link, &target_buf) catch continue;
        if (isInside(target_buf[0..n], install_dir)) {
            sink.log("O Kiro está em execução (pid {d}).", .{pid});
            return Error.KiroRunning;
        }
    }
}

fn isInside(path: []const u8, dir: []const u8) bool {
    if (!std.mem.startsWith(u8, path, dir)) return false;
    return path.len == dir.len or path[dir.len] == '/';
}

fn makeTempDir(io: Io, arena: Allocator, base: []const u8) ![]const u8 {
    var rnd: [6]u8 = undefined;
    io.random(&rnd);
    const hex = std.fmt.bytesToHex(rnd, .lower);
    const path = try std.fmt.allocPrint(arena, "{s}/kiro-install-gui-{s}", .{ base, hex });
    try Dir.cwd().createDir(io, path, .default_dir);
    return path;
}

fn extract(io: Io, archive: []const u8, dest: Dir) !void {
    var file = try Dir.cwd().openFile(io, archive, .{});
    defer file.close(io);
    var file_buf: [64 * 1024]u8 = undefined;
    var fr = file.reader(io, &file_buf);
    var window: [std.compress.flate.max_window_len]u8 = undefined;
    var gz = std.compress.flate.Decompress.init(&fr.interface, .gzip, &window);
    try std.tar.extract(io, dest, &gz.reader, .{});
}

const Found = struct {
    /// Diretório raiz do aplicativo, relativo à pasta extraída ("" é a própria pasta).
    source: []const u8,
    /// Caminho do executável relativo a `source`.
    bin_rel: []const u8,
};

fn isKiroName(name: []const u8) bool {
    return std.mem.eql(u8, name, "kiro") or std.mem.eql(u8, name, "Kiro");
}

fn isExecutable(io: Io, dir: Dir, sub_path: []const u8) bool {
    const st = dir.statFile(io, sub_path, .{}) catch return false;
    return st.kind == .file and st.permissions.toMode() & 0o111 != 0;
}

fn hasDir(io: Io, root: Dir, sub_path: []const u8) bool {
    const st = root.statFile(io, sub_path, .{}) catch return false;
    return st.kind == .directory;
}

fn joinRel(arena: Allocator, a: []const u8, b: []const u8) ![]const u8 {
    if (a.len == 0) return b;
    return std.fs.path.join(arena, &.{ a, b });
}

/// Procura o executável `kiro` e a raiz do aplicativo (pasta com `resources/`).
fn findBinary(io: Io, arena: Allocator, root: Dir, sink: Sink) !Found {
    var walker = try root.walk(arena);
    defer walker.deinit();
    var fallback: ?Found = null;
    while (try walker.next(io)) |entry| {
        if (entry.kind != .file or !isKiroName(entry.basename)) continue;
        if (!isExecutable(io, entry.dir, entry.basename)) continue;
        const app_dir = std.fs.path.dirname(entry.path) orelse "";
        var source = app_dir;
        if (!hasDir(io, root, try joinRel(arena, app_dir, "resources"))) {
            const parent = std.fs.path.dirname(app_dir) orelse "";
            const parent_ok = app_dir.len > 0 and hasDir(io, root, try joinRel(arena, parent, "resources"));
            if (!parent_ok) {
                if (fallback == null) fallback = .{
                    .source = try arena.dupe(u8, app_dir),
                    .bin_rel = try arena.dupe(u8, entry.basename),
                };
                continue;
            }
            source = parent;
        }
        source = try arena.dupe(u8, source);
        // Prefere o executável na raiz do aplicativo (o binário Electron)
        // ao de `bin/`, que costuma ser um script de linha de comando.
        for ([_][]const u8{ "kiro", "Kiro" }) |name| {
            if (isExecutable(io, root, try joinRel(arena, source, name))) {
                return .{ .source = source, .bin_rel = name };
            }
        }
        // `source` é app_dir ou o pai dele, então é prefixo de entry.path.
        const rel = if (source.len == 0) entry.path else entry.path[source.len + 1 ..];
        return .{ .source = source, .bin_rel = try arena.dupe(u8, rel) };
    }
    return fallback orelse {
        sink.log("Nenhum executável 'kiro' no pacote.", .{});
        return Error.BinaryNotFound;
    };
}

/// Copia a árvore `src` para `dst` (criado se faltar). Recria diretórios, links simbólicos (sem
/// seguir) e arquivos, preservando o bit de execução. Qualquer erro propaga; quem chama limpa `dst`.
/// `arena` guarda os caminhos intermediários.
fn copyTree(io: Io, arena: Allocator, src: []const u8, dst: []const u8) !void {
    const cwd = Dir.cwd();
    var src_dir = try cwd.openDir(io, src, .{ .iterate = true });
    defer src_dir.close(io);
    try cwd.createDirPath(io, dst);

    var walker = try src_dir.walk(arena);
    defer walker.deinit();
    while (try walker.next(io)) |entry| {
        const dst_path = try std.fs.path.join(arena, &.{ dst, entry.path });
        switch (entry.kind) {
            .directory => try cwd.createDir(io, dst_path, .default_dir),
            .sym_link => {
                var target_buf: [std.fs.max_path_bytes]u8 = undefined;
                const n = try entry.dir.readLink(io, entry.basename, &target_buf);
                try cwd.symLink(io, target_buf[0..n], dst_path, .{});
            },
            .file => {
                const perms = (try entry.dir.statFile(io, entry.basename, .{})).permissions;
                try entry.dir.copyFile(entry.basename, cwd, dst_path, io, .{ .permissions = perms });
                // O umask pode ter tirado o bit de execução na criação.
                try cwd.setFilePermissions(io, dst_path, perms, .{});
            },
            else => return error.UnsupportedFileKind,
        }
    }
}

/// Faz `link_path` apontar para `target` de forma atômica: cria `<link_path>.novo` e o renomeia
/// sobre `link_path`. Se o `rename` falhar, remove o link temporário e o link anterior fica como estava.
fn swapSymlink(io: Io, target: []const u8, link_path: []const u8) !void {
    const cwd = Dir.cwd();
    if (std.fs.path.dirname(link_path)) |parent| try cwd.createDirPath(io, parent);

    var buf: [std.fs.max_path_bytes]u8 = undefined;
    const tmp_link = std.fmt.bufPrint(&buf, "{s}.novo", .{link_path}) catch return error.NameTooLong;
    // Remanescente de uma execução interrompida (`symLink` não sobrescreve).
    cwd.deleteFile(io, tmp_link) catch {};
    try cwd.symLink(io, target, tmp_link, .{});
    cwd.rename(tmp_link, cwd, link_path, io) catch |err| {
        cwd.deleteFile(io, tmp_link) catch {};
        return err;
    };
}

fn pathExists(io: Io, path: []const u8) bool {
    _ = Dir.cwd().statFile(io, path, .{ .follow_symlinks = false }) catch return false;
    return true;
}

/// Troca `install_dir` por `staging`: `install_dir → previous` (se existia) e `staging → install_dir`.
/// Em falha, desfaz o que já foi movido, remove `staging` e propaga o erro.
fn swapDirs(io: Io, staging: []const u8, install_dir: []const u8, previous: []const u8, dest_existed: bool) !void {
    const cwd = Dir.cwd();
    if (dest_existed) {
        cwd.rename(install_dir, cwd, previous, io) catch |err| {
            cwd.deleteTree(io, staging) catch {};
            return err;
        };
    }
    cwd.rename(staging, cwd, install_dir, io) catch |err| {
        if (dest_existed) cwd.rename(previous, cwd, install_dir, io) catch {};
        cwd.deleteTree(io, staging) catch {};
        return err;
    };
}

/// Remove a instalação anterior. Falhar aqui não invalida a instalação: só avisa.
fn discardPrevious(io: Io, previous: []const u8, sink: Sink) void {
    Dir.cwd().deleteTree(io, previous) catch |err| {
        sink.log("Aviso: não consegui remover {s} ({s}).", .{ previous, @errorName(err) });
    };
}

/// Copia `source_abs` para `<install_dir>.novo`, troca com o destino e atualiza `bin_link`.
/// Em qualquer falha desfaz tudo e deixa o destino como estava. Não cria processos filhos.
fn applyToSystem(io: Io, arena: Allocator, cfg: Config, source_abs: []const u8, installed_bin: []const u8, sink: Sink) !void {
    try validateInstallDir(cfg.install_dir);
    const cwd = Dir.cwd();
    const staging = try std.fmt.allocPrint(arena, "{s}.novo", .{cfg.install_dir});
    const previous = try std.fmt.allocPrint(arena, "{s}.antigo", .{cfg.install_dir});

    cwd.createDirPath(io, std.fs.path.dirname(cfg.install_dir) orelse "/") catch |err| {
        sink.log("Não consegui criar a pasta pai de {s} ({s}).", .{ cfg.install_dir, @errorName(err) });
        return Error.CommandFailed;
    };
    cwd.createDirPath(io, std.fs.path.dirname(cfg.bin_link) orelse "/") catch |err| {
        sink.log("Não consegui criar a pasta de {s} ({s}).", .{ cfg.bin_link, @errorName(err) });
        return Error.CommandFailed;
    };

    // Remanescentes de execuções interrompidas.
    cwd.deleteTree(io, staging) catch {};
    cwd.deleteTree(io, previous) catch {};

    copyTree(io, arena, source_abs, staging) catch |err| {
        cwd.deleteTree(io, staging) catch {};
        sink.log("A cópia para {s} falhou ({s}).", .{ staging, @errorName(err) });
        return Error.CommandFailed;
    };

    const dest_existed = pathExists(io, cfg.install_dir);
    swapDirs(io, staging, cfg.install_dir, previous, dest_existed) catch |err| {
        sink.log("Não consegui trocar {s} ({s}).", .{ cfg.install_dir, @errorName(err) });
        return Error.CommandFailed;
    };

    swapSymlink(io, installed_bin, cfg.bin_link) catch |err| {
        sink.log("Não consegui criar o comando {s} ({s}).", .{ cfg.bin_link, @errorName(err) });
        cwd.deleteTree(io, cfg.install_dir) catch {};
        if (dest_existed) cwd.rename(previous, cwd, cfg.install_dir, io) catch {};
        return Error.CommandFailed;
    };

    if (dest_existed) discardPrevious(io, previous, sink);
}

/// Aceita só imagens com "kiro" no nome. O `icon.png` genérico pertence a extensões de terceiros do VS Code.
fn iconRank(name: []const u8) ?u8 {
    if (std.ascii.findIgnoreCase(name, "kiro") == null) return null;
    if (std.ascii.endsWithIgnoreCase(name, ".png")) return 0;
    if (std.ascii.endsWithIgnoreCase(name, ".svg")) return 1;
    return null;
}

fn findIcon(io: Io, arena: Allocator, install_dir: []const u8) !?[]const u8 {
    var dir = try Dir.openDirAbsolute(io, install_dir, .{ .iterate = true });
    defer dir.close(io);
    var walker = try dir.walk(arena);
    defer walker.deinit();
    var best: ?[]const u8 = null;
    var best_rank: u8 = std.math.maxInt(u8);
    while (try walker.next(io)) |entry| {
        if (entry.kind != .file) continue;
        const rank = iconRank(entry.basename) orelse continue;
        if (rank < best_rank) {
            best_rank = rank;
            best = try std.fs.path.join(arena, &.{ install_dir, entry.path });
            if (rank == 0) break;
        }
    }
    return best;
}

fn desktopContent(arena: Allocator, bin: []const u8, icon: []const u8) ![]u8 {
    return std.fmt.allocPrint(arena,
        \\[Desktop Entry]
        \\Name=Kiro IDE
        \\Comment=AI-powered IDE
        \\Exec={s} %F
        \\Icon={s}
        \\Terminal=false
        \\Type=Application
        \\Categories=Development;IDE;
        \\StartupWMClass=kiro
        \\
    , .{ bin, icon });
}

fn writeDesktopFile(io: Io, arena: Allocator, path: []const u8, bin: []const u8, icon: []const u8) !void {
    if (std.fs.path.dirname(path)) |parent| try Dir.cwd().createDirPath(io, parent);
    const data = try desktopContent(arena, bin, icon);
    try Dir.cwd().writeFile(io, .{ .sub_path = path, .data = data });
}

/// Decide se escrever em `install_dir` e `bin_link` exige privilégio. O script apaga e recria esses
/// caminhos (`rm -rf`, `mv`, `ln -sfn`), então o que importa é poder escrever no diretório PAI de cada
/// um, mesmo que o conteúdo atual pertença ao usuário (caso de /opt/kiro). Se o pai ainda não existe,
/// testa o ancestral mais próximo que existe.
pub fn needsElevation(io: Io, install_dir: []const u8, bin_link: []const u8) bool {
    return !canWriteNear(io, std.fs.path.dirname(install_dir) orelse install_dir) or
        !canWriteNear(io, std.fs.path.dirname(bin_link) orelse bin_link);
}
/// Escrever o `.desktop` exige privilégio (a pasta dele não é gravável pelo usuário atual)?
pub fn desktopNeedsElevation(io: Io, desktop_file: []const u8) bool {
    return !canWriteNear(io, std.fs.path.dirname(desktop_file) orelse desktop_file);
}
fn canWriteNear(io: Io, path: []const u8) bool {
    var p: []const u8 = path;
    while (true) {
        if (Dir.cwd().access(io, p, .{ .write = true })) |_| return true else |err| switch (err) {
            error.FileNotFound => p = std.fs.path.dirname(p) orelse return false,
            else => return false,
        }
    }
}

// ---------------------------------------------------------------- testes
test "needsElevation olha o diretório pai, não o conteúdo do destino" {
    const io = std.testing.io;
    // /proc existe e não é gravável por usuário comum; /proc/x/y não pode ser criado em nenhum caso.
    try std.testing.expect(needsElevation(io, "/proc/kiro", "/proc/bin/kiro"));
}

test "copyTree preserva conteúdo, execução e links; swapSymlink troca o link" {
    const io = std.testing.io;
    var arena_state: std.heap.ArenaAllocator = .init(std.testing.allocator);
    defer arena_state.deinit();
    const arena = arena_state.allocator();

    var tmp = std.testing.tmpDir(.{});
    defer tmp.cleanup();
    const root = try tmp.dir.realPathFileAlloc(io, ".", arena);

    try tmp.dir.createDirPath(io, "src/sub");
    try tmp.dir.writeFile(io, .{ .sub_path = "src/sub/a.txt", .data = "oi" });
    try tmp.dir.writeFile(io, .{ .sub_path = "src/run", .data = "#!/bin/sh\n", .flags = .{ .permissions = .fromMode(0o755) } });
    try tmp.dir.symLink(io, "sub/a.txt", "src/lnk", .{});

    const src = try std.fs.path.join(arena, &.{ root, "src" });
    const dst = try std.fs.path.join(arena, &.{ root, "dst" });
    try copyTree(io, arena, src, dst);

    var buf: [256]u8 = undefined;
    const content = try tmp.dir.readFile(io, "dst/sub/a.txt", &buf);
    try std.testing.expectEqualStrings("oi", content);
    const st = try tmp.dir.statFile(io, "dst/run", .{});
    try std.testing.expect(st.permissions.toMode() & 0o111 != 0);
    const n = try tmp.dir.readLink(io, "dst/lnk", &buf);
    try std.testing.expectEqualStrings("sub/a.txt", buf[0..n]);

    const link = try std.fs.path.join(arena, &.{ root, "x/y/cmd" });
    try swapSymlink(io, "/um", link);
    try swapSymlink(io, "/dois", link);
    const m = try tmp.dir.readLink(io, "x/y/cmd", &buf);
    try std.testing.expectEqualStrings("/dois", buf[0..m]);
    try std.testing.expectError(error.FileNotFound, tmp.dir.statFile(io, "x/y/cmd.novo", .{ .follow_symlinks = false }));
}

test "validateInstallDir aceita só caminhos absolutos seguros" {
    try validateInstallDir("/opt/kiro");
    try validateInstallDir("/home/x/kiro");
    try std.testing.expectError(Error.UnsafeInstallDir, validateInstallDir("/"));
    try std.testing.expectError(Error.UnsafeInstallDir, validateInstallDir("/opt"));
    try std.testing.expectError(Error.UnsafeInstallDir, validateInstallDir("kiro"));
    try std.testing.expectError(Error.UnsafeInstallDir, validateInstallDir("/opt/../etc"));
}

test "isInside respeita o limite de diretório" {
    try std.testing.expect(isInside("/opt/kiro/kiro", "/opt/kiro"));
    try std.testing.expect(isInside("/opt/kiro", "/opt/kiro"));
    try std.testing.expect(!isInside("/opt/kiro-outro/bin", "/opt/kiro"));
    try std.testing.expect(!isInside("/usr/bin/x", "/opt/kiro"));
}

test "iconRank prefere PNG e exige 'kiro' no nome" {
    try std.testing.expectEqual(@as(?u8, 0), iconRank("kiro.png"));
    try std.testing.expectEqual(@as(?u8, 1), iconRank("Kiro-logo.svg"));
    try std.testing.expectEqual(@as(?u8, null), iconRank("icon.png"));
    try std.testing.expectEqual(@as(?u8, null), iconRank("kiro.txt"));
}

test "o .desktop usa o executável e o ícone informados" {
    var arena: std.heap.ArenaAllocator = .init(std.testing.allocator);
    defer arena.deinit();
    const s = try desktopContent(arena.allocator(), "/opt/kiro/kiro", "/opt/kiro/kiro.png");
    try std.testing.expect(std.mem.indexOf(u8, s, "Exec=/opt/kiro/kiro %F\n") != null);
    try std.testing.expect(std.mem.indexOf(u8, s, "Icon=/opt/kiro/kiro.png\n") != null);
}
test "validateApply recusa origem inválida, link, sobreposição e caminhos não canônicos" {
    const io = std.testing.io;
    var arena_state: std.heap.ArenaAllocator = .init(std.testing.allocator);
    defer arena_state.deinit();
    const a = arena_state.allocator();
    var tmp = std.testing.tmpDir(.{});
    defer tmp.cleanup();
    const root = try tmp.dir.realPathFileAlloc(io, ".", a);
    try tmp.dir.createDirPath(io, "src");
    try tmp.dir.writeFile(io, .{ .sub_path = "src/kiro", .data = "x", .flags = .{ .permissions = .fromMode(0o755) } });
    try tmp.dir.writeFile(io, .{ .sub_path = "arq", .data = "x" });
    try tmp.dir.symLink(io, "src", "lnk", .{});
    const src = try std.fs.path.join(a, &.{ root, "src" });
    const dest = try std.fs.path.join(a, &.{ root, "dest/kiro" });
    const link = try std.fs.path.join(a, &.{ root, "bin/kiro" });
    const cfg: Config = .{ .install_dir = dest, .bin_link = link, .desktop_file = "", .tmp_base = "" };
    const ok: ApplyRequest = .{ .source = src, .bin_rel = "kiro", .with_desktop = false };
    try validateApply(io, cfg, ok);
    // origem: link, arquivo, relativa, inexistente
    var r = ok;
    r.source = try std.fs.path.join(a, &.{ root, "lnk" });
    try std.testing.expectError(Error.UnsafeSource, validateApply(io, cfg, r));
    r.source = try std.fs.path.join(a, &.{ root, "arq" });
    try std.testing.expectError(Error.UnsafeSource, validateApply(io, cfg, r));
    r.source = "src";
    try std.testing.expectError(Error.UnsafeSource, validateApply(io, cfg, r));
    r.source = try std.fs.path.join(a, &.{ root, "nada" });
    try std.testing.expectError(Error.UnsafeSource, validateApply(io, cfg, r));
    // executável: fora da origem, absoluto, inexistente
    for ([_][]const u8{ "../arq", "/etc/passwd", "ausente", "", "./kiro" }) |bad| {
        r = ok;
        r.bin_rel = bad;
        try std.testing.expectError(Error.UnsafeSource, validateApply(io, cfg, r));
    }
    // destino inseguro ou não canônico
    var c = cfg;
    c.install_dir = "/opt";
    try std.testing.expectError(Error.UnsafeInstallDir, validateApply(io, c, ok));
    c.install_dir = try std.fmt.allocPrint(a, "{s}/", .{dest});
    try std.testing.expectError(Error.UnsafeInstallDir, validateApply(io, c, ok));
    c.install_dir = try std.fmt.allocPrint(a, "{s}//x", .{root});
    try std.testing.expectError(Error.UnsafeInstallDir, validateApply(io, c, ok));
    // sobreposição: origem dentro do destino (e `.novo`), destino dentro da origem, link dentro do destino
    c = cfg;
    c.install_dir = src;
    try std.testing.expectError(Error.UnsafeSource, validateApply(io, c, ok));
    c.install_dir = try std.fs.path.join(a, &.{ src, "sub" });
    try std.testing.expectError(Error.UnsafeSource, validateApply(io, c, ok));
    c = cfg;
    c.bin_link = try std.fs.path.join(a, &.{ src, "x" });
    c.install_dir = try std.fs.path.join(a, &.{ root, "src" });
    try std.testing.expectError(Error.UnsafeSource, validateApply(io, c, ok));
    try tmp.dir.createDirPath(io, "dest/kiro.novo/app");
    try tmp.dir.writeFile(io, .{ .sub_path = "dest/kiro.novo/app/kiro", .data = "x" });
    r = ok;
    r.source = try std.fs.path.join(a, &.{ root, "dest/kiro.novo/app" });
    try std.testing.expectError(Error.UnsafeSource, validateApply(io, cfg, r));
    c = cfg;
    c.bin_link = try std.fs.path.join(a, &.{ dest, "bin/kiro" });
    try std.testing.expectError(Error.UnsafeInstallDir, validateApply(io, c, ok));
    // atalho em protegido só é validado quando o helper o escreve
    c = cfg;
    c.desktop_file = "relativo.desktop";
    try validateApply(io, c, ok);
    r = ok;
    r.with_desktop = true;
    try std.testing.expectError(Error.UnsafeInstallDir, validateApply(io, c, r));
}
