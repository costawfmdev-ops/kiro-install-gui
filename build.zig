const std = @import("std");

/// Shaders GLSL compilados para SPIR-V pelo glslc e embutidos no binário.
const shaders = [_]struct { file: []const u8, name: []const u8 }{
    .{ .file = "shaders/quad.vert", .name = "quad_vert" },
    .{ .file = "shaders/quad.frag", .name = "quad_frag" },
    .{ .file = "shaders/glyph.vert", .name = "glyph_vert" },
    .{ .file = "shaders/glyph.frag", .name = "glyph_frag" },
    .{ .file = "shaders/mesh.vert", .name = "mesh_vert" },
    .{ .file = "shaders/mesh.frag", .name = "mesh_frag" },
};

pub fn build(b: *std.Build) void {
    const target = b.standardTargetOptions(.{});
    const optimize = b.standardOptimizeOption(.{ .preferred_optimize_mode = .ReleaseSafe });
    const strip = b.option(bool, "strip", "Remove os símbolos de depuração do binário");

    // Motor: só `std`. Testável sem SDL, sem GPU e sem janela.
    const core = b.createModule(.{
        .root_source_file = b.path("src/core/core.zig"),
        .target = target,
        .optimize = optimize,
        .strip = strip,
    });

    // GUI: SDL3 (janela e entrada) + SDL_GPU (desenho) + FreeType (texto). Sem DOM, sem CSS, sem Skia nem Cairo.
    const wf = b.addWriteFiles();
    const header = wf.add("c.h",
        \\#include <SDL3/SDL.h>
        \\#include <ft2build.h>
        \\#include FT_FREETYPE_H
        \\
    );
    const translate = b.addTranslateC(.{
        .root_source_file = header,
        .target = target,
        .optimize = optimize,
        .link_libc = true,
    });
    translate.linkSystemLibrary("sdl3", .{});
    translate.linkSystemLibrary("freetype2", .{});

    const gui_mod = b.createModule(.{
        .root_source_file = b.path("src/main.zig"),
        .target = target,
        .optimize = optimize,
        .link_libc = true,
        .strip = strip,
    });
    gui_mod.addImport("c", translate.createModule());
    gui_mod.addImport("core", core);
    gui_mod.linkSystemLibrary("sdl3", .{});
    gui_mod.linkSystemLibrary("freetype2", .{});
    gui_mod.addAnonymousImport("font_ttf", .{ .root_source_file = b.path("assets/NotoSans-Regular.ttf") });
    gui_mod.addAnonymousImport("icon_rgba", .{ .root_source_file = b.path("assets/icon-128.rgba") });
    for (shaders) |s| {
        const glslc = b.addSystemCommand(&.{ "glslc", "-O" });
        glslc.addFileArg(b.path(s.file));
        glslc.addArg("-o");
        const out = glslc.addOutputFileArg(b.fmt("{s}.spv", .{s.name}));
        gui_mod.addAnonymousImport(s.name, .{ .root_source_file = out });
    }

    const exe = b.addExecutable(.{ .name = "kiro-install-gui", .root_module = gui_mod });
    b.installArtifact(exe);

    const run = b.addRunArtifact(exe);
    run.addPassthruArgs();
    b.step("run", "Abre o instalador").dependOn(&run.step);

    const test_core = b.addRunArtifact(b.addTest(.{ .root_module = core }));
    const test_gui = b.addRunArtifact(b.addTest(.{ .root_module = gui_mod }));
    b.step("test-core", "Testes do motor").dependOn(&test_core.step);
    b.step("test-gui", "Testes da interface").dependOn(&test_gui.step);
    const test_all = b.step("test", "Roda todos os testes");
    test_all.dependOn(&test_core.step);
    test_all.dependOn(&test_gui.step);
}
