//! kiro-install-gui: instalador do Kiro IDE com janela própria. SDL3 abre a janela, SDL_GPU desenha
//! retângulos e glifos, FreeType rasteriza o texto. Sem DOM, sem CSS, sem Skia nem Cairo.
//!
//! Para desenvolver sem mexer no Kiro de verdade, use `--dev`: tudo (servidor de versões, pacote,
//! destino, comando e atalho) vive numa pasta de testes. Para ver a tela sem abrir janela, use
//! `--script` e `--shot`.
const std = @import("std");
const c = @import("c");
const core = @import("core");
const platform = @import("ui/platform.zig");
const gpu = @import("ui/gpu.zig");
const text = @import("ui/text.zig");
const png = @import("ui/png.zig");
const scene_mod = @import("ui/scene.zig");
const draw = @import("ui/draw.zig");
const app_mod = @import("app/app.zig");
const script_mod = @import("app/script.zig");

const usage =
    \\uso: kiro-install-gui [opções]
    \\
    \\Abre a janela do instalador do Kiro IDE.
    \\
    \\sandbox (nada toca no Kiro real, nem usa a rede):
    \\  --dev                    usa a sandbox padrão (~/.cache/kiro-install-gui/sandbox)
    \\  --sandbox <pasta>        usa esta pasta como sandbox (caminho absoluto)
    \\  --reset-sandbox          apaga a sandbox antes de preparar (só se foi criada por este programa)
    \\  --fake-latest <versão>   versão que o servidor falso anuncia (padrão: 1.5.50)
    \\  --fake-installed <v>     instala antes uma versão falsa; "none" remove a instalação
    \\  --slow                   pausa em cada bloco do download, para ver a barra andar
    \\
    \\destino real (sem --dev):
    \\  --install-dir <dir>      padrão: /opt/kiro
    \\  --bin-link <caminho>     padrão: /usr/local/bin/kiro
    \\  --desktop-file <path>    padrão: ~/.local/share/applications/kiro.desktop
    \\
    \\janela e testes:
    \\  --size <LxA>             tamanho lógico da janela (padrão: 560x700)
    \\  --scale <n>              escala fixa (ignora o monitor)
    \\  --script "<passos>"      passos separados por ";": click <id>, drop <arquivo>, wait <ms>,
    \\                           wait-idle, shot <arquivo.png>, quit
    \\  --shot <arquivo.png>     sem janela: espera tudo terminar, grava um PNG e sai
    \\  --headless               sem janela (exige --script ou --shot)
    \\  -h, --help               mostra esta ajuda
    \\
    \\opções internas (usadas pelo relançamento elevado; não use à mão):
    \\  --resume-install-release          após abrir, consulta a versão e instala sozinho
    \\  --resume-install-archive <path>   após abrir, instala este .tar.gz sozinho
    \\  --elevated-env NOME=VALOR         define DISPLAY, WAYLAND_DISPLAY, XDG_RUNTIME_DIR ou HOME
    \\                                    (outros nomes são recusados)
    \\
;

/// Resultado de examinar um argumento como opção interna de retomada.
const ResumeCheck = union(enum) {
    /// O argumento não é uma opção `--resume-*`.
    not_resume,
    /// Opção válida; `consumed` conta os argumentos extras lidos (o caminho).
    ok: struct { action: core.elevate.Resume, consumed: usize },
    /// Rejeitada: o programa deve sair com `resume_exit_code` e esta mensagem.
    rejected: []const u8,
};

const resume_exit_code: u8 = 2;

/// Valida `args[i]` como opção de retomada, sem sair do processo (testável).
fn checkResume(arena: std.mem.Allocator, args: []const []const u8, i: usize) std.mem.Allocator.Error!ResumeCheck {
    const a = args[i];
    if (!std.mem.startsWith(u8, a, "--resume-")) return .not_resume;
    if (std.mem.eql(u8, a, "--resume-install-release")) {
        return .{ .ok = .{ .action = .install_release, .consumed = 0 } };
    }
    if (std.mem.eql(u8, a, "--resume-install-archive")) {
        if (i + 1 >= args.len) {
            return .{ .rejected = "falta o caminho do .tar.gz de --resume-install-archive." };
        }
        return .{ .ok = .{ .action = .{ .install_archive = args[i + 1] }, .consumed = 1 } };
    }
    return .{ .rejected = try std.fmt.allocPrint(arena, "valor de retomada desconhecido: {s} (veja --help)", .{a}) };
}

