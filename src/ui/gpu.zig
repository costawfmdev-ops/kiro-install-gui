//! Renderizador sobre SDL_GPU. Recebe uma `Scene` e desenha os três pipelines (quad, glifo, malha) numa textura
//! RGBA8 fora da tela. Essa textura é copiada para a janela (apresentar) e/ou lida de volta (captura).
//! A interface é pequena de propósito: trocar por Vulkan direto mexe só neste arquivo.
const std = @import("std");
const c = @import("c");
const scene_mod = @import("scene.zig");
const platform = @import("platform.zig");
const Scene = scene_mod.Scene;

const spv_quad_vert = @embedFile("quad_vert");
const spv_quad_frag = @embedFile("quad_frag");
const spv_glyph_vert = @embedFile("glyph_vert");
const spv_glyph_frag = @embedFile("glyph_frag");
const spv_mesh_vert = @embedFile("mesh_vert");
const spv_mesh_frag = @embedFile("mesh_frag");

const target_format = c.SDL_GPU_TEXTUREFORMAT_R8G8B8A8_UNORM;

const Buf = struct {
    buf: ?*c.SDL_GPUBuffer = null,
    cap: u32 = 0,
};

pub const Stats = struct {
    frames: u64 = 0,
    draw_calls: u32 = 0,
    quads: u32 = 0,
    glyphs: u32 = 0,
    verts: u32 = 0,
};

