#version 450
layout(location = 0) in vec2 v_local;
layout(location = 1) in vec2 v_world;
layout(location = 2) flat in vec4 v_fill;
layout(location = 3) flat in vec4 v_border_color;
layout(location = 4) flat in vec4 v_clip;
layout(location = 5) flat in vec4 v_shape;
layout(location = 0) out vec4 o_color;

// Distância com sinal até um retângulo arredondado centrado na origem.
float sd_round_box(vec2 p, vec2 half_size, float r) {
    vec2 q = abs(p) - half_size + vec2(r);
    return length(max(q, vec2(0.0))) + min(max(q.x, q.y), 0.0) - r;
}

void main() {
    if (v_world.x < v_clip.x || v_world.y < v_clip.y ||
        v_world.x > v_clip.x + v_clip.z || v_world.y > v_clip.y + v_clip.w) discard;
    float r = min(v_shape.z, min(v_shape.x, v_shape.y));
    float border = v_shape.w;
    float d = sd_round_box(v_local, v_shape.xy, r);
    // Cobertura (antialiasing de 1 px) do contorno externo e do interno.
    float outer = clamp(0.5 - d, 0.0, 1.0);
    float inner = border > 0.0 ? clamp(0.5 - (d + border), 0.0, 1.0) : outer;
    float band = outer - inner;
    // Cores pré-multiplicadas.
    vec4 fill = vec4(v_fill.rgb * v_fill.a, v_fill.a) * inner;
    vec4 edge = vec4(v_border_color.rgb * v_border_color.a, v_border_color.a) * band;
    o_color = fill + edge;
}
