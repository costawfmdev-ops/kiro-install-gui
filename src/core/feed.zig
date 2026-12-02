//! Descoberta e download da versão mais recente do Kiro.
//!
//! O Kiro publica um JSON com a versão atual e as URLs dos artefatos. O mesmo endereço é usado pelo
//! atualizador do próprio IDE. Uma `Source` diz de onde ler: o endereço real (https) ou, na sandbox, uma
//! pasta local (`file://`) com um JSON e um pacote de mentira. Os dois caminhos passam pelo mesmo código
//! de leitura e de bombeamento de bytes, então a sandbox exercita o que roda em produção.
const std = @import("std");
const Sink = @import("sink.zig").Sink;
const Io = std.Io;
const Dir = Io.Dir;
const Allocator = std.mem.Allocator;

pub const real_metadata_url = "https://prod.download.desktop.kiro.dev/stable/metadata-linux-x64-stable.json";
/// Só baixamos de um endereço com este prefixo, mesmo que o JSON aponte para outro.
pub const real_trusted_prefix = "https://prod.download.desktop.kiro.dev/";

pub const Source = struct {
    metadata_url: []const u8 = real_metadata_url,
    trusted_prefix: []const u8 = real_trusted_prefix,
    /// Pausa depois de cada bloco baixado. Só serve para ver a barra andar em demonstrações e capturas.
    chunk_delay_ms: u32 = 0,
};

pub const Error = error{
    MetadataInvalid,
    NoLinuxPackage,
    UntrustedUrl,
    HttpFailed,
    NoContentLength,
    DownloadIncomplete,
    NotEnoughSpace,
    Canceled,
};

pub const Release = struct {
    version: []const u8,
    url: []const u8,
};

const Metadata = struct {
    currentRelease: []const u8,
    releases: []const struct {
        version: []const u8,
        updateTo: struct {
            version: []const u8,
            url: []const u8,
        },
    },
};

const file_scheme = "file://";

/// Extrai do JSON a versão atual e a URL do `.tar.gz` dessa versão.
/// As strings retornadas pertencem ao `arena`.
pub fn parseMetadata(arena: Allocator, json: []const u8, trusted_prefix: []const u8) !Release {
    // `alloc_always`: o `json` é liberado pelo chamador, então as strings precisam ser copiadas.
    const md = std.json.parseFromSliceLeaky(Metadata, arena, json, .{
        .ignore_unknown_fields = true,
        .allocate = .alloc_always,
    }) catch return Error.MetadataInvalid;
    _ = std.SemanticVersion.parse(md.currentRelease) catch return Error.MetadataInvalid;
    for (md.releases) |r| {
        if (!std.mem.eql(u8, r.updateTo.version, md.currentRelease)) continue;
        if (!std.mem.endsWith(u8, r.updateTo.url, ".tar.gz")) continue;
        if (!std.mem.startsWith(u8, r.updateTo.url, trusted_prefix)) return Error.UntrustedUrl;
        return .{ .version = md.currentRelease, .url = r.updateTo.url };
    }
    return Error.NoLinuxPackage;
}

/// Verdadeiro se `latest` for estritamente maior que `installed`.
pub fn isNewer(latest: []const u8, installed: []const u8) bool {
    const l = std.SemanticVersion.parse(latest) catch return false;
    const i = std.SemanticVersion.parse(installed) catch return true;
    return l.order(i) == .gt;
}

/// Lê a versão instalada em `<install_dir>/resources/app/package.json`.
/// Devolve null se o Kiro não estiver instalado ou o arquivo for ilegível.
pub fn installedVersion(io: Io, arena: Allocator, install_dir: []const u8) ?[]const u8 {
    const path = std.fs.path.join(arena, &.{ install_dir, "resources/app/package.json" }) catch return null;
    const data = Dir.cwd().readFileAlloc(io, path, arena, .limited(1 << 20)) catch return null;
    const Pkg = struct { version: []const u8 };
    const pkg = std.json.parseFromSliceLeaky(Pkg, arena, data, .{
        .ignore_unknown_fields = true,
        .allocate = .alloc_always,
    }) catch return null;
    return pkg.version;
}

