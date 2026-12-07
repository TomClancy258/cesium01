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
  instancedBufferAttribute,
  uniform,
  distance,
  fwidth,
  vec2,
  uv,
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
 * 批次 1：油轮顶点 → 静态粒子点云（尚无 GPGPU / compute 流场）
 * 对应 Journey：baseGeometry + Points 显示；下一档再上 instancedArray + compute
 */
export async function setupGpgpuFlowFieldParticlesPhaseOne(
  options: CoffeeSmokeOptions,
): Promise<{ dispose: () => void } | null> {
  const { scene } = options
  if (!scene.value) {
    console.error('[setupGpgpuFlowFieldParticlesPhaseOneTwo] scene is not ready')
    return null
  }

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

  /** 老师 baseGeometry：只取几何数据，不把实体 mesh 留在场景里 */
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
    /** 当前显示用位置（批次 1 静态；批次 2 会改成 compute 写的缓冲） */
    positions: THREE.InstancedBufferAttribute | null
    sizes: THREE.InstancedBufferAttribute | null
    colors: THREE.InstancedBufferAttribute | null
    uSize: THREE.UniformNode<number>
  }

  const particles: Particles = {
    mesh: null,
    count: 0,
    positions: null,
    sizes: null,
    colors: null,
    uSize: uniform(float(0.07)),
  }

  const loadModel = async (): Promise<void> => {
    const loader = createGltfLoader()
    const gltf = await loader.loadAsync('model/ship/oil-tanker-dilapidation.glb')
    const gltfs = await loader.loadAsync('model/others/models.glb')
    const robotGltf = await loader.loadAsync('model/others/robot.glb')

    gltf.scene.name = 'oil-tanker'
    modelScene = gltf.scene
    console.log("gltf.scene", gltf.scene);
    console.log("gltfs.scene", gltfs.scene);
    console.log("robotGltf.scene", robotGltf.scene);
    let sourceMesh: THREE.Mesh | null = null
    // modelScene.traverse((child) => {
    //   if (!sourceMesh && child instanceof THREE.Mesh && child.geometry?.attributes?.position) {
    //     sourceMesh = child
    //   }
    // })
    // if (!sourceMesh) {
    //   throw new Error('[setupGpgpuFlowFieldParticlesPhaseOneTwo] no mesh with position in glb')
    // }
    sourceMesh = modelScene.children[0]

    // 应用世界变换到顶点，点云姿态和油轮一致
    sourceMesh.updateWorldMatrix(true, false)
    const geometry = sourceMesh.geometry.clone()
    geometry.applyMatrix4(sourceMesh.matrixWorld)

    baseGeometry.instance = geometry
    baseGeometry.count = geometry.attributes.position.count

    // 批次 1：不展示实体船，只要顶点当粒子种子
    // root.add(modelScene) 刻意不加
  }

  /**
   * 批次 1：把 baseGeometry.position（+ 可选 color）打成实例属性，Sprite 画点云
   * 对应老师：Particles geometry + Points（此处 WebGPU 用 Sprite + PointsNodeMaterial）
   */
  const createParticles = () => {
    if (!baseGeometry.instance) return

    const count = baseGeometry.count
    particles.count = count

    const positionAttr = baseGeometry.instance.attributes.position as THREE.BufferAttribute
    const positionsArray = new Float32Array(positionAttr.array as Float32Array)
    particles.positions = new THREE.InstancedBufferAttribute(positionsArray, 3)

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

    const instancePosition = instancedBufferAttribute(particles.positions)
    const aSize = instancedBufferAttribute(particles.sizes)
    const aColor = particles.colors
      ? instancedBufferAttribute(particles.colors)
      : null

    const material = new THREE.PointsNodeMaterial({
      positionNode: instancePosition,
      sizeNode: aSize.mul(particles.uSize),
      colorNode: aColor ?? undefined,
      sizeAttenuation: true,
      depthWrite: false,
      // 先不用 Additive，静态看清船体轮廓；批次 3/4 可再开
    })

    material.opacityNode = Fn(() => {
      const radius = float(0.5)
      const distToCenter = distance(uv(), vec2(0.5))
      const aa = max(fwidth(distToCenter), 0.002)
      return distToCenter.smoothstep(radius.sub(aa), radius.add(aa)).oneMinus()
    })()

    particles.mesh = new THREE.Sprite(material)
    particles.mesh.count = count
    // particles.mesh.frustumCulled = false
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

    particlesPane = new Pane({ title: 'GPGPU Particles (batch1)', container: paneContainer })
    const folder = particlesPane.addFolder({ title: 'Particles' })
    folder.addBinding(particles.uSize, 'value', {
      label: 'uSize',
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

    particles.positions?.dispose()
    particles.sizes?.dispose()
    particles.colors?.dispose()
    particles.positions = null
    particles.sizes = null
    particles.colors = null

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
