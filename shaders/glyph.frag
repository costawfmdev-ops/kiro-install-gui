#version 450
layout(location = 0) in vec2 v_uv;
layout(location = 1) in vec2 v_world;
layout(location = 2) flat in vec4 v_color;
layout(location = 3) flat in vec4 v_clip;
layout(location = 0) out vec4 o_color;
layout(set = 2, binding = 0) uniform sampler2D u_atlas;

void main() {
    if (v_world.x < v_clip.x || v_world.y < v_clip.y ||
        v_world.x > v_clip.x + v_clip.z || v_world.y > v_clip.y + v_clip.w) discard;
    float cover = texture(u_atlas, v_uv).r;
    float a = v_color.a * cover;
    o_color = vec4(v_color.rgb * a, a);
}
