#version 450
// Um quad por glifo, com a região do atlas (coberturas em R8).
layout(location = 0) in vec4 i_rect;    // x, y, largura, altura (lógicas)
layout(location = 1) in vec4 i_uv;      // u0, v0, u1, v1
layout(location = 2) in vec4 i_color;
layout(location = 3) in vec4 i_clip;

layout(location = 0) out vec2 v_uv;
layout(location = 1) out vec2 v_world;
layout(location = 2) flat out vec4 v_color;
layout(location = 3) flat out vec4 v_clip;

layout(set = 1, binding = 0) uniform Frame {
    vec2 viewport;
} u;

void main() {
    vec2 corner = vec2(float((gl_VertexIndex == 1 || gl_VertexIndex == 2 || gl_VertexIndex == 4) ? 1 : 0),
                       float((gl_VertexIndex == 2 || gl_VertexIndex == 4 || gl_VertexIndex == 5) ? 1 : 0));
    vec2 world = i_rect.xy + corner * i_rect.zw;
    v_world = world;
    v_uv = mix(i_uv.xy, i_uv.zw, corner);
    v_color = i_color;
    v_clip = i_clip;
    vec2 ndc = world / u.viewport * 2.0 - 1.0;
    gl_Position = vec4(ndc.x, -ndc.y, 0.0, 1.0);
}
