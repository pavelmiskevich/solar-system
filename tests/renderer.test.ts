import { afterEach, describe, expect, it, vi } from 'vitest';

import { Viewport, isSoftwareRenderer, msaaSamples } from '../src/core/renderer';

describe('программный рендерер', () => {
  it('узнаётся по имени у Chrome, Firefox и Windows', () => {
    const software = [
      'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)',
      'llvmpipe (LLVM 15.0.7, 256 bits)',
      'Microsoft Basic Render Driver',
      'Google SwiftShader',
    ];
    for (const name of software) expect(isSoftwareRenderer(name), name).toBe(true);
  });

  it('видеокарта программной не считается', () => {
    const hardware = [
      'ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 (0x00002504) Direct3D11 vs_5_0 ps_5_0, D3D11)',
      'ANGLE (Intel, Intel(R) UHD Graphics 620 Direct3D11 vs_5_0 ps_5_0, D3D11)',
      'Apple M2',
      'Mali-G78',
      'Adreno (TM) 650',
      'WebKit WebGL',
    ];
    for (const name of hardware) expect(isSoftwareRenderer(name), name).toBe(false);
  });
});

describe('сглаживание в буфере композитора', () => {
  it('при обычной плотности пикселей берётся', () => {
    // 0.75 - плотность 1 после того, как качество срезало разрешение: пиксель
    // стал крупнее, и лесенка заметнее, а не меньше.
    for (const ratio of [0.75, 1, 1.25]) expect(msaaSamples(ratio), `${ratio}`).toBe(4);
  });

  it('при плотности от полутора не берётся: лесенки и так не видно, а память дорога', () => {
    for (const ratio of [1.5, 2]) expect(msaaSamples(ratio), `${ratio}`).toBe(0);
  });
});

/*
 * Viewport на подделках three: размеры окна и очистка ресурсов проверяются без
 * WebGL — ни канваса, ни контекста настоящим WebGLRenderer эти проверки не
 * требуют, а вот конструктор без three не обходится вовсе.
 */

const recorder = vi.hoisted(() => ({
  composerSizes: [] as Array<[number, number]>,
  rendererSizes: [] as Array<[number, number]>,
}));

vi.mock('three', () => {
  class Scene {}
  class PerspectiveCamera {
    aspect = 1;
    updateProjectionMatrix(): void {}
  }
  class Vector2 {
    constructor(
      public x: number,
      public y: number,
    ) {}
  }
  class WebGLRenderTarget {
    samples = 0;
    texture = { name: '' };
    dispose(): void {}
  }
  class WebGLRenderer {
    domElement: unknown = {};
    outputColorSpace = '';
    toneMapping = 0;
    toneMappingExposure = 1;
    disposeCalls = 0;
    private pixelRatio = 1;
    setClearColor(): void {}
    setPixelRatio(value: number): void {
      this.pixelRatio = value;
    }
    setSize(width: number, height: number): void {
      recorder.rendererSizes.push([width, height]);
    }
    getPixelRatio(): number {
      return this.pixelRatio;
    }
    getContext(): unknown {
      return {};
    }
    dispose(): void {
      this.disposeCalls += 1;
    }
  }
  return {
    ACESFilmicToneMapping: 4,
    HalfFloatType: 5,
    PerspectiveCamera,
    Scene,
    SRGBColorSpace: 'srgb',
    Vector2,
    WebGLRenderer,
    WebGLRenderTarget,
  };
});

vi.mock('three/addons/postprocessing/EffectComposer.js', () => {
  class EffectComposer {
    readonly passes: unknown[] = [];
    renderTarget1 = { samples: 0, dispose(): void {} };
    renderTarget2 = { samples: 0, dispose(): void {} };
    disposeCalls = 0;
    addPass(pass: unknown): void {
      this.passes.push(pass);
    }
    setPixelRatio(): void {}
    setSize(width: number, height: number): void {
      recorder.composerSizes.push([width, height]);
    }
    render(): void {}
    dispose(): void {
      this.disposeCalls += 1;
    }
  }
  return { EffectComposer };
});

// У каждого прохода подделка одна: считает вызовы dispose, которые с него
// требует Viewport, и носит поля, которыми он нужен конструктору.
vi.mock('three/addons/postprocessing/RenderPass.js', () => ({
  RenderPass: class {
    disposeCalls = 0;
    dispose(): void {
      this.disposeCalls += 1;
    }
  },
}));

vi.mock('three/addons/postprocessing/ShaderPass.js', () => ({
  ShaderPass: class {
    uniforms = { uExposure: { value: 1 } };
    disposeCalls = 0;
    dispose(): void {
      this.disposeCalls += 1;
    }
  },
}));

vi.mock('three/addons/postprocessing/UnrealBloomPass.js', () => ({
  UnrealBloomPass: class {
    enabled = true;
    disposeCalls = 0;
    dispose(): void {
      this.disposeCalls += 1;
    }
  },
}));

vi.mock('three/addons/postprocessing/OutputPass.js', () => ({
  OutputPass: class {
    disposeCalls = 0;
    dispose(): void {
      this.disposeCalls += 1;
    }
  },
}));

const fakeWindow = (width: number, height: number) => ({
  innerWidth: width,
  innerHeight: height,
  devicePixelRatio: 1,
  addEventListener: () => {},
  removeEventListener: () => {},
});

const makeViewport = () => {
  recorder.composerSizes.length = 0;
  recorder.rendererSizes.length = 0;
  vi.stubGlobal('window', fakeWindow(1280, 720));
  return new Viewport({ container: { appendChild: () => {} } as unknown as HTMLElement });
};

afterEach(() => vi.unstubAllGlobals());

describe('размер окна и очистка Viewport', () => {
  it('свёрнутое окно не даёт ни NaN в aspect, ни нулевых буферов композитора', () => {
    const viewport = makeViewport();

    vi.stubGlobal('window', fakeWindow(0, 0));
    viewport.resize();

    // 0/0 это NaN, и дожил бы до Sun.update и BodyPoint.update как Infinity
    // радиан на пиксель; буферы 0×0 видеокарта создаёт не охотно.
    expect(Number.isFinite(viewport.camera.aspect)).toBe(true);
    expect(recorder.composerSizes.at(-1)).toEqual([1, 1]);
    expect(recorder.rendererSizes.at(-1)).toEqual([1, 1]);
  });

  it('dispose освобождает все проходы композитора, его буферы и рендерер', () => {
    const viewport = makeViewport();
    const passes = viewport.composer.passes as unknown as Array<{ disposeCalls: number }>;
    expect(passes).toHaveLength(4); // scene, экспозиция, bloom, вывод

    viewport.dispose();

    // Сам композитор освобождает только свои буферы и copyPass: без явного
    // обхода bloom оставил бы на видеокарте одиннадцать таргетов и семь
    // материалов, экспозиция и вывод - по материалу каждый.
    for (const pass of passes) expect(pass.disposeCalls).toBe(1);
    expect((viewport.composer as unknown as { disposeCalls: number }).disposeCalls).toBe(1);
    expect((viewport.renderer as unknown as { disposeCalls: number }).disposeCalls).toBe(1);
  });

  it('после dispose подписчики плотности пикселей больше не вызываются', () => {
    const viewport = makeViewport();
    const seen: number[] = [];
    viewport.onPixelRatio((ratio) => void seen.push(ratio));
    expect(seen).toEqual([1]);

    viewport.dispose();
    viewport.resize();

    expect(seen).toHaveLength(1);
  });
});