pub const Renderer = struct {
    gpa: std.mem.Allocator,
    dev: *c.SDL_GPUDevice,
    window: ?*c.SDL_Window,
    target: ?*c.SDL_GPUTexture = null,
    tw: u32 = 0,
    th: u32 = 0,
    quad_pl: *c.SDL_GPUGraphicsPipeline,
    glyph_pl: *c.SDL_GPUGraphicsPipeline,
    mesh_pl: *c.SDL_GPUGraphicsPipeline,
    sampler: *c.SDL_GPUSampler,
    atlas: *c.SDL_GPUTexture,
    atlas_size: u32,
    quad_buf: Buf = .{},
    glyph_buf: Buf = .{},
    vert_buf: Buf = .{},
    stats: Stats = .{},

    pub fn init(gpa: std.mem.Allocator, window: ?*c.SDL_Window, atlas_size: u32) !Renderer {
        const dev = c.SDL_CreateGPUDevice(c.SDL_GPU_SHADERFORMAT_SPIRV, false, null) orelse return platform.sdlFail("SDL_CreateGPUDevice");
        errdefer c.SDL_DestroyGPUDevice(dev);
        if (window) |w| {
            if (!c.SDL_ClaimWindowForGPUDevice(dev, w)) return platform.sdlFail("SDL_ClaimWindowForGPUDevice");
            _ = c.SDL_SetGPUSwapchainParameters(dev, w, c.SDL_GPU_SWAPCHAINCOMPOSITION_SDR, c.SDL_GPU_PRESENTMODE_VSYNC);
        }

        const quad_attrs = [_]Attr{
            .{ .loc = 0, .fmt = c.SDL_GPU_VERTEXELEMENTFORMAT_FLOAT4, .off = 0 },
            .{ .loc = 1, .fmt = c.SDL_GPU_VERTEXELEMENTFORMAT_FLOAT4, .off = 16 },
            .{ .loc = 2, .fmt = c.SDL_GPU_VERTEXELEMENTFORMAT_FLOAT4, .off = 32 },
            .{ .loc = 3, .fmt = c.SDL_GPU_VERTEXELEMENTFORMAT_FLOAT4, .off = 48 },
            .{ .loc = 4, .fmt = c.SDL_GPU_VERTEXELEMENTFORMAT_FLOAT2, .off = 64 },
        };
        const glyph_attrs = [_]Attr{
            .{ .loc = 0, .fmt = c.SDL_GPU_VERTEXELEMENTFORMAT_FLOAT4, .off = 0 },
            .{ .loc = 1, .fmt = c.SDL_GPU_VERTEXELEMENTFORMAT_FLOAT4, .off = 16 },
            .{ .loc = 2, .fmt = c.SDL_GPU_VERTEXELEMENTFORMAT_FLOAT4, .off = 32 },
            .{ .loc = 3, .fmt = c.SDL_GPU_VERTEXELEMENTFORMAT_FLOAT4, .off = 48 },
        };
        const mesh_attrs = [_]Attr{
            .{ .loc = 0, .fmt = c.SDL_GPU_VERTEXELEMENTFORMAT_FLOAT2, .off = 0 },
            .{ .loc = 1, .fmt = c.SDL_GPU_VERTEXELEMENTFORMAT_FLOAT4, .off = 8 },
        };
        const quad_pl = try makePipeline(gpa, dev, spv_quad_vert, spv_quad_frag, 0, &quad_attrs, @sizeOf(scene_mod.Quad), c.SDL_GPU_VERTEXINPUTRATE_INSTANCE);
        const glyph_pl = try makePipeline(gpa, dev, spv_glyph_vert, spv_glyph_frag, 1, &glyph_attrs, @sizeOf(scene_mod.Glyph), c.SDL_GPU_VERTEXINPUTRATE_INSTANCE);
        const mesh_pl = try makePipeline(gpa, dev, spv_mesh_vert, spv_mesh_frag, 0, &mesh_attrs, @sizeOf(scene_mod.Vertex), c.SDL_GPU_VERTEXINPUTRATE_VERTEX);

        var si = std.mem.zeroes(c.SDL_GPUSamplerCreateInfo);
        si.min_filter = c.SDL_GPU_FILTER_LINEAR;
        si.mag_filter = c.SDL_GPU_FILTER_LINEAR;
        si.mipmap_mode = c.SDL_GPU_SAMPLERMIPMAPMODE_NEAREST;
        si.address_mode_u = c.SDL_GPU_SAMPLERADDRESSMODE_CLAMP_TO_EDGE;
        si.address_mode_v = c.SDL_GPU_SAMPLERADDRESSMODE_CLAMP_TO_EDGE;
        si.address_mode_w = c.SDL_GPU_SAMPLERADDRESSMODE_CLAMP_TO_EDGE;
        const sampler = c.SDL_CreateGPUSampler(dev, &si) orelse return platform.sdlFail("SDL_CreateGPUSampler");

        var ti = std.mem.zeroes(c.SDL_GPUTextureCreateInfo);
        ti.type = c.SDL_GPU_TEXTURETYPE_2D;
        ti.format = c.SDL_GPU_TEXTUREFORMAT_R8_UNORM;
        ti.usage = c.SDL_GPU_TEXTUREUSAGE_SAMPLER;
        ti.width = atlas_size;
        ti.height = atlas_size;
        ti.layer_count_or_depth = 1;
        ti.num_levels = 1;
        ti.sample_count = c.SDL_GPU_SAMPLECOUNT_1;
        const atlas = c.SDL_CreateGPUTexture(dev, &ti) orelse return platform.sdlFail("SDL_CreateGPUTexture (atlas)");

        return .{
            .gpa = gpa,
            .dev = dev,
            .window = window,
            .quad_pl = quad_pl,
            .glyph_pl = glyph_pl,
            .mesh_pl = mesh_pl,
            .sampler = sampler,
            .atlas = atlas,
            .atlas_size = atlas_size,
        };
    }

    pub fn deinit(self: *Renderer) void {
        _ = c.SDL_WaitForGPUIdle(self.dev);
        for ([_]*Buf{ &self.quad_buf, &self.glyph_buf, &self.vert_buf }) |b| {
            if (b.buf) |p| c.SDL_ReleaseGPUBuffer(self.dev, p);
        }
        if (self.target) |t| c.SDL_ReleaseGPUTexture(self.dev, t);
        c.SDL_ReleaseGPUTexture(self.dev, self.atlas);
        c.SDL_ReleaseGPUSampler(self.dev, self.sampler);
        c.SDL_ReleaseGPUGraphicsPipeline(self.dev, self.quad_pl);
        c.SDL_ReleaseGPUGraphicsPipeline(self.dev, self.glyph_pl);
        c.SDL_ReleaseGPUGraphicsPipeline(self.dev, self.mesh_pl);
        if (self.window) |w| c.SDL_ReleaseWindowFromGPUDevice(self.dev, w);
        c.SDL_DestroyGPUDevice(self.dev);
    }

    pub fn driverName(self: *const Renderer) []const u8 {
        return std.mem.span(c.SDL_GetGPUDeviceDriver(self.dev));
    }

    fn ensureTarget(self: *Renderer, w: u32, h: u32) !void {
        if (self.target != null and self.tw == w and self.th == h) return;
        if (self.target) |t| {
            _ = c.SDL_WaitForGPUIdle(self.dev);
            c.SDL_ReleaseGPUTexture(self.dev, t);
        }
        var ti = std.mem.zeroes(c.SDL_GPUTextureCreateInfo);
        ti.type = c.SDL_GPU_TEXTURETYPE_2D;
        ti.format = target_format;
        ti.usage = c.SDL_GPU_TEXTUREUSAGE_COLOR_TARGET | c.SDL_GPU_TEXTUREUSAGE_SAMPLER;
        ti.width = w;
        ti.height = h;
        ti.layer_count_or_depth = 1;
        ti.num_levels = 1;
        ti.sample_count = c.SDL_GPU_SAMPLECOUNT_1;
        self.target = c.SDL_CreateGPUTexture(self.dev, &ti) orelse return platform.sdlFail("SDL_CreateGPUTexture (alvo)");
        self.tw = w;
        self.th = h;
    }

    fn ensureBuf(self: *Renderer, b: *Buf, bytes: u32) !void {
        if (bytes <= b.cap) return;
        if (b.buf) |p| {
            _ = c.SDL_WaitForGPUIdle(self.dev);
            c.SDL_ReleaseGPUBuffer(self.dev, p);
        }
        const cap = @max(bytes * 2, 64 * 1024);
        var bi = std.mem.zeroes(c.SDL_GPUBufferCreateInfo);
        bi.usage = c.SDL_GPU_BUFFERUSAGE_VERTEX;
        bi.size = cap;
        b.buf = c.SDL_CreateGPUBuffer(self.dev, &bi) orelse return platform.sdlFail("SDL_CreateGPUBuffer");
        b.cap = cap;
    }

    pub const FrameOpts = struct {
        /// Tamanho lógico da interface e pixels físicos por unidade lógica.
        logical: [2]f32,
        scale: f32,
        clear: scene_mod.Color,
        /// Copia o resultado para a janela.
        present: bool,
        /// Se não for nulo, recebe os pixels RGBA do quadro (linhas coladas, tamanho `pixel_w * pixel_h * 4`).
        readback: ?*std.ArrayList(u8) = null,
        /// Pixels do atlas de glifos, se mudaram desde o último quadro.
        atlas_pixels: ?[]const u8 = null,
    };

    pub fn frame(self: *Renderer, scene: *const Scene, o: FrameOpts) !void {
        const pw: u32 = @intFromFloat(@max(1, @round(o.logical[0] * o.scale)));
        const ph: u32 = @intFromFloat(@max(1, @round(o.logical[1] * o.scale)));
        try self.ensureTarget(pw, ph);

        const qb: u32 = @intCast(scene.quads.items.len * @sizeOf(scene_mod.Quad));
        const gb: u32 = @intCast(scene.glyphs.items.len * @sizeOf(scene_mod.Glyph));
        const vb: u32 = @intCast(scene.verts.items.len * @sizeOf(scene_mod.Vertex));
        try self.ensureBuf(&self.quad_buf, qb);
        try self.ensureBuf(&self.glyph_buf, gb);
        try self.ensureBuf(&self.vert_buf, vb);

        const cmd = c.SDL_AcquireGPUCommandBuffer(self.dev) orelse return platform.sdlFail("SDL_AcquireGPUCommandBuffer");
        errdefer _ = c.SDL_CancelGPUCommandBuffer(cmd);

        // 1. Envio de dados: atlas (se mudou) e instâncias, por um único buffer de transferência.
        const atlas_bytes: u32 = if (o.atlas_pixels) |p| @intCast(p.len) else 0;
        const total = atlas_bytes + qb + gb + vb;
        if (total > 0) {
            var tci = std.mem.zeroes(c.SDL_GPUTransferBufferCreateInfo);
            tci.usage = c.SDL_GPU_TRANSFERBUFFERUSAGE_UPLOAD;
            tci.size = total;
            const tb = c.SDL_CreateGPUTransferBuffer(self.dev, &tci) orelse return platform.sdlFail("SDL_CreateGPUTransferBuffer");
            defer c.SDL_ReleaseGPUTransferBuffer(self.dev, tb);
            const mapped: [*]u8 = @ptrCast(c.SDL_MapGPUTransferBuffer(self.dev, tb, false) orelse return platform.sdlFail("SDL_MapGPUTransferBuffer"));
            var off: usize = 0;
            if (o.atlas_pixels) |p| {
                @memcpy(mapped[off..][0..p.len], p);
                off += p.len;
            }
            @memcpy(mapped[off..][0..qb], std.mem.sliceAsBytes(scene.quads.items));
            off += qb;
            @memcpy(mapped[off..][0..gb], std.mem.sliceAsBytes(scene.glyphs.items));
            off += gb;
            @memcpy(mapped[off..][0..vb], std.mem.sliceAsBytes(scene.verts.items));
            c.SDL_UnmapGPUTransferBuffer(self.dev, tb);

            const cp = c.SDL_BeginGPUCopyPass(cmd) orelse return platform.sdlFail("SDL_BeginGPUCopyPass");
            var src_off: u32 = 0;
            if (o.atlas_pixels != null) {
                var src = std.mem.zeroes(c.SDL_GPUTextureTransferInfo);
                src.transfer_buffer = tb;
                src.offset = 0;
                src.pixels_per_row = self.atlas_size;
                src.rows_per_layer = self.atlas_size;
                var dst = std.mem.zeroes(c.SDL_GPUTextureRegion);
                dst.texture = self.atlas;
                dst.w = self.atlas_size;
                dst.h = self.atlas_size;
                dst.d = 1;
                c.SDL_UploadToGPUTexture(cp, &src, &dst, false);
                src_off = atlas_bytes;
            }
            const parts = [_]struct { b: *Buf, n: u32 }{ .{ .b = &self.quad_buf, .n = qb }, .{ .b = &self.glyph_buf, .n = gb }, .{ .b = &self.vert_buf, .n = vb } };
            for (parts) |part| {
                if (part.n == 0) continue;
                var src = std.mem.zeroes(c.SDL_GPUTransferBufferLocation);
                src.transfer_buffer = tb;
                src.offset = src_off;
                var dst = std.mem.zeroes(c.SDL_GPUBufferRegion);
                dst.buffer = part.b.buf;
                dst.offset = 0;
                dst.size = part.n;
                c.SDL_UploadToGPUBuffer(cp, &src, &dst, false);
                src_off += part.n;
            }
            c.SDL_EndGPUCopyPass(cp);
        }

        // 2. Passada de desenho na textura fora da tela.
        var ct = std.mem.zeroes(c.SDL_GPUColorTargetInfo);
        ct.texture = self.target;
        ct.clear_color = .{ .r = o.clear[0], .g = o.clear[1], .b = o.clear[2], .a = o.clear[3] };
        ct.load_op = c.SDL_GPU_LOADOP_CLEAR;
        ct.store_op = c.SDL_GPU_STOREOP_STORE;
        const rp = c.SDL_BeginGPURenderPass(cmd, &ct, 1, null) orelse return platform.sdlFail("SDL_BeginGPURenderPass");
        var calls: u32 = 0;
        const uni = [4]f32{ o.logical[0], o.logical[1], 0, 0 };
        // Sem camadas explícitas, tudo é uma camada só.
        const implicit = [_]scene_mod.LayerStart{.{ .quads = 0, .glyphs = 0, .verts = 0 }};
        const layers: []const scene_mod.LayerStart = if (scene.layers.items.len == 0) &implicit else scene.layers.items;
        for (layers, 0..) |ls, i| {
            const q1: u32 = if (i + 1 < layers.len) layers[i + 1].quads else @intCast(scene.quads.items.len);
            const g1: u32 = if (i + 1 < layers.len) layers[i + 1].glyphs else @intCast(scene.glyphs.items.len);
            const v1: u32 = if (i + 1 < layers.len) layers[i + 1].verts else @intCast(scene.verts.items.len);
            if (q1 > ls.quads) {
                c.SDL_BindGPUGraphicsPipeline(rp, self.quad_pl);
                var bind = std.mem.zeroes(c.SDL_GPUBufferBinding);
                bind.buffer = self.quad_buf.buf;
                c.SDL_BindGPUVertexBuffers(rp, 0, &bind, 1);
                c.SDL_PushGPUVertexUniformData(cmd, 0, &uni, @sizeOf(@TypeOf(uni)));
                c.SDL_DrawGPUPrimitives(rp, 6, q1 - ls.quads, 0, ls.quads);
                calls += 1;
            }
            if (g1 > ls.glyphs) {
                c.SDL_BindGPUGraphicsPipeline(rp, self.glyph_pl);
                var bind = std.mem.zeroes(c.SDL_GPUBufferBinding);
                bind.buffer = self.glyph_buf.buf;
                c.SDL_BindGPUVertexBuffers(rp, 0, &bind, 1);
                var sb = std.mem.zeroes(c.SDL_GPUTextureSamplerBinding);
                sb.texture = self.atlas;
                sb.sampler = self.sampler;
                c.SDL_BindGPUFragmentSamplers(rp, 0, &sb, 1);
                c.SDL_PushGPUVertexUniformData(cmd, 0, &uni, @sizeOf(@TypeOf(uni)));
                c.SDL_DrawGPUPrimitives(rp, 6, g1 - ls.glyphs, 0, ls.glyphs);
                calls += 1;
            }
            if (v1 > ls.verts) {
                c.SDL_BindGPUGraphicsPipeline(rp, self.mesh_pl);
                var bind = std.mem.zeroes(c.SDL_GPUBufferBinding);
                bind.buffer = self.vert_buf.buf;
                c.SDL_BindGPUVertexBuffers(rp, 0, &bind, 1);
                c.SDL_PushGPUVertexUniformData(cmd, 0, &uni, @sizeOf(@TypeOf(uni)));
                c.SDL_DrawGPUPrimitives(rp, v1 - ls.verts, 1, ls.verts, 0);
                calls += 1;
            }
        }
        c.SDL_EndGPURenderPass(rp);

        // 3. Leitura de volta (captura).
        var dl: ?*c.SDL_GPUTransferBuffer = null;
        defer if (dl) |d| c.SDL_ReleaseGPUTransferBuffer(self.dev, d);
        const img_bytes = pw * ph * 4;
        if (o.readback != null) {
            var tci = std.mem.zeroes(c.SDL_GPUTransferBufferCreateInfo);
            tci.usage = c.SDL_GPU_TRANSFERBUFFERUSAGE_DOWNLOAD;
            tci.size = img_bytes;
            dl = c.SDL_CreateGPUTransferBuffer(self.dev, &tci) orelse return platform.sdlFail("SDL_CreateGPUTransferBuffer (leitura)");
            const cp = c.SDL_BeginGPUCopyPass(cmd) orelse return platform.sdlFail("SDL_BeginGPUCopyPass");
            var src = std.mem.zeroes(c.SDL_GPUTextureRegion);
            src.texture = self.target;
            src.w = pw;
            src.h = ph;
            src.d = 1;
            var dst = std.mem.zeroes(c.SDL_GPUTextureTransferInfo);
            dst.transfer_buffer = dl;
            c.SDL_DownloadFromGPUTexture(cp, &src, &dst);
            c.SDL_EndGPUCopyPass(cp);
        }

        // 4. Apresentação: copia a textura para a imagem da janela.
        if (o.present) if (self.window) |win| {
            var sw: ?*c.SDL_GPUTexture = null;
            var sw_w: u32 = 0;
            var sw_h: u32 = 0;
            if (c.SDL_WaitAndAcquireGPUSwapchainTexture(cmd, win, &sw, &sw_w, &sw_h) and sw != null) {
                var bi = std.mem.zeroes(c.SDL_GPUBlitInfo);
                bi.source.texture = self.target;
                bi.source.w = pw;
                bi.source.h = ph;
                bi.destination.texture = sw;
                bi.destination.w = sw_w;
                bi.destination.h = sw_h;
                bi.load_op = c.SDL_GPU_LOADOP_DONT_CARE;
                bi.filter = c.SDL_GPU_FILTER_NEAREST;
                c.SDL_BlitGPUTexture(cmd, &bi);
            }
        };

        if (o.readback) |out| {
            const fence = c.SDL_SubmitGPUCommandBufferAndAcquireFence(cmd) orelse return platform.sdlFail("SDL_SubmitGPUCommandBufferAndAcquireFence");
            var f = fence;
            _ = c.SDL_WaitForGPUFences(self.dev, true, &f, 1);
            c.SDL_ReleaseGPUFence(self.dev, fence);
            const mapped: [*]const u8 = @ptrCast(c.SDL_MapGPUTransferBuffer(self.dev, dl, false) orelse return platform.sdlFail("SDL_MapGPUTransferBuffer (leitura)"));
            out.clearRetainingCapacity();
            try out.appendSlice(self.gpa, mapped[0..img_bytes]);
            c.SDL_UnmapGPUTransferBuffer(self.dev, dl);
        } else {
            if (!c.SDL_SubmitGPUCommandBuffer(cmd)) return platform.sdlFail("SDL_SubmitGPUCommandBuffer");
        }

        self.stats.frames += 1;
        self.stats.draw_calls = calls;
        self.stats.quads = @intCast(scene.quads.items.len);
        self.stats.glyphs = @intCast(scene.glyphs.items.len);
        self.stats.verts = @intCast(scene.verts.items.len);
    }
};

