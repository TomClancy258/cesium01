import * as THREE from 'three/webgpu'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import type { ShallowRef } from 'vue'
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js'
import { Pane } from 'tweakpane'
import {
  Fn,
  vec4,
  atan,
  tangentLocal,
  bitangentLocal,
  normalLocal,
  max,
  varying,
  transformNormalToView,
  range,
  rand,
  objectPosition,
  pow,
  instanceIndex,
  deltaTime,
  PI,
  TWO_PI,
  materialColor,
  greaterThan,
  lessThanEqual,
  length,
  Discard,
  If,
  Else,
  screenSize,
  color,
  not,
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
export async function setupSlicedModel(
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

  let modelScene: THREE.Group | THREE.Object3D | null = null

  const loadModel = async (): Promise<void> => {
    const loader = createGltfLoader()
    const gltf = await loader.loadAsync('model/others/gears.glb')
    // const gltfs = await loader.loadAsync('model/others/models.glb')
    // const robotGltf = await loader.loadAsync('model/others/robot.glb')

    gltf.scene.name = 'gears'
    modelScene = gltf.scene

    root.add(modelScene)
  }

  const sliceParams={
    uStart:uniform(float(0.2)),
    uArc:uniform(float(0.3))
  }

  const addSlice=()=>{
    const material=new THREE.MeshStandardNodeMaterial({
      metalness: 0.5,
      roughness: 0.25,
      envMapIntensity: 0.5,
      color: '#858080',
    })
    const slicedMaterial=new THREE.MeshStandardNodeMaterial({
      metalness: 0.5,
      roughness: 0.25,
      envMapIntensity: 0.5,
      color: '#858080',
      side: THREE.DoubleSide
    })
    modelScene.traverse((child)=>{
      if (child instanceof THREE.Mesh) {
        if ((child.name === 'outerHull')) {
          child.material=slicedMaterial
        }else{
          child.material=material
        }
        child.castShadow = true
        child.receiveShadow = true
      }
    })

    //只要挖洞 → opacityNode + Discard
    // 挖洞 + 背面填色 → colorNode 里一起做（和课同一思路）
    // 参数：跟课就用弧度；想和雷达 uniform 统一就归一化
    // 硬切不要为了「更细腻」改成 smoothstep opacity。

    slicedMaterial.colorNode=Fn(()=>{
      const theta=atan(positionLocal.y,positionLocal.x)
      const theta01=theta.div(TWO_PI).add(0.5)

      const newTheta01=theta01.sub(sliceParams.uStart).sub(0.5).fract()

      If(newTheta01.lessThanEqual(sliceParams.uArc),()=>{
        Discard()
      })

      //TSL 的内联 Fn() 不允许在 If 分支里 return，所以警告会出现，
      // 背面那支也进不了有效返回值，最后总是落到外面的 return materialColor。
      // If(frontFacing.not(),()=>{
      //   return vec3(0.75,0.2,0.3)
      // })

      // return vec3(theta01)
      return select(frontFacing,materialColor,vec3(0.75,0.2,0.3))
      // return materialColor
    })()
  }

  const createPlane=()=>{
    const plane = new THREE.Mesh(
      new THREE.PlaneGeometry(10, 10, 10),
      new THREE.MeshStandardMaterial({ color: '#aaaaaa' })
    )
    plane.receiveShadow = true
    plane.position.x = - 4
    plane.position.y = - 3
    plane.position.z = - 4
    plane.lookAt(new THREE.Vector3(0, 0, 0))
    root.add(plane)
  }

  try {
    await loadModel()
    addSlice()
    createPlane()
  } catch (error) {
    console.error('[setupGpgpuFlowFieldParticlesPhaseOneTwo]', error)
  }

  const timer = new THREE.Timer()
  timer.connect(document)
  const unsubscribeBeforeRender = options.onBeforeRender(() => {
    timer.update()

  })

  let paneContainer: HTMLDivElement | null = null
  let slicePane: Pane | null = null
  const createPane = () => {
    paneContainer = document.createElement('div')
    Object.assign(paneContainer.style, {
      position: 'fixed',
      top: '100px',
      right: '8px',
    })
    document.body.appendChild(paneContainer)

    slicePane = new Pane({ title: 'SlicePane', container: paneContainer })
    const folder = slicePane.addFolder({ title: 'Slice' })
    folder.addBinding(sliceParams.uStart, 'value', {
      label: 'uStart',
      min: 0,
      max: 1,
      step: 0.01,
    })
    folder.addBinding(sliceParams.uArc, 'value', {
      label: 'uArc',
      min: 0,
      max: 1,
      step: 0.01,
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

    particles.base.positions?.dispose()
    particles.base.positions = null

    particles.lives?.dispose()
    particles.lives = null

    particles.positions?.dispose()
    particles.positions = null

    if (particles.mesh) {
      ;(particles.mesh.material as THREE.Material)?.dispose()
      particles.mesh = null
    }

    disposeObject3D(root)
    scene.value?.remove(root)

    dracoLoader?.dispose()
    dracoLoader = null

    slicePane?.dispose()
    slicePane = null
    paneContainer?.remove()
    paneContainer = null
  }

  return { dispose }
}
