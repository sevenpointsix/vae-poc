(() => {
  const track = document.querySelector(".hero-track");
  const stage = document.querySelector(".hero-stage");
  const header = document.querySelector(".site-header");
  const canvas = document.querySelector(".melt-canvas");

  if (!track || !stage || !canvas) return;

  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const clamp = (value, min = 0, max = 1) => Math.min(max, Math.max(min, value));

  let progress = 0;
  let ticking = false;
  let melt = null;

  const updateProgress = () => {
    ticking = false;

    if (reducedMotion.matches) {
      progress = 1;
      stage.style.setProperty("--progress", "1");
      header?.classList.add("is-over-light");
      melt?.setProgress(1);
      return;
    }

    const rect = track.getBoundingClientRect();
    const scrollable = Math.max(1, track.offsetHeight - window.innerHeight);
    const raw = clamp(-rect.top / scrollable);
    // Slight ease-in so early scroll grows patches slowly (Wild Things pacing)
    progress = raw * raw * (3 - 2 * raw);
    progress = Math.pow(progress, 0.92);

    stage.style.setProperty("--progress", progress.toFixed(4));
    melt?.setProgress(progress);

    const pastHero = rect.bottom <= window.innerHeight * 0.55;
    header?.classList.toggle("is-over-light", pastHero);
  };

  const onScroll = () => {
    if (!ticking) {
      ticking = true;
      requestAnimationFrame(updateProgress);
    }
  };

  async function createMelt(canvasEl) {
    const gl = canvasEl.getContext("webgl", {
      alpha: false,
      antialias: false,
      premultipliedAlpha: false,
      powerPreference: "high-performance",
    });

    if (!gl) return null;

    const vsSource = `
      attribute vec2 a_pos;
      varying vec2 v_uv;
      void main() {
        v_uv = a_pos * 0.5 + 0.5;
        gl_Position = vec4(a_pos, 0.0, 1.0);
      }
    `;

    // Organic melt: fbm dissolve + displacement, edge-first forest growth
    const fsSource = `
      precision highp float;

      varying vec2 v_uv;
      uniform sampler2D u_indoor;
      uniform sampler2D u_outdoor;
      uniform vec2 u_res;
      uniform vec2 u_indoorSize;
      uniform vec2 u_outdoorSize;
      uniform float u_progress;

      float hash(vec2 p) {
        p = fract(p * vec2(123.34, 456.21));
        p += dot(p, p + 45.32);
        return fract(p.x * p.y);
      }

      float noise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        float a = hash(i);
        float b = hash(i + vec2(1.0, 0.0));
        float c = hash(i + vec2(0.0, 1.0));
        float d = hash(i + vec2(1.0, 1.0));
        vec2 u = f * f * (3.0 - 2.0 * f);
        return mix(a, b, u.x) + (c - a) * u.y * (1.0 - u.x) + (d - b) * u.x * u.y;
      }

      float fbm(vec2 p) {
        float v = 0.0;
        float a = 0.5;
        mat2 m = mat2(0.8, -0.6, 0.6, 0.8);
        for (int i = 0; i < 5; i++) {
          v += a * noise(p);
          p = m * p * 2.02;
          a *= 0.5;
        }
        return v;
      }

      vec2 coverUV(vec2 uv, vec2 texSize, vec2 viewSize, float zoom) {
        float texAspect = texSize.x / max(texSize.y, 1.0);
        float viewAspect = viewSize.x / max(viewSize.y, 1.0);
        vec2 scale = vec2(1.0);
        if (viewAspect > texAspect) {
          scale.y = viewAspect / texAspect;
        } else {
          scale.x = texAspect / viewAspect;
        }
        scale /= zoom;
        return (uv - 0.5) / scale + 0.5;
      }

      void main() {
        vec2 uv = v_uv;
        float p = clamp(u_progress, 0.0, 1.0);

        // Large, leafy shapes + finer breakup
        float n1 = fbm(uv * vec2(2.4, 1.9) + vec2(2.1, 0.7));
        float n2 = fbm(uv * vec2(5.5, 4.2) - vec2(1.3, 3.8));
        float n3 = fbm(uv * 11.0 + n1);

        // Edge / floor bias: countryside seeps in from borders first
        vec2 fromCenter = (uv - vec2(0.5, 0.42)) * vec2(1.15, 1.0);
        float edge = smoothstep(0.05, 0.85, length(fromCenter));
        float floorBias = smoothstep(0.15, 0.95, uv.y) * 0.35;

        float field = n1 * 0.55 + n2 * 0.28 + n3 * 0.17;
        field = field * 0.72 + edge * 0.22 + floorBias;

        // Melt warp — room liquifies as outdoors takes over
        float meltAmp = sin(p * 3.14159) * 0.075;
        vec2 warp = vec2(
          fbm(uv * 3.0 + vec2(p * 1.7, 4.2)) - 0.5,
          fbm(uv * 3.0 + vec2(7.1, p * 1.4)) - 0.5
        );
        // Extra downward drip for a “melting wallpaper” feel
        float drip = fbm(uv * vec2(6.0, 2.2) + vec2(0.0, p * 2.0)) - 0.45;
        warp.y += drip * 0.55;

        vec2 uvIn = uv + warp * meltAmp * (1.0 - p * 0.35);
        vec2 uvOut = uv - warp * meltAmp * 0.55;

        float zoomIn = mix(1.08, 1.02, p);
        float zoomOut = mix(1.2, 1.05, p);

        vec2 sampleIn = coverUV(uvIn, u_indoorSize, u_res, zoomIn);
        vec2 sampleOut = coverUV(uvOut, u_outdoorSize, u_res, zoomOut);

        vec3 indoor = texture2D(u_indoor, clamp(sampleIn, 0.0, 1.0)).rgb;
        vec3 outdoor = texture2D(u_outdoor, clamp(sampleOut, 0.0, 1.0)).rgb;

        // Soft organic threshold — wide band so patches bloom into each other
        float softness = mix(0.14, 0.09, p);
        float threshold = mix(-0.08, 1.08, p);
        float keepIndoor = smoothstep(threshold - softness, threshold + softness, field);

        // Mid-transition: briefly blend tones so it feels like one transforming space
        float bridge = smoothstep(0.15, 0.45, p) * (1.0 - smoothstep(0.55, 0.9, p));
        vec3 indoorTint = mix(indoor, indoor * vec3(0.92, 1.02, 0.9), bridge * 0.55);
        vec3 outdoorTint = mix(outdoor, outdoor * vec3(1.02, 1.04, 0.96), bridge * 0.35);

        vec3 color = mix(outdoorTint, indoorTint, keepIndoor);

        // Subtle green cast as the forest claims the room
        color = mix(color, color * vec3(0.94, 1.05, 0.95), p * 0.22);

        gl_FragColor = vec4(color, 1.0);
      }
    `;

    function compile(type, source) {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
        console.error(gl.getShaderInfoLog(shader));
        gl.deleteShader(shader);
        return null;
      }
      return shader;
    }

    const vs = compile(gl.VERTEX_SHADER, vsSource);
    const fs = compile(gl.FRAGMENT_SHADER, fsSource);
    if (!vs || !fs) return null;

    const program = gl.createProgram();
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      console.error(gl.getProgramInfoLog(program));
      return null;
    }

    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
      gl.STATIC_DRAW
    );

    const aPos = gl.getAttribLocation(program, "a_pos");
    const uniforms = {
      indoor: gl.getUniformLocation(program, "u_indoor"),
      outdoor: gl.getUniformLocation(program, "u_outdoor"),
      res: gl.getUniformLocation(program, "u_res"),
      indoorSize: gl.getUniformLocation(program, "u_indoorSize"),
      outdoorSize: gl.getUniformLocation(program, "u_outdoorSize"),
      progress: gl.getUniformLocation(program, "u_progress"),
    };

    function loadTexture(url) {
      return new Promise((resolve, reject) => {
        const image = new Image();
        image.onload = () => {
          const tex = gl.createTexture();
          gl.bindTexture(gl.TEXTURE_2D, tex);
          gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 1);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
          resolve({ tex, width: image.naturalWidth, height: image.naturalHeight });
        };
        image.onerror = reject;
        image.src = url;
      });
    }

    const [indoor, outdoor] = await Promise.all([
      loadTexture("assets/indoor.jpg"),
      loadTexture("assets/outdoor.jpg"),
    ]);

    let currentProgress = 0;
    let needsDraw = true;

    function resize() {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = Math.max(1, Math.floor(canvasEl.clientWidth * dpr));
      const h = Math.max(1, Math.floor(canvasEl.clientHeight * dpr));
      if (canvasEl.width !== w || canvasEl.height !== h) {
        canvasEl.width = w;
        canvasEl.height = h;
        needsDraw = true;
      }
      gl.viewport(0, 0, canvasEl.width, canvasEl.height);
    }

    function draw() {
      if (!needsDraw) return;
      needsDraw = false;
      resize();

      gl.useProgram(program);
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.enableVertexAttribArray(aPos);
      gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);

      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, indoor.tex);
      gl.uniform1i(uniforms.indoor, 0);

      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, outdoor.tex);
      gl.uniform1i(uniforms.outdoor, 1);

      gl.uniform2f(uniforms.res, canvasEl.width, canvasEl.height);
      gl.uniform2f(uniforms.indoorSize, indoor.width, indoor.height);
      gl.uniform2f(uniforms.outdoorSize, outdoor.width, outdoor.height);
      gl.uniform1f(uniforms.progress, currentProgress);

      gl.drawArrays(gl.TRIANGLES, 0, 6);
    }

    return {
      setProgress(value) {
        if (Math.abs(value - currentProgress) > 0.0005) {
          currentProgress = value;
          needsDraw = true;
        }
        draw();
      },
      resize() {
        needsDraw = true;
        draw();
      },
    };
  }

  createMelt(canvas)
    .then((instance) => {
      melt = instance;
      if (!melt) {
        stage.classList.add("melt-fallback");
        return;
      }
      melt.setProgress(progress);
      window.addEventListener("resize", () => melt?.resize());
    })
    .catch((err) => {
      console.error(err);
      stage.classList.add("melt-fallback");
    });

  window.addEventListener("scroll", onScroll, { passive: true });
  window.addEventListener("resize", onScroll);
  reducedMotion.addEventListener?.("change", onScroll);
  updateProgress();
})();
