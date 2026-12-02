//! Trabalho em segundo plano: consulta, download e instalação rodam numa thread, e a janela continua
//! respondendo. A thread só escreve em átomos e em buffers fixos; a janela lê quando acorda.
const std = @import("std");
const core = @import("core");
const install = core.install;
const feed = core.feed;
const sink_mod = core.sink;

pub const Kind = enum { check, install_release, install_archive, relaunch };

/// Dados para o relançamento elevado (Kind.relaunch). Os textos precisam viver mais que o trabalho.
pub const Relaunch = struct {
    exe_path: []const u8,
    /// Argumentos originais, sem as opções `--resume-*`.
    args: []const []const u8,
    environ: *const core.elevate.Environ,
    in_sandbox: bool,
    already_root: bool,
};
pub const State = enum(u8) { running, done, failed, canceled };

pub const max_lines = 64;
pub const line_cap = 200;

pub const Job = struct {
    kind: Kind,
    io: std.Io,
    gpa: std.mem.Allocator,
    cfg: install.Config,
    /// Chamada quando algo muda, para acordar o laço de quadros. Pode ser chamada de qualquer thread.
    wake_ctx: *const anyopaque,
    wake_fn: *const fn (ctx: *const anyopaque) void,

    arena: std.heap.ArenaAllocator,
    release: ?feed.Release = null,
    archive: ?[]const u8 = null,
    relaunch: ?Relaunch = null,
    /// Resultado de `Kind.relaunch`, preenchido antes de `state` mudar.
    relaunch_outcome: ?core.elevate.Outcome = null,

    state: std.atomic.Value(State) = .init(.running),
    stage: std.atomic.Value(sink_mod.Stage) = .init(.idle),
    done: std.atomic.Value(u64) = .init(0),
    total: std.atomic.Value(u64) = .init(0),
    cancel: std.atomic.Value(bool) = .init(false),
    /// Depois que o destino começa a mudar, cancelar deixa de ser possível.
    point_of_no_return: std.atomic.Value(bool) = .init(false),
    thread: ?std.Thread = null,

    // Linhas de log: uma só thread escreve. A linha é gravada por inteiro antes de `lines` subir.
    log_buf: [max_lines][line_cap]u8 = undefined,
    log_len: [max_lines]u8 = @splat(0),
    lines: std.atomic.Value(u32) = .init(0),

    // Preenchidos antes de `state` mudar para done ou failed.
    check_result: ?install.Check = null,
    err: ?anyerror = null,

    pub const Args = struct {
        kind: Kind,
        io: std.Io,
        gpa: std.mem.Allocator,
        cfg: install.Config,
        wake_ctx: *const anyopaque,
        wake_fn: *const fn (ctx: *const anyopaque) void,
        release: ?feed.Release = null,
        archive: ?[]const u8 = null,
        relaunch: ?Relaunch = null,
    };

    pub fn start(a: Args) !*Job {
        const page = std.heap.page_allocator;
        const job = try page.create(Job);
        errdefer page.destroy(job);
        job.* = .{
            .kind = a.kind,
            .io = a.io,
            .gpa = a.gpa,
            .cfg = a.cfg,
            .wake_ctx = a.wake_ctx,
            .wake_fn = a.wake_fn,
            .arena = .init(page),
        };
        errdefer job.arena.deinit();
        const arena = job.arena.allocator();
        if (a.release) |r| job.release = .{ .version = try arena.dupe(u8, r.version), .url = try arena.dupe(u8, r.url) };
        if (a.archive) |p| job.archive = try arena.dupe(u8, p);
        job.relaunch = a.relaunch;
        job.thread = try std.Thread.spawn(.{}, run, .{job});
        return job;
    }

    /// Só chame depois que a thread terminou (state diferente de running).
    pub fn destroy(self: *Job) void {
        if (self.thread) |t| t.join();
        const page = std.heap.page_allocator;
        self.arena.deinit();
        page.destroy(self);
    }

    pub fn running(self: *const Job) bool {
        return self.state.load(.acquire) == .running;
    }

    pub fn requestCancel(self: *Job) void {
        self.cancel.store(true, .release);
    }

    pub fn canCancel(self: *const Job) bool {
        return self.running() and !self.point_of_no_return.load(.acquire);
    }

    pub fn line(self: *const Job, i: usize) []const u8 {
        return self.log_buf[i][0..self.log_len[i]];
    }

    pub fn lineCount(self: *const Job) usize {
        return self.lines.load(.acquire);
    }

    fn sink(self: *Job) sink_mod.Sink {
        return .{
            .ctx = self,
            .stage_fn = onStage,
            .progress_fn = onProgress,
            .log_fn = onLog,
            .cancelled_fn = onCancelled,
        };
    }

    fn wake(self: *const Job) void {
        self.wake_fn(self.wake_ctx);
    }

    fn onStage(ctx: *anyopaque, s: sink_mod.Stage) void {
        const self: *Job = @ptrCast(@alignCast(ctx));
        if (s == .installing) self.point_of_no_return.store(true, .release);
        self.stage.store(s, .release);
        self.done.store(0, .release);
        self.total.store(0, .release);
        self.wake();
    }

    fn onProgress(ctx: *anyopaque, done: u64, total: u64) void {
        const self: *Job = @ptrCast(@alignCast(ctx));
        self.done.store(done, .release);
        self.total.store(total, .release);
        self.wake();
    }

    fn onLog(ctx: *anyopaque, text: []const u8) void {
        const self: *Job = @ptrCast(@alignCast(ctx));
        const n = self.lines.load(.monotonic);
        if (n >= max_lines) return;
        const len = @min(text.len, line_cap);
        @memcpy(self.log_buf[n][0..len], text[0..len]);
        self.log_len[n] = @intCast(len);
        self.lines.store(n + 1, .release);
        self.wake();
    }

    fn onCancelled(ctx: *anyopaque) bool {
        const self: *Job = @ptrCast(@alignCast(ctx));
        return self.cancel.load(.acquire);
    }

    fn run(self: *Job) void {
        const arena = self.arena.allocator();
        const sk = self.sink();
        const result: anyerror!void = switch (self.kind) {
            .check => blk: {
                const c = install.check(self.io, self.gpa, arena, self.cfg, sk) catch |e| break :blk e;
                self.check_result = c;
                break :blk {};
            },
            .install_release => install.installRelease(self.io, self.gpa, arena, self.cfg, self.release.?, sk),
            .install_archive => install.installArchive(self.io, arena, self.cfg, self.archive.?, sk),
            .relaunch => blk: {
                const r = self.relaunch.?;
                const action: core.elevate.Resume = if (self.archive) |p| .{ .install_archive = p } else .install_release;
                self.relaunch_outcome = core.elevate.maybeRelaunch(
                    self.io,
                    arena,
                    self.cfg,
                    r.exe_path,
                    r.args,
                    r.environ,
                    action,
                    r.in_sandbox,
                    r.already_root,
                    core.elevate.spawnAndWait,
                ) catch |e| break :blk e;
                break :blk {};
            },
        };
        if (result) |_| {
            self.state.store(.done, .release);
        } else |err| {
            self.err = err;
            self.state.store(if (err == error.Canceled) .canceled else .failed, .release);
        }
        self.wake();
    }
};