/// Valida o valor de `--elevated-env`: `NOME=VALOR` com NOME na lista de `core.elevate.elevated_env_names`.
/// Devolve nome e valor, ou `null` se recusado (o chamador sai com `resume_exit_code`).
fn checkElevatedEnv(kv: []const u8) ?struct { name: []const u8, val: []const u8 } {
    const eq = std.mem.indexOfScalar(u8, kv, '=') orelse return null;
    for (core.elevate.elevated_env_names) |n| {
        if (std.mem.eql(u8, kv[0..eq], n)) return .{ .name = n, .val = kv[eq + 1 ..] };
    }
    return null;
}
const Options = struct {
    sandbox: ?[]const u8 = null,
    reset: bool = false,
    fake_latest: []const u8 = "1.5.50",
    fake_installed: ?[]const u8 = null,
    slow: bool = false,
    install_dir: ?[]const u8 = null,
    bin_link: ?[]const u8 = null,
    desktop_file: ?[]const u8 = null,
    size: [2]f32 = .{ 560, 700 },
    scale: ?f32 = null,
    script: ?[]const u8 = null,
    shot: ?[]const u8 = null,
    headless: bool = false,
    /// Ação a iniciar sozinha quando este processo é um relançamento elevado.
    resume_action: ?core.elevate.Resume = null,
};

/// libc (ligada via SDL); `std.c` não expõe setenv.
extern "c" fn setenv(name: [*:0]const u8, value: [*:0]const u8, overwrite: c_int) c_int;
fn fatal(comptime fmt: []const u8, args: anytype) noreturn {
    std.debug.print("erro: " ++ fmt ++ "\n", args);
    std.process.exit(2);
}

fn parseArgs(args: []const [:0]const u8, home: []const u8, arena: std.mem.Allocator) !Options {
    var o: Options = .{};
    var i: usize = 0;
    while (i < args.len) : (i += 1) {
        const a: []const u8 = args[i];
        if (std.mem.eql(u8, a, "-h") or std.mem.eql(u8, a, "--help")) {
            std.debug.print("{s}", .{usage});
            std.process.exit(0);
        } else if (std.mem.eql(u8, a, "--dev")) {
            o.sandbox = try std.fs.path.join(arena, &.{ home, ".cache/kiro-install-gui/sandbox" });
        } else if (std.mem.eql(u8, a, "--reset-sandbox")) {
            o.reset = true;
        } else if (std.mem.eql(u8, a, "--slow")) {
            o.slow = true;
        } else if (std.mem.eql(u8, a, "--headless")) {
            o.headless = true;
        } else if (std.mem.eql(u8, a, "--sandbox")) {
            o.sandbox = try value(args, &i);
        } else if (std.mem.eql(u8, a, "--fake-latest")) {
            o.fake_latest = try value(args, &i);
        } else if (std.mem.eql(u8, a, "--fake-installed")) {
            o.fake_installed = try value(args, &i);
        } else if (std.mem.eql(u8, a, "--install-dir")) {
            o.install_dir = try value(args, &i);
        } else if (std.mem.eql(u8, a, "--bin-link")) {
            o.bin_link = try value(args, &i);
        } else if (std.mem.eql(u8, a, "--desktop-file")) {
            o.desktop_file = try value(args, &i);
        } else if (std.mem.eql(u8, a, "--script")) {
            o.script = try value(args, &i);
        } else if (std.mem.eql(u8, a, "--shot")) {
            o.shot = try value(args, &i);
        } else if (std.mem.eql(u8, a, "--scale")) {
            const v = try value(args, &i);
            o.scale = std.fmt.parseFloat(f32, v) catch fatal("--scale inválido: {s}", .{v});
        } else if (std.mem.eql(u8, a, "--size")) {
            const v = try value(args, &i);
            const x = std.mem.indexOfScalar(u8, v, 'x') orelse fatal("--size espera LxA, recebi {s}", .{v});
            const w = std.fmt.parseFloat(f32, v[0..x]) catch fatal("--size inválido: {s}", .{v});
            const h = std.fmt.parseFloat(f32, v[x + 1 ..]) catch fatal("--size inválido: {s}", .{v});
            o.size = .{ w, h };
        } else if (std.mem.eql(u8, a, core.elevate.elevated_env_flag)) {
            const kv = try value(args, &i);
            const e = checkElevatedEnv(kv) orelse fatal("--elevated-env só aceita DISPLAY, WAYLAND_DISPLAY, XDG_RUNTIME_DIR e HOME como NOME=VALOR, recebi: {s}", .{kv});
            // Antes de SDL/janela. libc está ligada via SDL. Nome é literal da whitelist; valor vem do argv.
            const val_z = try arena.dupeSentinel(u8, e.val, 0);
            const name_z = try arena.dupeSentinel(u8, e.name, 0);
            if (setenv(name_z, val_z, 1) != 0) fatal("setenv falhou para {s}", .{e.name});
        } else if (std.mem.startsWith(u8, a, "--resume-")) {
            const as_slices = try arena.alloc([]const u8, args.len);
            for (args, as_slices) |s, *d| d.* = s;
            switch (try checkResume(arena, as_slices, i)) {
                .ok => |r| {
                    o.resume_action = r.action;
                    i += r.consumed;
                },
                .rejected => |msg| fatal("{s}", .{msg}),
                .not_resume => unreachable,
            }
        } else {
            fatal("opção desconhecida: {s} (veja --help)", .{a});
        }
    }
    if (o.shot != null) o.headless = true;
    if (o.headless and o.script == null and o.shot == null) fatal("--headless exige --script ou --shot.", .{});
    if (o.sandbox == null and (o.reset or o.fake_installed != null or o.slow)) {
        fatal("--reset-sandbox, --fake-installed e --slow só valem com --dev ou --sandbox.", .{});
    }
    return o;
}

