import * as THREE from 'three/webgpu'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import type { ShallowRef } from 'vue'
import { Pane } from 'tweakpane'
import {
  Fn,
  vec4,
  max,
  varying,
  range,
  rand,
  objectPosition,
  pow,
  instanceIndex,
  greaterThan,
  length,
  Discard,
  If,
  screenSize,
  color,
  parallaxUV,
  instancedBufferAttribute,
  float,
  screenCoordinate,
  uniform,
  texture,
  smoothstep,
  distance,
  reflect,
  cameraPosition,
  select,
  remapClamp,
  remap,
  hash,
  step,
  mix,
  addAssign,
  mulAssign,
  negate,
  min,
  frontFacing,
  mul,
  oneMinus,
  mx_noise_float,
  mx_noise_vec3,
  positionLocal,
  rotate,
  normalize,
  normalWorld,
  time,
  uv,
  instancedArray,
  fwidth,
  dot,
  vec2,
  positionWorld,
  vec3,
  sin,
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
export async function setupGpgpuFlowFieldParticlesPhaseOneTwo(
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

  interface Base {
    positions:THREE.InstancedBufferAttribute | null
  }

  interface Particles {
    mesh: THREE.Sprite | null
    count: number
    /** 当前显示用位置（批次 1 静态；批次 2 会改成 compute 写的缓冲） */
    positions: instancedArray | null
    uSize: THREE.UniformNode<number>
    base:Base
  }

  const particles: Particles = {
    mesh: null,
    count: 0,
    positions: null,
    uSize: uniform(float(0.07)),
    base:{
      positions:null
    }
  }

  let ship:THREE.Mesh|null=null
  const loadModel = async (): Promise<void> => {
    const loader = createGltfLoader()
    const gltf = await loader.loadAsync('model/ship/oil-tanker-dilapidation.glb')
    // const gltfs = await loader.loadAsync('model/others/models.glb')
    // const robotGltf = await loader.loadAsync('model/others/robot.glb')

    gltf.scene.name = 'oil-tanker'
    modelScene = gltf.scene
    ship= modelScene.children[0]

    const attributes=ship.geometry.attributes
    const count=attributes.position.count
    const positionArray=attributes.position.array
    const colorArray=attributes.color.array

    createParticles(count,positionArray,colorArray)
  }

  /**
   * 批次 1：把 baseGeometry.position（+ 可选 color）打成实例属性，Sprite 画点云
   * 对应老师：Particles geometry + Points（此处 WebGPU 用 Sprite + PointsNodeMaterial）
   */
  const createParticles = (count:number,positionArray:Float32Array,colorArray:Float32Array) => {
    particles.count=count
    const particlesPositionArray = new Float32Array(positionArray)
    particles.positions = instancedArray(particlesPositionArray,'vec3')

    const sizeArray = new Float32Array(count)
    for (let i = 0; i < count; i++) {
      sizeArray[i] = Math.random()
    }
    const sizeAttribute = new THREE.InstancedBufferAttribute(sizeArray, 1)
    const instanceSize=instancedBufferAttribute(sizeAttribute)

    const particlesColorArray=new Float32Array(colorArray)
    const particlesColorAttribute=new THREE.InstancedBufferAttribute(particlesColorArray,4)
    const instanceColor=instancedBufferAttribute(particlesColorAttribute)

    const material = new THREE.PointsNodeMaterial({
      sizeAttenuation: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending
    })

    material.positionNode=Fn(()=>{
      const positionFromLocal=particles.positions.element(instanceIndex).toVar()
      //material.positionNode 跑在 顶点着色器。WebGPU 里顶点阶段对 storage 基本是 只读，写入要在 compute 里做。
      // const positionFromLocal=particles.positions.element(instanceIndex)
      const windStrength=float(0.5)
      const windFrequency=float(0.2)
      //mx_noise_vec3 回的是 vec3，默认大致在 约 [-1, 1]
      const wind=mx_noise_vec3(
        positionFromLocal.mul(windFrequency).add(time.mul(0.1))
      ).mul(windStrength)
      return positionFromLocal.addAssign(wind)
      //这里无法实现将新坐标写入原数据，所以无法实现流场，写入要在 compute 里做
    })()

    material.sizeNode=Fn(()=>{
      return instanceSize.mul(particles.uSize)
    })()

    material.colorNode=Fn(()=>{
      return instanceColor
    })()

    material.opacityNode = Fn(() => {
      const radius = float(0.5)
      const distToCenter = distance(uv(), vec2(0.5))
      const aa = max(fwidth(distToCenter), 0.002)
      return distToCenter.smoothstep(radius.sub(aa), radius.add(aa)).oneMinus()
    })()

    particles.mesh = new THREE.Sprite(material)
    particles.mesh.count = count
    root.add(particles.mesh)
  }

  try {
    await loadModel()
    // createParticles()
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
