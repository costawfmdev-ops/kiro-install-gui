#version 450
layout(location = 0) in vec2 i_pos;
layout(location = 1) in vec4 i_color;
layout(location = 0) out vec4 v_color;
layout(set = 1, binding = 0) uniform Frame {
    vec2 viewport;
} u;
void main() {
    v_color = i_color;
    vec2 ndc = i_pos / u.viewport * 2.0 - 1.0;
    gl_Position = vec4(ndc.x, -ndc.y, 0.0, 1.0);
}
