// The standalone SuperSplat viewer presents opaque, display-encoded RGB on black.
// Sample its finished canvas in the draw callback, before the back buffer is lost.
// A dedicated context keeps the engine's render state and its canvas untouched.
const vertex = `#version 300 es
out vec2 uv;
void main() {
    uv = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
    gl_Position = vec4(uv * 2.0 - 1.0, 0.0, 1.0);
}`;

const fragment = `#version 300 es
precision highp float;
precision highp int;
in vec2 uv;
out vec4 result;
uniform sampler2D source;
uniform vec2 size;
const vec3 luminance = vec3(.2126, .7152, .0722);
vec3 linearRGB(vec3 c) {
    return mix(pow((c + .055) / 1.055, vec3(2.4)), c / 12.92, lessThanEqual(c, vec3(.04045)));
}
`;

// One output texel covers 4x4 image pixels at 1080p. Threshold each sample
// separately so a pinpoint surrounded by dark pixels still triggers a halo.
const extract = fragment + `
void main() {
    vec3 bright = vec3(0);
    for (int j = 0; j < 4; ++j) for (int i = 0; i < 4; ++i) {
        vec2 p = uv + (vec2(i, j) - 1.5) / (4.0 * size);
        vec3 c = linearRGB(texture(source, p).rgb);
        bright += c * smoothstep(.34, .82, dot(c, luminance));
    }
    result = vec4(bright / 16.0, 1.);
}`;

// Bilinear Gaussian taps on successively smaller buffers give a short
// halation radius and a much broader veil, both proportional to image height.
const blur = fragment + `
void main() {
    vec3 sum = vec3(0);
    for (int j = -1; j <= 1; ++j) for (int i = -1; i <= 1; ++i) {
        vec2 p = uv + vec2(i, j) * 1.3 / size;
        sum += texture(source, p).rgb * (i == 0 ? .4 : .3) * (j == 0 ? .4 : .3);
    }
    result = vec4(sum, 1.);
}`;