const Attr = struct { loc: u32, fmt: c_uint, off: u32 };

fn makeShader(gpa: std.mem.Allocator, dev: *c.SDL_GPUDevice, spv: []const u8, stage: c_uint, samplers: u32, uniforms: u32) !*c.SDL_GPUShader {
    // O SPIR-V precisa de alinhamento de 4 bytes.
    const code = try gpa.alignedAlloc(u8, .@"4", spv.len);
    defer gpa.free(code);
    @memcpy(code, spv);
    var si = std.mem.zeroes(c.SDL_GPUShaderCreateInfo);
    si.code_size = code.len;
    si.code = code.ptr;
    si.entrypoint = "main";
    si.format = c.SDL_GPU_SHADERFORMAT_SPIRV;
    si.stage = stage;
    si.num_samplers = samplers;
    si.num_uniform_buffers = uniforms;
    return c.SDL_CreateGPUShader(dev, &si) orelse platform.sdlFail("SDL_CreateGPUShader");
}

fn makePipeline(gpa: std.mem.Allocator, dev: *c.SDL_GPUDevice, vert: []const u8, frag: []const u8, frag_samplers: u32, attrs: []const Attr, pitch: u32, rate: c_uint) !*c.SDL_GPUGraphicsPipeline {
    const vs = try makeShader(gpa, dev, vert, c.SDL_GPU_SHADERSTAGE_VERTEX, 0, 1);
    defer c.SDL_ReleaseGPUShader(dev, vs);
    const fs = try makeShader(gpa, dev, frag, c.SDL_GPU_SHADERSTAGE_FRAGMENT, frag_samplers, 0);
    defer c.SDL_ReleaseGPUShader(dev, fs);

    var va: [8]c.SDL_GPUVertexAttribute = undefined;
    for (attrs, 0..) |a, i| {
        va[i] = std.mem.zeroes(c.SDL_GPUVertexAttribute);
        va[i].location = a.loc;
        va[i].buffer_slot = 0;
        va[i].format = a.fmt;
        va[i].offset = a.off;
    }
    var vbd = std.mem.zeroes(c.SDL_GPUVertexBufferDescription);
    vbd.slot = 0;
    vbd.pitch = pitch;
    vbd.input_rate = rate;

    var ctd = std.mem.zeroes(c.SDL_GPUColorTargetDescription);
    ctd.format = target_format;
    // Cores pré-multiplicadas: os shaders já multiplicam o RGB pelo alfa.
    ctd.blend_state.enable_blend = true;
    ctd.blend_state.src_color_blendfactor = c.SDL_GPU_BLENDFACTOR_ONE;
    ctd.blend_state.dst_color_blendfactor = c.SDL_GPU_BLENDFACTOR_ONE_MINUS_SRC_ALPHA;
    ctd.blend_state.color_blend_op = c.SDL_GPU_BLENDOP_ADD;
    ctd.blend_state.src_alpha_blendfactor = c.SDL_GPU_BLENDFACTOR_ONE;
    ctd.blend_state.dst_alpha_blendfactor = c.SDL_GPU_BLENDFACTOR_ONE_MINUS_SRC_ALPHA;
    ctd.blend_state.alpha_blend_op = c.SDL_GPU_BLENDOP_ADD;

    var pi = std.mem.zeroes(c.SDL_GPUGraphicsPipelineCreateInfo);
    pi.vertex_shader = vs;
    pi.fragment_shader = fs;
    pi.vertex_input_state.vertex_buffer_descriptions = &vbd;
    pi.vertex_input_state.num_vertex_buffers = 1;
    pi.vertex_input_state.vertex_attributes = &va;
    pi.vertex_input_state.num_vertex_attributes = @intCast(attrs.len);
    pi.primitive_type = c.SDL_GPU_PRIMITIVETYPE_TRIANGLELIST;
    pi.rasterizer_state.fill_mode = c.SDL_GPU_FILLMODE_FILL;
    pi.rasterizer_state.cull_mode = c.SDL_GPU_CULLMODE_NONE;
    pi.rasterizer_state.front_face = c.SDL_GPU_FRONTFACE_COUNTER_CLOCKWISE;
    pi.multisample_state.sample_count = c.SDL_GPU_SAMPLECOUNT_1;
    pi.target_info.color_target_descriptions = &ctd;
    pi.target_info.num_color_targets = 1;
    return c.SDL_CreateGPUGraphicsPipeline(dev, &pi) orelse platform.sdlFail("SDL_CreateGPUGraphicsPipeline");
}
