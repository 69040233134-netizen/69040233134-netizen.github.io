"use strict";

// ลูกโลก 3 มิติ: นำแผนที่ images/earth.svg มาห่อเป็นทรงกลมด้วย WebGL
// ลากเพื่อหมุนได้ และมีปุ่มหยุดหมุน

const globe = document.querySelector("#globe");
const canvas = globe.querySelector("canvas");
const spinButton = document.querySelector("#spin");
const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;

const VERTEX = `#version 300 es
in vec2 position;
out vec2 point;
void main() {
    point = position;
    gl_Position = vec4(position, 0.0, 1.0);
}`;

// แต่ละพิกเซล: หาตำแหน่งบนทรงกลม → แปลงเป็นละติจูด/ลองจิจูด → หยิบสีจากแผนที่
const FRAGMENT = `#version 300 es
precision highp float;
in vec2 point;
out vec4 color;
uniform sampler2D map;
uniform float longitude;
uniform float tilt;
const float PI = 3.141592653589793;
void main() {
    float r = length(point);
    float edge = fwidth(r);
    vec2 p = r > 0.999 ? point / r * 0.999 : point;
    vec3 n = vec3(p, sqrt(1.0 - dot(p, p)));
    float c = cos(tilt), s = sin(tilt);
    vec3 q = vec3(n.x, n.y * c + n.z * s, n.z * c - n.y * s);
    float u = (atan(q.x, q.z) + longitude) / (2.0 * PI) + 0.5;
    float v = 0.5 - asin(clamp(q.y, -1.0, 1.0)) / PI;
    // เลือกค่า u ที่ต่อเนื่อง เพื่อไม่ให้เห็นรอยต่อของแผนที่
    float a = fract(u), b = fract(u + 0.5) - 0.5;
    u = fwidth(a) < fwidth(b) ? a : b;
    vec3 rgb = texture(map, vec2(u, v)).rgb;
    float light = dot(n, normalize(vec3(-0.45, 0.55, 0.75)));
    rgb *= mix(vec3(0.40, 0.46, 0.72), vec3(1.04), smoothstep(-0.35, 0.75, light));
    float alpha = 1.0 - smoothstep(1.0 - edge * 1.5, 1.0, r);
    color = vec4(rgb * alpha, alpha);
}`;

// เริ่มโดยหันฝั่งเอเชียตะวันออกเฉียงใต้
const view = { longitude: 78 * Math.PI / 180, tilt: 0.3, speed: 0 };
const AUTO_SPEED = 0.12; // เรเดียนต่อวินาที
let spinning = !reduceMotion;
let dragging = false;
let visible = true;
let frameId = 0;
let lastTime = 0;
let draw = null;

function compile(gl, type, source) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
        throw new Error(gl.getShaderInfoLog(shader));
    }
    return shader;
}

async function setup() {
    const gl = canvas.getContext("webgl2", { alpha: true, antialias: false });
    if (!gl) return;

    const image = new Image();
    image.src = "images/earth.svg";
    await image.decode();

    // วาด SVG ลง canvas ความละเอียดสูงก่อน เพื่อให้ลายคมชัด
    const sheet = document.createElement("canvas");
    sheet.width = Math.min(4096, gl.getParameter(gl.MAX_TEXTURE_SIZE));
    sheet.height = sheet.width / 2;
    sheet.getContext("2d").drawImage(image, 0, 0, sheet.width, sheet.height);

    const program = gl.createProgram();
    gl.attachShader(program, compile(gl, gl.VERTEX_SHADER, VERTEX));
    gl.attachShader(program, compile(gl, gl.FRAGMENT_SHADER, FRAGMENT));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
        throw new Error(gl.getProgramInfoLog(program));
    }
    gl.useProgram(program);

    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const position = gl.getAttribLocation(program, "position");
    gl.enableVertexAttribArray(position);
    gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);

    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, sheet);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const sharper = gl.getExtension("EXT_texture_filter_anisotropic");
    if (sharper) {
        gl.texParameterf(gl.TEXTURE_2D, sharper.TEXTURE_MAX_ANISOTROPY_EXT, 8);
    }

    const longitude = gl.getUniformLocation(program, "longitude");
    const tilt = gl.getUniformLocation(program, "tilt");

    draw = () => {
        const size = Math.min(1600, Math.round(canvas.clientWidth * Math.min(devicePixelRatio, 2)));
        if (canvas.width !== size) canvas.width = canvas.height = size;
        gl.viewport(0, 0, size, size);
        gl.uniform1f(longitude, view.longitude);
        gl.uniform1f(tilt, view.tilt);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
    };

    canvas.addEventListener("webglcontextlost", () => {
        draw = null;
        globe.classList.remove("is-ready");
        spinButton.hidden = true;
    });

    globe.classList.add("is-ready");
    spinButton.hidden = false;
    updateButton();
    requestFrame();
}

function requestFrame() {
    if (!frameId && draw) frameId = requestAnimationFrame(tick);
}

function tick(time) {
    frameId = 0;
    if (!draw) return;
    const seconds = Math.min((time - (lastTime || time)) / 1000, 0.05);
    lastTime = time;

    if (!dragging) {
        // ปล่อยมือแล้วค่อย ๆ กลับสู่ความเร็วปกติ
        const target = spinning ? AUTO_SPEED : 0;
        view.speed += (target - view.speed) * Math.min(1, seconds * 2.5);
        view.longitude += view.speed * seconds;
    }
    draw();

    const moving = spinning || dragging || Math.abs(view.speed) > 0.002;
    if (visible && moving) requestFrame();
    else lastTime = 0;
}

function updateButton() {
    spinButton.textContent = spinning ? "หยุดหมุน" : "หมุนต่อ";
}

spinButton.addEventListener("click", () => {
    spinning = !spinning;
    updateButton();
    requestFrame();
});

let last = null;

globe.addEventListener("pointerdown", event => {
    dragging = true;
    view.speed = 0;
    last = { x: event.clientX, y: event.clientY, time: event.timeStamp };
    globe.setPointerCapture(event.pointerId);
    globe.classList.add("is-dragging");
    requestFrame();
});

globe.addEventListener("pointermove", event => {
    if (!dragging) return;
    const radius = globe.clientWidth / 2;
    const turn = -(event.clientX - last.x) / radius;
    const seconds = Math.max((event.timeStamp - last.time) / 1000, 0.001);
    view.longitude += turn;
    view.tilt = Math.max(-1.2, Math.min(1.2, view.tilt + (event.clientY - last.y) / radius));
    if (!reduceMotion) view.speed = Math.max(-6, Math.min(6, turn / seconds));
    last = { x: event.clientX, y: event.clientY, time: event.timeStamp };
    requestFrame();
});

function stopDragging() {
    dragging = false;
    globe.classList.remove("is-dragging");
}

globe.addEventListener("pointerup", stopDragging);
globe.addEventListener("pointercancel", stopDragging);
addEventListener("resize", requestFrame);

// ไม่ต้องวาดเมื่อเลื่อนพ้นจอ
new IntersectionObserver(entries => {
    visible = entries[0].isIntersecting;
    if (visible) requestFrame();
}).observe(globe);

setup().catch(error => console.warn("ใช้ภาพแผนที่แทนลูกโลก 3 มิติ:", error));
