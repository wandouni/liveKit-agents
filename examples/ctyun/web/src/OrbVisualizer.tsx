import { useEffect, useRef } from "react";
import * as THREE from "three";
import type { TrackReference } from "@livekit/components-react";

/**
 * 程序化 3D 能量光球。
 *
 * - 顶点噪声位移 + 菲涅尔边缘发光的核心球体
 * - 外层线框与环绕粒子
 * - 用 agent 音频轨的实时音量驱动脉动、位移强度和亮度
 * - 颜色随对话状态（倾听 / 思考 / 回答）渐变
 *
 * 不依赖任何外部模型或网络资源，可完全离线运行。
 */

interface Palette {
  a: number; // 核心色
  b: number; // 边缘 / 高光色
}

const PALETTES: Record<string, Palette> = {
  connecting: { a: 0x3d5afe, b: 0xa5b8ff },
  initializing: { a: 0x3d5afe, b: 0xa5b8ff },
  listening: { a: 0x2f6bff, b: 0x6ee7ff },
  thinking: { a: 0x7c3aed, b: 0xc084fc },
  speaking: { a: 0x10b981, b: 0x6ee7ff },
};

const VERT = /* glsl */ `
  uniform float uTime;
  uniform float uAudio;

  varying vec3 vNormalView;
  varying vec3 vPositionView;
  varying float vNoise;

  float hash(vec3 p) {
    return fract(sin(dot(p, vec3(127.1, 311.7, 74.7))) * 43758.5453123);
  }

  float noise(vec3 p) {
    vec3 i = floor(p);
    vec3 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(mix(hash(i), hash(i + vec3(1.0, 0.0, 0.0)), f.x),
          mix(hash(i + vec3(0.0, 1.0, 0.0)), hash(i + vec3(1.0, 1.0, 0.0)), f.x), f.y),
      mix(mix(hash(i + vec3(0.0, 0.0, 1.0)), hash(i + vec3(1.0, 0.0, 1.0)), f.x),
          mix(hash(i + vec3(0.0, 1.0, 1.0)), hash(i + vec3(1.0, 1.0, 1.0)), f.x), f.y),
      f.z);
  }

  void main() {
    vec3 dir = normalize(position);
    float n = noise(dir * 2.4 + vec3(0.0, 0.0, uTime * 0.35));
    n += 0.5 * noise(dir * 5.0 - vec3(0.0, uTime * 0.25, 0.0));
    n = n * 0.66;

    float amp = 0.055 + uAudio * 0.22;
    vec3 displaced = position + normal * (n - 0.5) * 2.0 * amp;

    vNoise = n;
    vNormalView = normalize(normalMatrix * normal);
    vPositionView = (modelViewMatrix * vec4(displaced, 1.0)).xyz;

    gl_Position = projectionMatrix * modelViewMatrix * vec4(displaced, 1.0);
  }
`;

const FRAG = /* glsl */ `
  uniform vec3 uColorA;
  uniform vec3 uColorB;
  uniform float uAudio;

  varying vec3 vNormalView;
  varying vec3 vPositionView;
  varying float vNoise;

  void main() {
    vec3 viewDir = normalize(-vPositionView);
    float fresnel = pow(1.0 - abs(dot(viewDir, vNormalView)), 2.2);

    vec3 color = mix(uColorA, uColorB, clamp(fresnel + vNoise * 0.45, 0.0, 1.0));
    color += uColorB * uAudio * 0.55;

    float alpha = 0.5 + fresnel * 0.45 + uAudio * 0.15;
    gl_FragColor = vec4(color, clamp(alpha, 0.0, 1.0));
  }
`;