pub fn fetchLatest(io: Io, gpa: Allocator, arena: Allocator, src: Source, sink: Sink) !Release {
    if (std.mem.startsWith(u8, src.metadata_url, file_scheme)) {
        const path = src.metadata_url[file_scheme.len..];
        const data = Dir.cwd().readFileAlloc(io, path, gpa, .limited(1 << 20)) catch |err| {
            sink.log("Não consegui ler {s} ({s}).", .{ path, @errorName(err) });
            return Error.HttpFailed;
        };
        defer gpa.free(data);
        return parseMetadata(arena, data, src.trusted_prefix);
    }
    var client: std.http.Client = .{ .allocator = gpa, .io = io };
    defer client.deinit();
    var body: Io.Writer.Allocating = .init(gpa);
    defer body.deinit();
    const res = client.fetch(.{
        .location = .{ .url = src.metadata_url },
        .response_writer = &body.writer,
    }) catch |err| {
        sink.log("Não consegui consultar a versão mais recente ({s}).", .{@errorName(err)});
        return Error.HttpFailed;
    };
    if (res.status != .ok) {
        sink.log("O servidor respondeu {d} ao consultar a versão.", .{@intFromEnum(res.status)});
        return Error.HttpFailed;
    }
    return parseMetadata(arena, body.written(), src.trusted_prefix);
}

pub const SpaceCheck = struct {
    ctx: *const anyopaque,
    run: *const fn (ctx: *const anyopaque, content_length: u64) anyerror!void,
};

/// Baixa `url` para `dest_path`. Antes de gravar, chama `space_check` com o tamanho informado pelo servidor.
/// O progresso e o cancelamento passam pelo `sink`.
pub fn download(
    io: Io,
    gpa: Allocator,
    src: Source,
    url: []const u8,
    dest_path: []const u8,
    space_check: SpaceCheck,
    sink: Sink,
) !void {
    if (!std.mem.startsWith(u8, url, src.trusted_prefix)) return Error.UntrustedUrl;

    if (std.mem.startsWith(u8, url, file_scheme)) {
        var in = Dir.cwd().openFile(io, url[file_scheme.len..], .{}) catch |err| {
            sink.log("Não consegui abrir o pacote ({s}).", .{@errorName(err)});
            return Error.HttpFailed;
        };
        defer in.close(io);
        const total = (try in.stat(io)).size;
        try space_check.run(space_check.ctx, total);
        var in_buf: [64 * 1024]u8 = undefined;
        var fr = in.reader(io, &in_buf);
        try pump(io, &fr.interface, dest_path, total, src, sink);
        return;
    }

    var client: std.http.Client = .{ .allocator = gpa, .io = io };
    defer client.deinit();
    const uri = try std.Uri.parse(url);
    var req = client.request(.GET, uri, .{
        .headers = .{ .accept_encoding = .omit },
    }) catch |err| {
        sink.log("Falha ao conectar ({s}).", .{@errorName(err)});
        return Error.HttpFailed;
    };
    defer req.deinit();
    try req.sendBodiless();
    var redirect_buf: [8192]u8 = undefined;
    var response = req.receiveHead(&redirect_buf) catch |err| {
        sink.log("Resposta inválida do servidor ({s}).", .{@errorName(err)});
        return Error.HttpFailed;
    };
    if (response.head.status != .ok) {
        sink.log("O servidor respondeu {d} ao baixar o pacote.", .{@intFromEnum(response.head.status)});
        return Error.HttpFailed;
    }
    const total = response.head.content_length orelse return Error.NoContentLength;
    try space_check.run(space_check.ctx, total);
    var transfer_buf: [64 * 1024]u8 = undefined;
    try pump(io, response.reader(&transfer_buf), dest_path, total, src, sink);
}

/// Copia `total` bytes de `body` para `dest_path`, avisando o progresso a cada ponto percentual.
fn pump(io: Io, body: *Io.Reader, dest_path: []const u8, total: u64, src: Source, sink: Sink) !void {
    var out = try Dir.cwd().createFile(io, dest_path, .{});
    defer out.close(io);
    var out_buf: [64 * 1024]u8 = undefined;
    var fw = out.writer(io, &out_buf);

    var done: u64 = 0;
    var last_pct: u64 = 101;
    sink.progress(0, total);
    while (done < total) {
        if (sink.cancelled()) return Error.Canceled;
        const n = body.stream(&fw.interface, .limited64(@min(total - done, 1 << 20))) catch |err| switch (err) {
            error.EndOfStream => break,
            else => {
                sink.log("A conexão caiu durante o download.", .{});
                return Error.DownloadIncomplete;
            },
        };
        done += n;
        const pct = if (total == 0) 100 else done * 100 / total;
        if (pct != last_pct) {
            last_pct = pct;
            sink.progress(done, total);
        }
        if (src.chunk_delay_ms > 0) Io.sleep(io, .fromMilliseconds(src.chunk_delay_ms), .awake) catch {};
    }
    try fw.interface.flush();
    if (done != total) return Error.DownloadIncomplete;
    sink.progress(total, total);
}

