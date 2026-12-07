import * as THREE from 'three/webgpu'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import type { ShallowRef } from 'vue'
import { Pane } from 'tweakpane'
import {
  Fn,
  max,
  min,
  float,
  vec3,
  instancedArray,
  instancedBufferAttribute,
  instanceIndex,
  uniform,
  distance,
  fwidth,
  vec2,
  uv,
  mx_noise_float,
  time,
  deltaTime,
  If,
  normalize,
} from 'three/tsl'

type BeforeRenderHandle = (fn: () => void) => () => void

export interface CoffeeSmokeOptions {
  scene: ShallowRef<THREE.Scene | null>
  camera: ShallowRef<THREE.Camera | null>
  renderer: ShallowRef<THREE.WebGPURenderer | null>
  controls: ShallowRef<OrbitControls | null>
  onBeforeRender: BeforeRenderHandle
  registerObject
  unregisterObject
}

const DRACO_DECODER_PATH = '/draco/gltf/'

/**
 * 批次 3：对齐 Journey gpgpu/particles.glsl
 * - 三轴噪声 flow field
 * - uFlowFieldInfluence / Strength / Frequency
 * - life 衰减 + 死后回到 base（老师 particle.a）
 * 大小 in/out 也按 life，方便看完整手感（原计划批次 4 的一部分）
 */