function glowTexture(): THREE.Texture {
  const size = 128;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  const grad = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  grad.addColorStop(0, "rgba(255,255,255,0.9)");
  grad.addColorStop(0.35, "rgba(255,255,255,0.35)");
  grad.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

export default function OrbVisualizer({
  state,
  audioTrack,
  micStreamTrack,
}: {
  state: string;
  /** 助手的音频轨（远端） */
  audioTrack?: TrackReference;
  /** 本机麦克风轨，用于在你说话时也驱动光球 */
  micStreamTrack?: MediaStreamTrack | null;
}) {
  const mountRef = useRef<HTMLDivElement>(null);
  const stateRef = useRef(state);
  const agentAnalyserRef = useRef<AnalyserNode | null>(null);
  const micAnalyserRef = useRef<AnalyserNode | null>(null);

  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  // 助手音频：只接 analyser，不接 destination，避免和 RoomAudioRenderer 重复播放
  useEffect(() => {
    const mediaStreamTrack = audioTrack?.publication?.track?.mediaStreamTrack;
    if (!mediaStreamTrack) {
      agentAnalyserRef.current = null;
      return;
    }

    const ctx = new AudioContext();
    const source = ctx.createMediaStreamSource(new MediaStream([mediaStreamTrack]));
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 256;
    analyser.smoothingTimeConstant = 0.7;
    source.connect(analyser);
    void ctx.resume();

    agentAnalyserRef.current = analyser;

    return () => {
      agentAnalyserRef.current = null;
      source.disconnect();
      void ctx.close();
    };
  }, [audioTrack]);

  // 本机麦克风：同样只做分析，不连接到扬声器（避免自己听到自己）
  useEffect(() => {
    if (!micStreamTrack) {
      micAnalyserRef.current = null;
      return;
    }

    const ctx = new AudioContext();
    const source = ctx.createMediaStreamSource(new MediaStream([micStreamTrack]));
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 256;
    analyser.smoothingTimeConstant = 0.6;
    source.connect(analyser);
    void ctx.resume();

    micAnalyserRef.current = analyser;

    return () => {
      micAnalyserRef.current = null;
      source.disconnect();
      void ctx.close();
    };
  }, [micStreamTrack]);

  useEffect(() => {
    const mount = mountRef.current;
    if (!mount) return;

    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(mount.clientWidth, mount.clientHeight);
    // 显式清成全透明，避免画布出现可见的矩形边界
    renderer.setClearColor(0x000000, 0);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    mount.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(
      42,
      mount.clientWidth / mount.clientHeight,
      0.1,
      100,
    );

    // 画布铺满页面后，按高度比例拉远相机，让光球在屏幕上的像素大小保持不变
    const BASE_HEIGHT = 446;
    const BASE_DIST = 4.4;
    let viewScale = 1;
    const applyCamera = () => {
      const w = Math.max(mount.clientWidth, 1);
      const h = Math.max(mount.clientHeight, 1);
      viewScale = h / BASE_HEIGHT;
      camera.aspect = w / h;
      camera.position.set(0, 0.35 * viewScale, BASE_DIST * viewScale);
      camera.lookAt(0, 0, 0);
      camera.updateProjectionMatrix();
    };
    applyCamera();

    // 核心球体
    const coreUniforms = {
      uTime: { value: 0 },
      uAudio: { value: 0 },
      uColorA: { value: new THREE.Color(0x2f6bff) },
      uColorB: { value: new THREE.Color(0x6ee7ff) },
    };
    const coreGeometry = new THREE.IcosahedronGeometry(1, 6);
    const coreMaterial = new THREE.ShaderMaterial({
      vertexShader: VERT,
      fragmentShader: FRAG,
      uniforms: coreUniforms,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const core = new THREE.Mesh(coreGeometry, coreMaterial);
    scene.add(core);

    // 外层线框
    const wireGeometry = new THREE.IcosahedronGeometry(1.38, 1);
    const wireMaterial = new THREE.MeshBasicMaterial({
      color: 0x6ee7ff,
      wireframe: true,
      transparent: true,
      opacity: 0.14,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const wire = new THREE.Mesh(wireGeometry, wireMaterial);
    scene.add(wire);

    // 环绕粒子：范围放大到铺满全屏（宽屏方向更宽）
    const COUNT = 1100;
    const positions = new Float32Array(COUNT * 3);
    for (let i = 0; i < COUNT; i++) {
      const radius = 1.8 + Math.random() * 2.6;
      const theta = Math.random() * Math.PI * 2;
      const phi = Math.acos(2 * Math.random() - 1);
      positions[i * 3] = radius * Math.sin(phi) * Math.cos(theta) * 1.55;
      positions[i * 3 + 1] = radius * Math.sin(phi) * Math.sin(theta) * 0.62;
      positions[i * 3 + 2] = radius * Math.cos(phi);
    }
    // 圆形光点贴图（粒子与地面光晕共用）
    const dotTexture = glowTexture();

    const particleGeometry = new THREE.BufferGeometry();
    particleGeometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    const particleMaterial = new THREE.PointsMaterial({
      color: 0x6ee7ff,
      size: 0.075,
      map: dotTexture,
      transparent: true,
      opacity: 0.75,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      sizeAttenuation: true,
    });
    const particles = new THREE.Points(particleGeometry, particleMaterial);
    scene.add(particles);

    // 地面光晕
    const glowMaterial = new THREE.SpriteMaterial({
      map: dotTexture,
      color: 0x2f6bff,
      transparent: true,
      opacity: 0.5,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const glow = new THREE.Sprite(glowMaterial);
    glow.scale.set(5.2, 2.2, 1);
    glow.position.set(0, -1.35, 0);
    scene.add(glow);

    // 动画状态
    const clock = new THREE.Clock();
    const colorA = new THREE.Color(0x2f6bff);
    const colorB = new THREE.Color(0x6ee7ff);
    const targetA = new THREE.Color();
    const targetB = new THREE.Color();
    let level = 0;
    let spin = 0;
    const audioData = new Uint8Array(128);

    let raf = 0;
    const animate = () => {
      raf = requestAnimationFrame(animate);
      const delta = clock.getDelta();
      const t = clock.elapsedTime;

      // 音量：助手说话和用户说话都驱动光球，取两者较大值
      const readBand = (analyser: AnalyserNode | null): number => {
        if (!analyser) return 0;
        analyser.getByteFrequencyData(audioData);
        let sum = 0;
        for (let i = 0; i < 24; i++) sum += audioData[i];
        return sum / 24 / 255;
      };

      const agentLevel = readBand(agentAnalyserRef.current);
      const micLevel = readBand(micAnalyserRef.current);
      // 麦克风有环境底噪，低于阈值忽略；用户说话时给一点额外增益
      const userLevel = micLevel > 0.03 ? micLevel * 1.3 : 0;
      const raw = Math.max(agentLevel, userLevel);

      const targetLevel = Math.min(raw * 1.6, 1.2);
      level += (targetLevel - level) * Math.min(1, delta * 12);

      // 颜色
      const palette = PALETTES[stateRef.current] ?? PALETTES.connecting;
      targetA.setHex(palette.a);
      targetB.setHex(palette.b);
      colorA.lerp(targetA, Math.min(1, delta * 3));
      colorB.lerp(targetB, Math.min(1, delta * 3));

      // 连接中：用明显的呼吸脉冲代替静默，让「正在连接」一眼可见
      const isConnecting =
        stateRef.current === "connecting" || stateRef.current === "initializing";
      const breathe = 0.28 + Math.sin(t * 3.2) * 0.2;

      coreUniforms.uTime.value = t;
      coreUniforms.uAudio.value = isConnecting ? Math.max(level, breathe) : level;
      coreUniforms.uColorA.value.copy(colorA);
      coreUniforms.uColorB.value.copy(colorB);

      // 旋转：思考时最快，连接中也明显转动
      const speed = isConnecting ? 0.75 : stateRef.current === "thinking" ? 0.9 : 0.28;
      spin += delta * speed;
      core.rotation.y = spin * 0.6;
      core.rotation.x = Math.sin(t * 0.25) * 0.12;
      wire.rotation.y = -spin * 0.9;
      wire.rotation.z = Math.sin(t * 0.2) * 0.1;
      particles.rotation.y = spin * 0.35;

      // 脉动
      const pulse = 1 + Math.sin(t * 1.6) * 0.015 + level * 0.12;
      core.scale.setScalar(pulse);
      wire.scale.setScalar(1 + level * 0.06);

      wireMaterial.color.copy(colorB);
      wireMaterial.opacity = 0.1 + level * 0.18;
      particleMaterial.color.copy(colorB);
      particleMaterial.opacity = 0.5 + level * 0.45;
      glowMaterial.color.copy(colorA);
      glowMaterial.opacity = 0.35 + level * 0.4;

      // 粒子与辉光跟随画布尺寸缩放，铺满全屏
      particles.scale.setScalar(viewScale);
      glow.scale.set(5.2 * viewScale, 2.2 * viewScale, 1);
      glow.position.y = -1.35 * viewScale;

      renderer.render(scene, camera);
    };
    animate();

    const resize = () => {
      if (!mount.clientWidth || !mount.clientHeight) return;
      renderer.setSize(mount.clientWidth, mount.clientHeight);
      applyCamera();
    };
    const observer = new ResizeObserver(resize);
    observer.observe(mount);

    return () => {
      cancelAnimationFrame(raf);
      observer.disconnect();
      coreGeometry.dispose();
      coreMaterial.dispose();
      wireGeometry.dispose();
      wireMaterial.dispose();
      particleGeometry.dispose();
      particleMaterial.dispose();
      glowMaterial.dispose();
      dotTexture.dispose();
      renderer.dispose();
      if (renderer.domElement.parentNode === mount) {
        mount.removeChild(renderer.domElement);
      }
    };
  }, []);

  return <div ref={mountRef} className="orb-canvas" />;
}
