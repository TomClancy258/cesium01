import * as THREE from 'three/webgpu'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import type { ShallowRef } from 'vue'
import gsap from 'gsap'
import { Pane } from 'tweakpane'
import {
  Fn,
  max,
  pow,
  screenSize,
  color,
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
  fwidth,
  dot,
  vec2,
  positionWorld,
  vec3,
  sin,
} from 'three/tsl'
import { getAmbientLight, getDirectionalLight } from '@/utils/tsl/classicLights'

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

/** 与泵站一致：Draco 解码器放在 public/draco/gltf */
const DRACO_DECODER_PATH = '/draco/gltf/'

/** Journey 咖啡烟雾烘焙模型，放在 public/model/others/bakedModel.glb */
const SUZANNE_MODEL_URL = 'model/others/suzanne.glb'

/**
 * 咖啡烟雾场景：按泵站方式用 GLTFLoader + Draco 加载 baked 模型。
 */
export async function setupEarth(
  options: CoffeeSmokeOptions,
): Promise<{ dispose: () => void } | null> {
  const { scene } = options
  if (!scene.value) {
    console.error('[setupCoffeSmoke] scene is not ready')
    return null
  }

  const root = new THREE.Group()
  root.name = 'coffee-smoke'
  scene.value.add(root)
  root.position.set(2, 2, -3)

  let dracoLoader: DRACOLoader | null = null
  let suzanneScene: THREE.Group | THREE.Object3D | null = null
  const textureLoader = new THREE.TextureLoader()

  const createGltfLoader = (): GLTFLoader => {
    dracoLoader ??= new DRACOLoader()
    dracoLoader.setDecoderPath(DRACO_DECODER_PATH)

    const loader = new GLTFLoader()
    loader.setDRACOLoader(dracoLoader)
    return loader
  }

  const sunParams={
    position:{
      radius:uniform(float(3)),
      phi:uniform(float(Math.PI*0.5)),
      theta:uniform(float(-Math.PI*0.5))
    }
  }

  let earth=null
  const createEarth=async ()=>{
    const earthDayMap = await textureLoader.loadAsync('/textures/earth/day.jpg')
    const earthNightMap = await textureLoader.loadAsync('/textures/earth/night.jpg')
    const earthSpecularCloudsMap = await textureLoader.loadAsync('/textures/earth/specularClouds.jpg')
    earthDayMap.wrapS = THREE.RepeatWrapping
    earthDayMap.wrapT = THREE.RepeatWrapping
    earthDayMap.colorSpace = THREE.SRGBColorSpace

    earthNightMap.wrapS = THREE.RepeatWrapping
    earthNightMap.wrapT = THREE.RepeatWrapping
    earthNightMap.colorSpace = THREE.SRGBColorSpace

    earthSpecularCloudsMap.wrapS = THREE.RepeatWrapping
    earthSpecularCloudsMap.wrapT = THREE.RepeatWrapping

    const earthGeometry = new THREE.SphereGeometry(4, 64, 64)
    const earthMaterial = new THREE.MeshBasicNodeMaterial({
      // side:THREE.DoubleSide
    })
    earth = new THREE.Mesh(earthGeometry, earthMaterial)
    root.add(earth)

    earthMaterial.colorNode=Fn(()=>{
      //texture=vec4
      const earthDayMapSample=texture(earthDayMap,uv()).rgb
      return earthDayMapSample
    })()
  }

  let sun=null
  const createSun=()=>{
    sun = new THREE.Mesh(
      new THREE.IcosahedronGeometry(0.1, 2),
      new THREE.MeshBasicNodeMaterial()
    )
    sun.position.setFromSphericalCoords(5, sunParams.position.phi.value, sunParams.position.theta.value)
    root.add(sun)
  }
  createSun()

  try {
    await createEarth()
  } catch (error) {
    console.error('[setupCoffeSmoke] failed to load bakedModel', {
      url: SUZANNE_MODEL_URL,
      error,
    })
  }

  const rotateEarth=(elapsed)=>{
    earth.rotation.y=elapsed * 0.2
  }

  const timer = new THREE.Timer()
  timer.connect(document)
  const unsubscribeBeforeRender = options.onBeforeRender(() => {
    timer.update()
    const elapsed = timer.getElapsed()
    rotateEarth(elapsed)
  })

  const disposeObject3D = (object: THREE.Object3D): void => {
    object.traverse((child) => {
      if (!(child instanceof THREE.Mesh)) return
      child.geometry?.dispose()
      const materials = Array.isArray(child.material) ? child.material : [child.material]
      materials.forEach((material) => {
        if (!material) return
        // 与泵站一致：扫材质上所有 Texture，再 dispose material
        Object.values(material).forEach((value) => {
          if (value instanceof THREE.Texture) value.dispose()
        })
        material.dispose()
      })
    })
  }

  const dispose = (): void => {
    if (suzanneScene) {
      root.remove(suzanneScene)
      disposeObject3D(suzanneScene)
      suzanneScene = null
    }

    unsubscribeBeforeRender()
    scene.value?.remove(root)
    dracoLoader?.dispose()
    dracoLoader = null
  }

  return { dispose }
}
