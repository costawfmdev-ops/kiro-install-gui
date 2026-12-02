//! Motor do instalador: sem janela, sem SDL. A GUI e os testes importam este módulo como `core`.
pub const sink = @import("sink.zig");
pub const feed = @import("feed.zig");
pub const install = @import("install.zig");
pub const sandbox = @import("sandbox.zig");
pub const elevate = @import("elevate.zig");

test {
    _ = sink;
    _ = feed;
    _ = install;
    _ = sandbox;
    _ = elevate;
}