fn value(args: []const [:0]const u8, i: *usize) ![]const u8 {
    i.* += 1;
    if (i.* >= args.len) fatal("falta o valor de {s}.", .{args[i.* - 1]});
    return args[i.*];
}

pub fn main(init: std.process.Init) !void {
    const gpa = init.gpa;
    const arena = init.arena.allocator();
    const io = init.io;
    const args = try init.minimal.args.toSlice(arena);
    const home = init.environ_map.get("HOME") orelse fatal("variável HOME não definida.", .{});
    const o = try parseArgs(args[1..], home, arena);

    // ---- Configuração do instalador: sandbox ou sistema de verdade.
    var cfg: core.install.Config = undefined;
    if (o.sandbox) |root| {
        if (!std.fs.path.isAbsolute(root)) fatal("a sandbox precisa de um caminho absoluto: {s}", .{root});
        const sb: core.sandbox.Options = .{
            .latest = o.fake_latest,
            .installed = o.fake_installed,
            .reset = o.reset,
            .chunk_delay_ms = if (o.slow) 150 else 0,
        };
        core.sandbox.prepare(io, arena, root, sb) catch |err| switch (err) {
            error.NotASandbox => fatal("{s} existe e não é uma sandbox deste programa. Escolha outra pasta.", .{root}),
            else => fatal("não consegui preparar a sandbox ({s}).", .{@errorName(err)}),
        };
        cfg = try core.sandbox.config(arena, root, sb);
    } else {
        const tmp_base = init.environ_map.get("TMPDIR") orelse try std.fs.path.join(arena, &.{ home, ".cache/kiro-install-gui" });
        cfg = .{
            .install_dir = o.install_dir orelse "/opt/kiro",
            .bin_link = o.bin_link orelse "/usr/local/bin/kiro",
            .desktop_file = o.desktop_file orelse try std.fs.path.join(arena, &.{ home, ".local/share/applications/kiro.desktop" }),
            .tmp_base = tmp_base,
        };
    }
    core.install.validateInstallDir(cfg.install_dir) catch fatal("pasta de instalação insegura: {s}", .{cfg.install_dir});

    // ---- Roteiro de teste.
    var steps: []const script_mod.Step = &.{};
    if (o.script) |s| steps = script_mod.parse(arena, s) catch |err| fatal("--script inválido ({s}).", .{@errorName(err)});
    if (o.shot) |f| {
        const extra = try arena.alloc(script_mod.Step, steps.len + 2);
        @memcpy(extra[0..steps.len], steps);
        extra[steps.len] = .wait_idle;
        extra[steps.len + 1] = .{ .shot = f };
        steps = extra;
    }
    const headless = o.headless;

    // ---- Janela, GPU, texto.
    var plat = try platform.Platform.init("Instalador do Kiro", @intFromFloat(o.size[0]), @intFromFloat(o.size[1]), headless);
    defer plat.deinit();
    plat.fixed_scale = o.scale != null;
    var scale: f32 = if (headless) (o.scale orelse 1) else (o.scale orelse plat.scale());
    var r = try gpu.Renderer.init(gpa, plat.window, text.default_atlas_size);
    defer r.deinit();
    var ts = try text.TextSystem.init(gpa, @embedFile("font_ttf"), scale, text.default_atlas_size);
    defer ts.deinit();

    var scene = scene_mod.Scene.init(gpa);
    defer scene.deinit();
    var ui = draw.Ui.init(gpa, &scene, &ts);
    defer ui.deinit();
    var app = app_mod.App.init(gpa, io, &plat, &ui, cfg, o.sandbox, o.resume_action);
    defer app.deinit();
    // Relançamento elevado ao clicar em instalar. Fica ligado só fora da sandbox e de um processo já retomado.
    if (o.resume_action == null) {
        var orig: std.ArrayList([]const u8) = .empty;
        // Sem `--elevated-env NOME=VALOR`: o relançamento os acrescenta, e não podem duplicar.
        var k: usize = 1;
        while (k < args.len) : (k += 1) {
            if (std.mem.eql(u8, args[k], core.elevate.elevated_env_flag)) {
                k += 1;
                continue;
            }
            try orig.append(arena, args[k]);
        }
        app.relaunch = .{
            .exe_path = try std.process.executablePathAlloc(io, arena),
            .args = orig.items,
            .environ = init.environ_map,
            .in_sandbox = o.sandbox != null,
            .already_root = std.os.linux.geteuid() == 0,
        };
    }
    app.startCheck();

    var events: std.ArrayList(platform.Event) = .empty;
    defer events.deinit(gpa);
    var pixels: std.ArrayList(u8) = .empty;
    defer pixels.deinit(gpa);

    const start_ns = platform.Platform.nowNs();
    var dirty = true;
    var painted_once = false;
    var step_i: usize = 0;
    var wait_until: u64 = 0;
    var step_started: u64 = 0;
    var pending_shot: ?[]const u8 = null;
    var exit_code: u8 = 0;

    while (!app.quit) {
        const now = platform.Platform.nowNs();
        const step_ready = step_i < steps.len and painted_once and now >= wait_until and pending_shot == null;
        var timeout: i32 = if (dirty or !painted_once or step_ready) 0 else if (app.animating()) 16 else -1;
        if (timeout < 0 and step_i < steps.len) timeout = 20;
        if (headless and timeout < 0) timeout = 0;

        events.clearRetainingCapacity();
        try plat.poll(gpa, &events, timeout);
        for (events.items) |ev| {
            switch (ev) {
                .resized, .expose, .wake => dirty = true,
                .scale_changed => |s| {
                    const fresh = try text.TextSystem.init(gpa, @embedFile("font_ttf"), s, ts.atlas_size);
                    ts.deinit();
                    ts = fresh;
                    scale = s;
                    dirty = true;
                },
                .message => |m| m.run(m.ctx),
                else => {
                    app.event(ev);
                    dirty = true;
                },
            }
        }

        // Um passo do roteiro entra por último, como se fosse mais um evento da plataforma.
        if (step_ready) {
            if (step_started == 0) step_started = now;
            const before = step_i;
            switch (steps[step_i]) {
                .click => |id| {
                    if (app.rectOf(id)) |rect| {
                        const p = [2]f32{ rect.x + rect.w / 2, rect.y + rect.h / 2 };
                        app.event(.{ .mouse_move = p });
                        app.event(.{ .mouse_down = .{ .pos = p, .button = .left } });
                        app.event(.{ .mouse_up = .{ .pos = p, .button = .left } });
                        step_i += 1;
                    } else if (now - step_started > 5 * std.time.ns_per_s) {
                        std.debug.print("erro: o botão '{s}' não apareceu em 5 s.\n", .{id});
                        exit_code = 1;
                        break;
                    }
                },
                .drop => |path| {
                    app.event(.{ .drop_file = path });
                    step_i += 1;
                },
                .wait => |ms| {
                    wait_until = now + @as(u64, ms) * std.time.ns_per_ms;
                    step_i += 1;
                },
                .wait_idle => {
                    if (app.idle()) {
                        step_i += 1;
                    } else if (now - step_started > 120 * std.time.ns_per_s) {
                        std.debug.print("erro: o instalador não terminou em 120 s.\n", .{});
                        exit_code = 1;
                        break;
                    }
                },
                .shot => |file| {
                    pending_shot = file;
                    step_i += 1;
                },
                .quit => {
                    app.quit = true;
                    step_i += 1;
                },
            }
            if (step_i != before) step_started = 0;
            dirty = true;
        }

        app.update();
        if (app.animating()) dirty = true;

        if (dirty or !painted_once) {
            dirty = false;
            const px = plat.pixelSize();
            const logical: [2]f32 = if (headless) o.size else .{ @as(f32, @floatFromInt(px[0])) / scale, @as(f32, @floatFromInt(px[1])) / scale };
            ui.scale = scale;
            const t_ms = (platform.Platform.nowNs() - start_ns) / std.time.ns_per_ms;
            // Um reinício do atlas no meio do quadro invalida as posições dos glifos já emitidos: refaz.
            ts.beginFrame();
            var pass: u32 = 0;
            while (pass < 4) : (pass += 1) {
                const resets_before = ts.resets_this_frame;
                scene.reset();
                try app.paint(logical[0], logical[1], t_ms);
                if (ts.resets_this_frame == resets_before) break;
            }
            const capture = pending_shot != null;
            try r.frame(&scene, .{
                .logical = logical,
                .scale = scale,
                .clear = draw.theme.bg,
                .present = !headless,
                .readback = if (capture) &pixels else null,
                .atlas_pixels = if (ts.dirty) ts.pixels else null,
            });
            ts.dirty = false;
            painted_once = true;
            if (pending_shot) |file| {
                pending_shot = null;
                const w: u32 = @intFromFloat(@round(logical[0] * scale));
                const h: u32 = @intFromFloat(@round(logical[1] * scale));
                const bytes = try png.encode(gpa, w, h, pixels.items);
                defer gpa.free(bytes);
                try std.Io.Dir.cwd().writeFile(io, .{ .sub_path = file, .data = bytes });
                std.debug.print("captura salva em {s} ({d}x{d})\n", .{ file, w, h });
            }
        }

        // Roteiro terminado: no modo sem janela, sai quando nada mais está rodando.
        if (headless and painted_once and step_i >= steps.len and pending_shot == null and app.idle()) break;
    }
    if (exit_code != 0) std.process.exit(exit_code);
}