const compose = fragment + `
uniform sampler2D halo;
uniform sampler2D haze;
uniform vec4 grade;   // saturation, warmth, shoulder, corner loss
uniform vec4 light;   // halation, veil, grain RMS, grain size at 1080
uniform vec3 emulsion; // black lift, split toning, blue sensitivity
uniform vec4 sun;      // projection in lower-left UV, visible intensity, exposure multiplier
uniform vec2 leak;     // light leak intensity and direction in radians
uniform bool film;
uniform bool monochrome;
uniform uint seed;

vec3 displayRGB(vec3 c) {
    c = max(c, vec3(0));
    return mix(1.055 * pow(c, vec3(1./2.4)) - .055, c * 12.92, lessThanEqual(c, vec3(.0031308)));
}

// Avalanche an integer pixel key. Adding the four bytes gives a bell-shaped
// variate with unit RMS. The seed belongs to the output frame, never the clock.
float noiseAt(ivec2 p, uint n) {
    uint h = uint(p.x) * 0x9e3779b9u + uint(p.y) * 0x85ebca6bu + n * 0xc2b2ae35u;
    h = (h ^ (h >> 16u)) * 0x7feb352du;
    h = (h ^ (h >> 15u)) * 0x846ca68bu;
    h ^= h >> 16u;
    vec4 bytes = vec4(uvec4(h) >> uvec4(0, 8, 16, 24) & 255u);
    return (dot(bytes, vec4(1)) - 510.) * .006766;
}
float noiseField(vec2 p, uint n) {
    ivec2 i = ivec2(floor(p));
    vec2 f = fract(p);
    float a = mix(noiseAt(i,n), noiseAt(i + ivec2(1,0),n), f.x);
    float b = mix(noiseAt(i + ivec2(0,1),n), noiseAt(i + ivec2(1),n), f.x);
    // Compensate for lost variance between grain centers.
    vec2 v = f*f + (1.-f)*(1.-f);
    return mix(a,b,f.y) * inversesqrt(v.x * v.y);
}

vec3 strayLight(vec2 p) {
    vec3 contribution = vec3(0.);
    if (sun.z>0.) {
        vec2 s = (sun.xy-.5)*size/size.y;
        float distance2=dot(p-s,p-s);
        // A compact peach core, more diffuse pink flare, and dim, opposite
        // green reflections. The entire group shares one visibility sample.
        contribution += vec3(1.,.88,.78)*1.5*exp(-distance2*1150.);
        contribution += vec3(.76,.38,.43)*exp(-distance2*136.);
        contribution += vec3(.25,.18,.16)*exp(-distance2*19.);
        vec2 ghost=p+.72*s;
        contribution += vec3(.012,.14,.12)*exp(-dot(ghost,ghost)*82.);
        float rim=(length(p+.38*s)-.032);
        contribution += vec3(.033,.009,.05)*exp(-rim*rim*2900.);
        contribution *= sun.z;
    }
    if (leak.x>0.) {
        vec2 n=vec2(cos(leak.y),sin(leak.y));
        float side = dot(uv-.5,n)/dot(abs(n),vec2(1));
        float along=dot(uv-.5,vec2(-n.y,n.x));
        float x=.5-side+.025*sin(along*6.)+.012*sin(along*15.);
        float band=exp(-pow(abs(x-.071)*33.,2.));
        contribution += leak.x*(vec3(.85,.06,.023)*exp(-max(0.,x)*9.)
          + vec3(1.3,.55,.13)*exp(-max(0.,x)*35.) + vec3(.29,.057,.006)*band);
    }
    return contribution;
}

void main() {
    vec2 p = gl_FragCoord.xy - size * .5;
    vec3 color = texture(source, uv).rgb;
    vec3 c = linearRGB(color);
    bool lighting = sun.z>0. || leak.x>0. || sun.w!=1.;
    if (lighting) {
        c = (c + strayLight(p/size.y)) * sun.w;
        // Preserve the full input range when EV or light visibility crosses
        // zero. Roll off only the additional energy above display white.
        vec3 over = max(c - 1., vec3(0.));
        c = min(c,vec3(1.)) + over/(1.+over*5.);
    }
    if (film) {
        c += texture(halo, uv).rgb * vec3(1., .50, .26) * light.x;
        c += texture(haze, uv).rgb * light.y;
        c *= 1. - grade.w * 4. * dot(p, p) / dot(size, size);
        c *= 1. + grade.y * vec3(1., .08, -1.2);
        if (emulsion.z>0.) {
            float blue = dot(c, vec3(.045,.425,.53));
            c = mix(c,vec3(blue)*vec3(1.08,1.01,.88),emulsion.z);
        }
        float y = dot(c, luminance);
        float above = max(y - .45, 0.);
        c *= 1. - grade.z * above * above / max(y, .0001);
        c *= 1. + emulsion.y * mix(vec3(-.25,.04,.32),vec3(.25,.06,-.24),smoothstep(.06,.68,y));
        color = displayRGB(mix(vec3(dot(c, luminance)), c, monochrome ? 0. : grade.x));
        color += emulsion.x * pow(max(vec3(0.), 1.-color), vec3(2.));
        if (light.z > 0.) {
            float mid = clamp(dot(color, luminance), 0., 1.);
            float scale = max(light.w * size.y / 1080., .001);
            color += noiseField(gl_FragCoord.xy / scale, seed) * (light.z * 4. * mid * (1.-mid));
        }
    } else if (lighting) color = displayRGB(c);
    result = vec4(color, 1.);
}`;

function program(gl, source) {
    const id = gl.createProgram();
    for (const [type, code] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, source]]) {
        const shader = gl.createShader(type);
        gl.shaderSource(shader, code);
        gl.compileShader(shader);
        gl.attachShader(id, shader);
        gl.deleteShader(shader);
        if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
            throw Error('Film shader failed: ' + gl.getShaderInfoLog(shader));
        }
    }
    gl.linkProgram(id);
    if (!gl.getProgramParameter(id, gl.LINK_STATUS)) {
        throw Error('Film link failed: ' + gl.getProgramInfoLog(id));
    }
    const u = {};
    for (let i = 0; i < gl.getProgramParameter(id, gl.ACTIVE_UNIFORMS); i++) {
        const {name} = gl.getActiveUniform(id, i);
        u[name] = gl.getUniformLocation(id, name);
    }
    return {id, u};
}

