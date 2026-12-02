#version 450
// Um quad por instância. A forma (retângulo arredondado, círculo, anel) é calculada no fragment shader por SDF.
layout(location = 0) in vec4 i_rect;     // x, y, largura, altura (unidades lógicas)
layout(location = 1) in vec4 i_fill;
layout(location = 2) in vec4 i_border_color;
layout(location = 3) in vec4 i_clip;     // x, y, largura, altura
layout(location = 4) in vec2 i_params;   // raio, espessura da borda

layout(location = 0) out vec2 v_local;     // posição relativa ao centro
layout(location = 1) out vec2 v_world;
layout(location = 2) flat out vec4 v_fill;
layout(location = 3) flat out vec4 v_border_color;
layout(location = 4) flat out vec4 v_clip;
layout(location = 5) flat out vec4 v_shape;   // meia largura, meia altura, raio, borda

layout(set = 1, binding = 0) uniform Frame {
    vec2 viewport;   // tamanho lógico da janela
} u;

void main() {
    // Dois triângulos a partir do índice do vértice.
    vec2 corner = vec2(float((gl_VertexIndex == 1 || gl_VertexIndex == 2 || gl_VertexIndex == 4) ? 1 : 0),
                       float((gl_VertexIndex == 2 || gl_VertexIndex == 4 || gl_VertexIndex == 5) ? 1 : 0));
    // Margem de 1 px para o antialiasing da borda.
    const float pad = 1.0;
    vec2 half_size = i_rect.zw * 0.5;
    vec2 center = i_rect.xy + half_size;
    vec2 local = (corner * 2.0 - 1.0) * (half_size + vec2(pad));
    vec2 world = center + local;
    v_local = local;
    v_world = world;
    v_fill = i_fill;
    v_border_color = i_border_color;
    v_clip = i_clip;
    v_shape = vec4(half_size, i_params);
    // O NDC do SDL_GPU tem Y para cima; a interface tem Y para baixo.
    vec2 ndc = world / u.viewport * 2.0 - 1.0;
    gl_Position = vec4(ndc.x, -ndc.y, 0.0, 1.0);
}