test "checkResume aceita as opções internas e rejeita o resto" {
    var arena_state = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena_state.deinit();
    const arena = arena_state.allocator();

    try std.testing.expect((try checkResume(arena, &.{"--dev"}, 0)) == .not_resume);

    const rel = try checkResume(arena, &.{"--resume-install-release"}, 0);
    try std.testing.expect(rel.ok.action == .install_release and rel.ok.consumed == 0);

    const arc = try checkResume(arena, &.{ "--resume-install-archive", "/tmp/k.tar.gz" }, 0);
    try std.testing.expectEqualStrings("/tmp/k.tar.gz", arc.ok.action.install_archive);
    try std.testing.expectEqual(@as(usize, 1), arc.ok.consumed);

    const missing = try checkResume(arena, &.{"--resume-install-archive"}, 0);
    try std.testing.expect(std.mem.indexOf(u8, missing.rejected, "caminho") != null);

    const unknown = try checkResume(arena, &.{"--resume-foo"}, 0);
    try std.testing.expect(std.mem.indexOf(u8, unknown.rejected, "--resume-foo") != null);
    try std.testing.expectEqual(@as(u8, 2), resume_exit_code);
}

test "checkElevatedEnv só aceita a whitelist" {
    const ok = checkElevatedEnv("DISPLAY=:0").?;
    try std.testing.expectEqualStrings("DISPLAY", ok.name);
    try std.testing.expectEqualStrings(":0", ok.val);
    try std.testing.expectEqualStrings("a=b", checkElevatedEnv("HOME=a=b").?.val);
    try std.testing.expect(checkElevatedEnv("LD_PRELOAD=/x.so") == null);
    try std.testing.expect(checkElevatedEnv("DISPLAYX=1") == null);
    try std.testing.expect(checkElevatedEnv("DISPLAY") == null);
    try std.testing.expect(checkElevatedEnv("=x") == null);
}
test {
    _ = script_mod;
    _ = @import("ui/draw.zig");
    _ = @import("ui/scene.zig");
    _ = @import("ui/text.zig");
}