export async function setupGpgpuFlowFieldParticlesPhaseThree(
  options: CoffeeSmokeOptions,
): Promise<{ dispose: () => void } | null> {
  const { scene, renderer } = options
  if (!scene.value || !renderer.value) {
    console.error('[setupGpgpuFlowFieldParticlesPhaseThree] scene/renderer is not ready')
    return null
  }

  const threeRenderer = renderer.value

  const root = new THREE.Group()
  root.name = 'gpgpu-flow-field-particles-phase3'
  scene.value.add(root)
  root.position.set(2, 2, -3)

  let dracoLoader: DRACOLoader | null = null

  const createGltfLoader = (): GLTFLoader => {
    dracoLoader ??= new DRACOLoader()
    dracoLoader.setDecoderPath(DRACO_DECODER_PATH)
    const loader = new GLTFLoader()
    loader.setDRACOLoader(dracoLoader)
    return loader
  }

  const baseGeometry: {
    instance: THREE.BufferGeometry | null
    count: number
  } = {
    instance: null,
    count: 0,
  }

  let modelScene: THREE.Group | THREE.Object3D | null = null

  interface Particles {
    mesh: THREE.Sprite | null
    count: number
    basePositions: ReturnType<typeof instancedArray> | null
    positions: ReturnType<typeof instancedArray> | null
    /** 老师 particle.a / 寿命 */
    lives: ReturnType<typeof instancedArray> | null
    sizes: THREE.InstancedBufferAttribute | null
    colors: THREE.InstancedBufferAttribute | null
    uSize: THREE.UniformNode<number>
    uFlowFieldInfluence: THREE.UniformNode<number>
    uFlowFieldStrength: THREE.UniformNode<number>
    uFlowFieldFrequency: THREE.UniformNode<number>
  }

  const particles: Particles = {
    mesh: null,
    count: 0,
    basePositions: null,
    positions: null,
    lives: null,
    sizes: null,
    colors: null,
    uSize: uniform(float(0.07)),
    uFlowFieldInfluence: uniform(float(0.5)),
    uFlowFieldStrength: uniform(float(2)),
    uFlowFieldFrequency: uniform(float(0.5)),
  }

  let initParticlesCompute: ReturnType<ReturnType<typeof Fn>['compute']> | null = null
  let updateParticlesCompute: ReturnType<ReturnType<typeof Fn>['compute']> | null = null

  const loadModel = async (): Promise<void> => {
    const loader = createGltfLoader()
    const gltf = await loader.loadAsync('model/ship/oil-tanker-dilapidation.glb')
    gltf.scene.name = 'oil-tanker'
    modelScene = gltf.scene

    let sourceMesh: THREE.Mesh | null = null
    modelScene.traverse((child) => {
      if (!sourceMesh && child instanceof THREE.Mesh && child.geometry?.attributes?.position) {
        sourceMesh = child
      }
    })
    if (!sourceMesh) {
      throw new Error('[setupGpgpuFlowFieldParticlesPhaseThree] no mesh with position in glb')
    }

    sourceMesh.updateWorldMatrix(true, false)
    const geometry = sourceMesh.geometry.clone()
    geometry.applyMatrix4(sourceMesh.matrixWorld)

    baseGeometry.instance = geometry
    baseGeometry.count = geometry.attributes.position.count
  }

  const createParticles = () => {
    if (!baseGeometry.instance) return

    const count = baseGeometry.count
    particles.count = count

    const positionAttr = baseGeometry.instance.attributes.position as THREE.BufferAttribute
    const baseSeed = new Float32Array(positionAttr.array as Float32Array)
    const seed = new Float32Array(positionAttr.array as Float32Array)

    particles.basePositions = instancedArray(baseSeed, 'vec3')
    particles.positions = instancedArray(seed, 'vec3')
    //compute里可以读但不适合写InstancedBufferAttribute数据
    // life 必须用 instancedArray（compute 每帧写）；初始值 CPU 预烘焙即可
    const lives = new Float32Array(count)
    for (let i = 0; i < count; i++) lives[i] = Math.random()
    particles.lives = instancedArray(lives, 'float')

    const sizesArray = new Float32Array(count)
    for (let i = 0; i < count; i++) sizesArray[i] = Math.random()
    particles.sizes = new THREE.InstancedBufferAttribute(sizesArray, 1)

    const colorAttr = baseGeometry.instance.attributes.color as THREE.BufferAttribute | undefined
    if (colorAttr) {
      particles.colors = new THREE.InstancedBufferAttribute(
        new Float32Array(colorAttr.array as Float32Array),
        colorAttr.itemSize,
      )
    }

    const aSize = instancedBufferAttribute(particles.sizes)
    const aColor = particles.colors ? instancedBufferAttribute(particles.colors) : null

    // 初始化：只摆位置；life 已在 CPU 预烘焙
    initParticlesCompute = Fn(() => {
      const live = particles.positions!.element(instanceIndex)
      const base = particles.basePositions!.element(instanceIndex)
      live.assign(base)
      //跑完这次 compute 后，每个 positions[i] 的值都等于对应的 basePositions[i]，深拷贝
    })().compute(count)

    /**
     * 对齐老师 particles.glsl：
     * dead → 重置 xyz=base、a=mod
     * alive → strength(noise) * flowField * deltaTime * strengthUniform，a += dt*0.3
     */
    updateParticlesCompute = Fn(() => {
      const live = particles.positions!.element(instanceIndex)
      const base = particles.basePositions!.element(instanceIndex)
      const life = particles.lives!.element(instanceIndex)
      const t = time.mul(0.2)

      If(life.greaterThanEqual(1), () => {
        life.assign(life.mod(1))
        live.assign(base) // 写回：重生
      }).Else(() => {
        // Strength（基于 base，不跟粒子漂）
        let strength = mx_noise_float(base.mul(0.2).add(t.add(1)))
        //1 -> 0
        const influence = particles.uFlowFieldInfluence.sub(0.5).mul(-2)
        strength = strength.smoothstep(influence, float(1))

        // 三轴 flow field（mx_noise 只吃 vec2|vec3，用 pos+offset+t 近似 4D）
        const freqPos = live.mul(particles.uFlowFieldFrequency)
        const flowField = vec3(
          mx_noise_float(freqPos.add(t)),
          mx_noise_float(freqPos.add(1).add(t)),
          mx_noise_float(freqPos.add(2).add(t)),
        ).normalize()

        live.addAssign(  // 写回：基于「当前 live」再漂一步
          flowField.mul(deltaTime).mul(strength).mul(particles.uFlowFieldStrength),
        )
        life.addAssign(deltaTime.mul(0.3))   // 写回：寿命累加
      })
    })().compute(count)

    threeRenderer.compute(initParticlesCompute)

    const material = new THREE.PointsNodeMaterial({
      //顶点侧只读，不改位置,positionNode 只是 取出 positions[i] 去画点，没有 assign。
      positionNode: Fn(() => particles.positions!.element(instanceIndex))(),
      sizeAttenuation: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    })

    //progress 那套是每帧用公式重算位置，做不出「沿流场一步步漂、死后回到 base」这种依赖上一帧位置的动画。
    // 能做出「也会动、也有寿命淡入淡出」的粒子，但那是另一类效果，不是 compute 这份流场。

    // 老师：sizeIn/sizeOut 由 particle.a 控制
    material.sizeNode = Fn(() => {
      const life = particles.lives!.element(instanceIndex)
      const sizeIn = life.smoothstep(0, 0.1)
      const sizeOut = float(1).sub(life.smoothstep(0.7, 1))
      const size = min(sizeIn, sizeOut)
      return aSize.mul(particles.uSize).mul(size)
    })()

    if (aColor) {
      material.colorNode = aColor
    }

    material.opacityNode = Fn(() => {
      const radius = float(0.5)
      const distToCenter = distance(uv(), vec2(0.5))
      const aa = max(fwidth(distToCenter), 0.002)
      return distToCenter.smoothstep(radius.sub(aa), radius.add(aa)).oneMinus()
    })()

    particles.mesh = new THREE.Sprite(material)
    particles.mesh.count = count
    particles.mesh.frustumCulled = false
    root.add(particles.mesh)
  }

  try {
    await loadModel()
    createParticles()
  } catch (error) {
    console.error('[setupGpgpuFlowFieldParticlesPhaseThree]', error)
  }

  const timer = new THREE.Timer()
  timer.connect(document)
  const unsubscribeBeforeRender = options.onBeforeRender(() => {
    timer.update()
    if (updateParticlesCompute) {
      threeRenderer.compute(updateParticlesCompute)
    }
  })

  let paneContainer: HTMLDivElement | null = null
  let particlesPane: Pane | null = null
  const createPane = () => {
    paneContainer = document.createElement('div')
    Object.assign(paneContainer.style, {
      position: 'fixed',
      top: '100px',
      right: '8px',
    })
    document.body.appendChild(paneContainer)

    particlesPane = new Pane({ title: 'GPGPU Particles (batch3)', container: paneContainer })
    const folder = particlesPane.addFolder({ title: 'Particles' })
    folder.addBinding(particles.uSize, 'value', {
      label: 'uSize',
      min: 0,
      max: 1,
      step: 0.001,
    })
    folder.addBinding(particles.uFlowFieldInfluence, 'value', {
      label: 'uFlowFieldInfluence',
      min: 0,
      max: 1,
      step: 0.001,
    })
    folder.addBinding(particles.uFlowFieldStrength, 'value', {
      label: 'uFlowFieldStrength',
      min: 0,
      max: 10,
      step: 0.001,
    })
    folder.addBinding(particles.uFlowFieldFrequency, 'value', {
      label: 'uFlowFieldFrequency',
      min: 0,
      max: 1,
      step: 0.001,
    })
  }
  createPane()

  const disposeObject3D = (object: THREE.Object3D): void => {
    object.traverse((child) => {
      if (!(child instanceof THREE.Mesh)) return
      child.geometry?.dispose()
      const materials = Array.isArray(child.material) ? child.material : [child.material]
      materials.forEach((material) => {
        if (!material) return
        Object.values(material).forEach((value) => {
          if (value instanceof THREE.Texture) value.dispose()
        })
        material.dispose()
      })
    })
  }

  const dispose = (): void => {
    unsubscribeBeforeRender()

    if (modelScene) {
      modelScene.removeFromParent()
      disposeObject3D(modelScene)
      modelScene = null
    }

    baseGeometry.instance?.dispose()
    baseGeometry.instance = null

    particles.sizes?.dispose()
    particles.colors?.dispose()
    particles.sizes = null
    particles.colors = null
    particles.basePositions = null
    particles.positions = null
    particles.lives = null
    initParticlesCompute = null
    updateParticlesCompute = null

    if (particles.mesh) {
      ;(particles.mesh.material as THREE.Material)?.dispose()
      particles.mesh = null
    }

    disposeObject3D(root)
    scene.value?.remove(root)

    dracoLoader?.dispose()
    dracoLoader = null

    particlesPane?.dispose()
    particlesPane = null
    paneContainer?.remove()
    paneContainer = null
  }

  return { dispose }
}
