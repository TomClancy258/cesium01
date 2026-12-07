import * as THREE from 'three/webgpu'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import type { ShallowRef } from 'vue'
import { Pane } from 'tweakpane'
import {
  Fn,
  max,
  float,
  instancedArray,
  instancedBufferAttribute,
  instanceIndex,
  uniform,
  distance,
  fwidth,
  vec2,
  uv,
  mx_noise_vec3,
  time,
  addAssign,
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
 * 批次 2：instancedArray + compute 驱动位置（代替 GPUComputationRenderer）
 * - basePositions：只读原模（老师 uBase）
 * - positions：每帧 compute 更新（老师 uParticles）
 * 本批先用轻微噪声风场证明管线通，批次 3 再上完整 flow field
 */
export async function setupGpgpuFlowFieldParticlesPhaseTwo(
  options: CoffeeSmokeOptions,
): Promise<{ dispose: () => void } | null> {
  const { scene, renderer } = options
  if (!scene.value || !renderer.value) {
    console.error('[setupGpgpuFlowFieldParticlesPhaseOneTwo] scene/renderer is not ready')
    return null
  }

  const threeRenderer = renderer.value

  const root = new THREE.Group()
  root.name = 'gpgpu-flow-field-particles'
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
    /** 老师 uBase：只读种子位置 */
    basePositions: ReturnType<typeof instancedArray> | null
    /** 老师 uParticles：compute 读写的活位置 */
    positions: ReturnType<typeof instancedArray> | null
    sizes: THREE.InstancedBufferAttribute | null
    colors: THREE.InstancedBufferAttribute | null
    uSize: THREE.UniformNode<number>
    /** 批次 2 调试：风场强度，0=静止 */
    uWindStrength: THREE.UniformNode<number>
  }

  const particles: Particles = {
    mesh: null,
    count: 0,
    basePositions: null,
    positions: null,
    sizes: null,
    colors: null,
    uSize: uniform(float(0.07)),
    uWindStrength: uniform(float(0.002)),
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
      throw new Error('[setupGpgpuFlowFieldParticlesPhaseOneTwo] no mesh with position in glb')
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
    //顶点个数，总长度=count*3
    particles.count = count

    const positionAttr = baseGeometry.instance.attributes.position as THREE.BufferAttribute
    // console.log("baseGeometry.instance.attributes", baseGeometry.instance.attributes);

    const baseSeed = new Float32Array(positionAttr.array as Float32Array)
    const seed = new Float32Array(positionAttr.array as Float32Array)

    //都是返回StorageBufferNode数据，类似于但不等于InstancedBufferAttribute，即规定多少个为一组

    // Storage：base 只读副本 + live 可写副本（对应老师两张纹理）
    particles.basePositions = instancedArray(baseSeed, 'vec3')
    //按每3个float 一个 vec3 来读，一共 seed.length / 3 个元素，之后才能：
    //particles.positions.element(instanceIndex) // → vec3
    particles.positions = instancedArray(seed, 'vec3') //用seed数组里的已有数据来以三个为一组，来生成都是返回StorageBufferNode
    // console.log("particles.positions", particles.positions);
    // const positions2=instancedArray(2000, 'vec3') //创建2000个vec3（3个为一组）的扁平数组，总数=2000*3=6000个0，
    // console.log("positions2", positions2);

    const sizesArray = new Float32Array(count)
    for (let i = 0; i < count; i++) sizesArray[i] = Math.random()
    particles.sizes = new THREE.InstancedBufferAttribute(sizesArray, 1)

    const colorAttr = baseGeometry.instance.attributes.color as THREE.BufferAttribute | undefined
    console.log("colorAttr", colorAttr);
    if (colorAttr) {
      particles.colors = new THREE.InstancedBufferAttribute(
        new Float32Array(colorAttr.array as Float32Array),
        colorAttr.itemSize,
      )
    }

    const aSize = instancedBufferAttribute(particles.sizes)
    const aColor = particles.colors ? instancedBufferAttribute(particles.colors) : null

    // —— compute：初始化（从 base 拷到 live；批次 2 也可用，方便以后重生）——
    //预烘焙，生成船的初始位置形状
    initParticlesCompute = Fn(() => {
      const live = particles.positions!.element(instanceIndex)
      const base = particles.basePositions!.element(instanceIndex)
      live.assign(base)
    })().compute(count)

    // —— compute：每帧轻推（批次 2 通管线；批次 3 换成三轴 flow field）——
    //在预烘焙得到的船形状上，进行实时改变船的形状
    updateParticlesCompute = Fn(() => {
      const live = particles.positions!.element(instanceIndex)
      const wind = mx_noise_vec3(live.add(time.mul(0.01))).mul(particles.uWindStrength)
      live.addAssign(wind)
    })().compute(count)

    threeRenderer.compute(initParticlesCompute)

    const material = new THREE.PointsNodeMaterial({
      // 读 storage，不再读 InstancedBufferAttribute 位置
      positionNode: Fn(() => particles.positions!.element(instanceIndex))(),
      sizeNode: aSize.mul(particles.uSize),
      colorNode: aColor ?? undefined,
      sizeAttenuation: true,
      depthWrite: false,
    })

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
    console.error('[setupGpgpuFlowFieldParticlesPhaseOneTwo]', error)
  }

  const timer = new THREE.Timer()
  timer.connect(document)
  const unsubscribeBeforeRender = options.onBeforeRender(() => {
    timer.update()
    // 对应老师：gpgpu.computation.compute()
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

    particlesPane = new Pane({ title: 'GPGPU Particles (batch2)', container: paneContainer })
    const folder = particlesPane.addFolder({ title: 'Particles' })
    folder.addBinding(particles.uSize, 'value', {
      label: 'uSize',
      min: 0,
      max: 1,
      step: 0.001,
    })
    folder.addBinding(particles.uWindStrength, 'value', {
      label: 'uWindStrength',
      min: 0,
      max: 0.02,
      step: 0.0001,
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

    // instancedArray 一般随节点图释放；attribute 仍手动 dispose
    particles.sizes?.dispose()
    particles.colors?.dispose()
    particles.sizes = null
    particles.colors = null
    particles.basePositions = null
    particles.positions = null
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