// ---------------------------------------------------------------- testes

const sample =
    \\{"currentRelease":"1.5.49","releases":[
    \\{"version":"1.5.49","updateTo":{"version":"1.5.49","pub_date":"2026-11-26","notes":"x","name":"x","url":"https://prod.download.desktop.kiro.dev/releases/stable/linux-x64/signed/1.5.49/tar/certificate.pem"}},
    \\{"version":"1.5.49","updateTo":{"version":"1.5.49","pub_date":"2026-11-26","notes":"x","name":"x","url":"https://prod.download.desktop.kiro.dev/releases/stable/linux-x64/signed/1.5.49/tar/kiro-ide-1.5.49-stable-linux-x64.tar.gz"}}
    \\]}
;

test "parseMetadata escolhe o .tar.gz da versão atual" {
    var arena: std.heap.ArenaAllocator = .init(std.testing.allocator);
    defer arena.deinit();
    const r = try parseMetadata(arena.allocator(), sample, real_trusted_prefix);
    try std.testing.expectEqualStrings("1.5.49", r.version);
    try std.testing.expect(std.mem.endsWith(u8, r.url, "kiro-ide-1.5.49-stable-linux-x64.tar.gz"));
}

test "parseMetadata não aponta para o buffer de entrada" {
    var arena: std.heap.ArenaAllocator = .init(std.testing.allocator);
    defer arena.deinit();
    const copy = try std.testing.allocator.dupe(u8, sample);
    const r = try parseMetadata(arena.allocator(), copy, real_trusted_prefix);
    std.testing.allocator.free(copy);
    try std.testing.expect(std.mem.startsWith(u8, r.url, real_trusted_prefix));
    try std.testing.expect(!(@intFromPtr(r.url.ptr) >= @intFromPtr(copy.ptr) and @intFromPtr(r.url.ptr) < @intFromPtr(copy.ptr) + copy.len));
}

test "parseMetadata recusa URL fora do prefixo confiável" {
    var arena: std.heap.ArenaAllocator = .init(std.testing.allocator);
    defer arena.deinit();
    const evil =
        \\{"currentRelease":"1.5.49","releases":[{"version":"1.5.49","updateTo":{"version":"1.5.49","url":"https://evil.example/kiro.tar.gz"}}]}
    ;
    try std.testing.expectError(Error.UntrustedUrl, parseMetadata(arena.allocator(), evil, real_trusted_prefix));
}

test "parseMetadata recusa JSON inválido e versão inválida" {
    var arena: std.heap.ArenaAllocator = .init(std.testing.allocator);
    defer arena.deinit();
    try std.testing.expectError(Error.MetadataInvalid, parseMetadata(arena.allocator(), "nao e json", real_trusted_prefix));
    try std.testing.expectError(Error.MetadataInvalid, parseMetadata(arena.allocator(), "{\"currentRelease\":\"abc\",\"releases\":[]}", real_trusted_prefix));
}

test "parseMetadata sem pacote tar.gz" {
    var arena: std.heap.ArenaAllocator = .init(std.testing.allocator);
    defer arena.deinit();
    try std.testing.expectError(Error.NoLinuxPackage, parseMetadata(arena.allocator(), "{\"currentRelease\":\"1.5.49\",\"releases\":[]}", real_trusted_prefix));
}

test "isNewer compara versões numericamente" {
    try std.testing.expect(isNewer("1.5.50", "1.5.49"));
    try std.testing.expect(isNewer("1.10.0", "1.9.9"));
    try std.testing.expect(!isNewer("1.5.49", "1.5.49"));
    try std.testing.expect(!isNewer("1.5.48", "1.5.49"));
    try std.testing.expect(isNewer("1.5.49", "lixo"));
}

test "installedVersion lê o package.json" {
    const io = std.testing.io;
    var tmp = std.testing.tmpDir(.{});
    defer tmp.cleanup();
    try tmp.dir.createDirPath(io, "resources/app");
    try tmp.dir.writeFile(io, .{ .sub_path = "resources/app/package.json", .data = "{\"name\":\"kiro\",\"version\":\"1.5.49\",\"x\":[1,2]}" });
    var arena: std.heap.ArenaAllocator = .init(std.testing.allocator);
    defer arena.deinit();
    var buf: [std.fs.max_path_bytes]u8 = undefined;
    const n = try tmp.dir.realPath(io, &buf);
    try std.testing.expectEqualStrings("1.5.49", installedVersion(io, arena.allocator(), buf[0..n]).?);
    try std.testing.expect(installedVersion(io, arena.allocator(), "/nao/existe") == null);
}
