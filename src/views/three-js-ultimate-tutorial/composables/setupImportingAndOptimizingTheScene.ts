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
export async function setupImportingAndOptimizingTheScene(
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
  root.position.set(1, 1, 1)

  let dracoLoader: DRACOLoader | null = null

  const createGltfLoader = (): GLTFLoader => {
    dracoLoader ??= new DRACOLoader()
    dracoLoader.setDecoderPath(DRACO_DECODER_PATH)
    const loader = new GLTFLoader()
    loader.setDRACOLoader(dracoLoader)
    return loader
  }

  let modelScene: THREE.Group | THREE.Object3D | null = null
  let bakedTexture: THREE.Texture | null = null
  const loadModel = async (): Promise<void> => {
    const loader = createGltfLoader()
    // const gltf = await loader.loadAsync('model/others/portal-separate.glb')
    const gltf = await loader.loadAsync('model/others/portal-merge.glb')
    bakedTexture = await new THREE.TextureLoader().loadAsync('/textures/baked/backed.jpg')
    // const gltf = await loader.loadAsync('model/others/猫膏.glb')
    // bakedTexture = await new THREE.TextureLoader().loadAsync('/textures/baked/maogao_d.png')

    // const gltf = await loader.loadAsync('model/others/崩坏猫猫糕.glb')
    // bakedTexture = await new THREE.TextureLoader().loadAsync('/textures/baked/崩坏猫猫糕-线稿.png')

    // const gltf = await loader.loadAsync('model/others/崩坏猫猫糕01.glb')
    // bakedTexture = await new THREE.TextureLoader().loadAsync('/textures/baked/cat-baked-hdr-01.png')

    // bakedTexture.wrapS = THREE.RepeatWrapping
    // bakedTexture.wrapT = THREE.RepeatWrapping
    bakedTexture.flipY = false
    bakedTexture.colorSpace = THREE.SRGBColorSpace

    gltf.scene.name = 'gears'
    modelScene = gltf.scene
    modelScene.rotation.y=Math.PI

    root.add(modelScene)

    const bakedMaterial=new THREE.MeshBasicNodeMaterial({
      map:bakedTexture
    })
    const portalLightMaterial = new THREE.MeshBasicNodeMaterial({
      // color: 0xffffff
    })
    const poleLightMaterial = new THREE.MeshBasicNodeMaterial({ color: 0xffffe5 })

    // modelScene.traverse((child)=>{
    //   if (child instanceof THREE.Mesh) {
    //       // child.material=bakedMaterial
    //     console.log("child.name", child.name);
    //     console.log("child", child);
    //     console.log('\n')
    //   }
    // })

    const bakedMesh = modelScene.getObjectByName('baked')
    const portalLightMesh = modelScene.getObjectByName('portalLight')
    const poleLightLeftMesh = modelScene.getObjectByName('poleLightLeft')
    const poleLightRightMesh = modelScene.getObjectByName('poleLightRight')

    bakedMesh.material = bakedMaterial
    portalLightMesh.material = portalLightMaterial
    poleLightLeftMesh.material = poleLightMaterial
    poleLightRightMesh.material = poleLightMaterial

    portalLightMaterial.colorNode=Fn(()=>{
      return vec3(uv(),1)
    })()
  }

  try {
    await loadModel()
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
  // createPane()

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

    bakedTexture?.dispose()
  }

  return { dispose }
}