export class Film {
    constructor(canvas) {
        const gl = this.gl = canvas.getContext('webgl2', {
            alpha: false, depth: false, antialias: false, preserveDrawingBuffer: true
        });
        if (!gl) throw Error('Film requires WebGL 2');
        gl.disable(gl.DITHER);
        gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
        this.extract = program(gl, extract);
        this.blur = program(gl, blur);
        this.compose = program(gl, compose);
        this.fb = gl.createFramebuffer();
        this.textures = Array.from({length: 5}, () => {
            const t = gl.createTexture();
            gl.bindTexture(gl.TEXTURE_2D, t);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
            return t;
        });
    }

    render(sourceCanvas, look, frameIndex = 0, sun = null) {
        const gl = this.gl;
        if (gl.isContextLost()) throw Error('Film context lost');
        const {width: w, height: h} = sourceCanvas;
        const {canvas, TEXTURE_2D: target} = gl;
        const [base, bright, halo, half, haze] = this.textures;
        if (canvas.width !== w || canvas.height !== h) {
            canvas.width = w;
            canvas.height = h;
        }
        // Keep the relative blur width constant in preview, stills and video.
        const height = Math.min(270, h);
        const width = Math.max(1, Math.round(height * w / h));
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(target, base);
        gl.texImage2D(target, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, sourceCanvas);
        const glow = look.film && (look.halation > 0 || look.veil > 0);
        if (glow) {
            gl.bindFramebuffer(gl.FRAMEBUFFER, this.fb);
            const resize = this.width !== width || this.height !== height;
            const pass = ({id, u}, src, dst, factor) => {
                const x = Math.ceil(width / factor), y = Math.ceil(height / factor);
                if (resize) {
                    gl.bindTexture(target, dst);
                    gl.texImage2D(target, 0, gl.RGBA, x, y, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
                }
                gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, target, dst, 0);
                gl.bindTexture(target, src);
                gl.useProgram(id);
                gl.uniform2f(u.size, x, y);
                gl.viewport(0, 0, x, y);
                gl.drawArrays(gl.TRIANGLES, 0, 3);
            };
            pass(this.extract, base, bright, 1);
            pass(this.blur, bright, halo, 1);
            pass(this.blur, halo, half, 2);
            pass(this.blur, half, haze, 4);
            this.width = width;
            this.height = height;
            gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        }

        const {id, u} = this.compose;
        gl.useProgram(id);
        gl.bindTexture(target, base);
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(target, glow ? halo : base);
        gl.uniform1i(u.halo, 1);
        gl.activeTexture(gl.TEXTURE2);
        gl.bindTexture(target, glow ? haze : base);
        gl.uniform1i(u.haze, 2);
        gl.uniform2f(u.size, w, h);
        gl.uniform1i(u.film, +look.film);
        gl.uniform1i(u.monochrome, +look.monochrome);
        gl.uniform4f(u.grade, look.saturation, look.warmth, look.shoulder, look.cornerLoss);
        gl.uniform4f(u.light, look.halation, look.veil, look.grain, look.grainSize);
        gl.uniform3f(u.emulsion,look.toe??0,look.split??0,look.ortho??0);
        gl.uniform4f(u.sun,sun?.x??0,1-(sun?.y??0),(sun?.visibility??0)*(look.flare??0),2**(look.exposure??0));
        gl.uniform2f(u.leak,look.leak??0,(look.leakAngle??0)*Math.PI/180);
        gl.uniform1ui(u.seed, frameIndex + 1);
        gl.viewport(0, 0, w, h);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
    }

    destroy() {
        const {gl} = this;
        gl.deleteFramebuffer(this.fb);
        for (const t of this.textures) gl.deleteTexture(t);
        for (const p of [this.extract, this.blur, this.compose]) gl.deleteProgram(p.id);
    }
}
