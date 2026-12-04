import * as THREE from 'three/webgpu'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import type { ShallowRef } from 'vue'
import gsap from 'gsap'
import { Pane } from 'tweakpane'
import {
  Fn,
  vec4,
  max,
  range,
  objectPosition,
  pow,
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
  fwidth,
  dot,
  vec2,
  positionWorld,
  vec3,
  sin,
} from 'three/tsl'
import { getAmbientLight, getDirectionalLight, getPointLight } from '@/utils/tsl/classicLights'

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
export async function setupParticlesCursorAnimation(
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

  // 抬起跟手、落下 CPU 衰减（多数项目 / 老师 canvas 渐隐同一思路）
  const cursor = {
    // positionFromParticlesPlan:uniform(vec3(0,0,0)),
    // radius:float(0.3),
    // previousPosition:new THREE.Vector3(0,0,0),
    // distance:uniform(float(0))

    positionFromParticlesPlan: uniform(vec3(0, 0, 0)),
    radius: float(0.3),
    previousPosition: new THREE.Vector3(0, 0, 0),
    lift: uniform(float(0)),
    liftDecay: 0.96, // 越小掉得越快，约 0.95~0.98
    motionScale: 0.05,
  }

  let particles:THREE.Mesh|null=null
  let planeMap=null
  let glowMap=null
  // const atmosphereColor=vec3(0,0,0) //atmosphere的colorNode里拿不到，是particlesMaterial里的局部变量
  const createParticles=async ()=>{
    planeMap = await textureLoader.loadAsync('/textures/floor/black-white-photo/picture-1.png')
    glowMap = await textureLoader.loadAsync('/textures/floor/black-white-photo/glow.png')
    planeMap.wrapS = THREE.RepeatWrapping
    planeMap.wrapT = THREE.RepeatWrapping
    planeMap.colorSpace = THREE.SRGBColorSpace

    const planeGeometry = new THREE.PlaneGeometry(10, 10, 128, 128)
    // planeGeometry.setIndex(null) //不需要
    planeGeometry.deleteAttribute('normal') //点不用法线，省一点内存

    const count = planeGeometry.attributes.position.count
    const positions = planeGeometry.attributes.position.array as Float32Array
    const uvs = planeGeometry.attributes.uv.array as Float32Array

    const positionAttribute = new THREE.InstancedBufferAttribute(positions, 3)
    const uvAttribute = new THREE.InstancedBufferAttribute(uvs, 2)

    const instancePosition = instancedBufferAttribute(positionAttribute)
    const instanceUv = instancedBufferAttribute(uvAttribute)
    const dogSample=texture(planeMap,instanceUv)

    const mapIntensity=dogSample.r
    const radius=float(0.5)

    // const particlesMaterial = new THREE.SpriteNodeMaterial({ //无sizeNode 有scaleNode
    //下者继承于上者
    const particlesMaterial = new THREE.PointsNodeMaterial({ //有sizeNode 有scaleNode且会乘到sizeNode上
      // positionNode: instancePosition,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    })

    particlesMaterial.positionNode = Fn(() => {
      const distFromCursor = cursor.positionFromParticlesPlan.distance(instancePosition)
      const cursorCircleIntensity = distFromCursor
        .smoothstep(0, cursor.radius.mul(3))
        .oneMinus()
        .mul(cursor.lift, 50)
      return instancePosition.add(vec3(0, 0, cursorCircleIntensity))

      // const distFromCursor=cursor.positionFromParticlesPlan.distance(instancePosition)
      // const motionStrength = cursor.distance.min(1) //取它和1之间的最小值
      //// const movingMask=cursor.distance.step(0) //>=0; return1
      // const cursorCircleIntensity=distFromCursor.smoothstep(0,cursor.radius.mul(3)).oneMinus().mul(motionStrength,10)
      // return instancePosition.add(vec3(0,0,cursorCircleIntensity))
    })()

    // particlesMaterial.scaleNode=range(0.01,0.05)
    // particlesMaterial.sizeNode=float(0.1)
    particlesMaterial.sizeNode=Fn(()=>{
      return mapIntensity.mul(0.2)
    })()

    particlesMaterial.colorNode=Fn(()=>{
      return dogSample
      // return vec3(1,0,0)
      // return vec3(mapIntensity)
    })()

    particlesMaterial.opacityNode=Fn(()=>{
      const distToCenter=distance(uv(),vec2(0.5,0.5))
      const aa=max(fwidth(distToCenter),0.002)
      const circle=distToCenter.smoothstep(radius.sub(aa),radius.add(aa)).oneMinus()
      return circle

      // const dist = length(uv().sub(0.5))
      // If(dist.greaterThan(0.5), () => { Discard() })
      // return vec3(mapIntensity.pow(2))
    })()

    particles = new THREE.Sprite(particlesMaterial)
    particles.count = count
    root.add(particles)

    // particlesMaterial.colorNode=Fn(()=>{
    //   const finalColor=vec3(1,1,1)
    //   return finalColor
    // })()

    planeGeometry.dispose() // 数据已拷进 InstancedBufferAttribute，几何可丢
  }

  let interactivePlane:THREE.Mesh|null=null
  const createInteractivePlane=()=>{
    interactivePlane = new THREE.Mesh(
      new THREE.PlaneGeometry(10, 10),
      new THREE.MeshBasicMaterial({ color: 'red', side: THREE.DoubleSide })
    )
    interactivePlane.visible = false
    root.add(interactivePlane)
    options.registerObject?.(interactivePlane)
  }

  const offsetParticles=(hit)=>{
    // const localPosition:THREE.Vector3 = hit.object.worldToLocal(hit.point.clone())
    const localPosition:THREE.Vector3 = particles.worldToLocal(hit.point.clone())
    // const positionWorld=hit.point.clone()
    // console.log("positionWorld", positionWorld);
    // console.log("localPosition", localPosition);
    cursor.positionFromParticlesPlan.value.copy(localPosition)
  }

  const updateCursorLift = () => {
    // const localPosition=cursor.positionFromParticlesPlan.value
    // cursor.distance.value=localPosition.distanceTo(cursor.previousPosition)
    // cursor.previousPosition.copy(localPosition)

    const localPosition = cursor.positionFromParticlesPlan.value
    //相对上一帧移动了多远 × motionScale，再封顶到 1。
    // 动得快 → 接近 1；几乎不动 → 接近 0。
    const instant = Math.min(
      localPosition.distanceTo(cursor.previousPosition) * cursor.motionScale,
      1,
    )
    cursor.previousPosition.copy(localPosition)

    if (instant > cursor.lift.value) { //这一帧比当前鼓包还「猛」→ 立刻抬到 instant（跟手）。
      cursor.lift.value = instant
    } else { //没那么猛（含停住）→ lift *= 0.96 慢慢掉；小到几乎没有就置 0，避免无限漂小数。
      //*= 0.96 是指数衰减：60 帧大约 0.96^60 ≈ 0.09，要好几帧～一两秒才接近 0。看起来就是缓降。
      // 不要用 throttle。 节流会变成一顿一顿往下跳；缓降靠的就是每帧乘一点点。
      cursor.lift.value *= cursor.liftDecay //
      if (cursor.lift.value < 1e-4) cursor.lift.value = 0
    }
    //shader 用 lift 乘圆形成高度，所以：移动时鼓起，停住后在原地缓缓落下。
  }

  try {
    await createParticles()
    createInteractivePlane()
  } catch (error) {
    console.error(error)
  }

  const timer = new THREE.Timer()
  timer.connect(document)
  const unsubscribeBeforeRender = options.onBeforeRender(() => {
    timer.update()
    updateCursorLift()
  })

  //若写了 particlesMaterial.map = planeMap → 会被清掉
  // 若只在 TSL 里 texture(planeMap, uv())，变量是 createParticles 局部的 → 不会扫到，要自己 planeMap?.dispose() / glowMap?.dispose()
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

    disposeObject3D(root) // traverse 会处理 plane 的 geometry / material
    scene.value?.remove(root)

    if (particles) {
      //root.remove(plane) //多余（整棵 root 都要摘掉）
      //plane.geometry.dispose() //多余（且重复 dispose）
      //;(plane.material as THREE.Material).dispose() //多余（且重复）
      planeMap?.dispose()
      glowMap?.dispose()
      particles = null
    }

    if (interactivePlane) {
      options.unregisterObject?.(interactivePlane)
      interactivePlane = null
    }

    dracoLoader?.dispose()
    dracoLoader = null

    // if (plane) {
    //   root.remove(plane)
    //   disposeObject3D(plane)
    // planeMap?.dispose(); glowMap?.dispose()
    //   plane = null
    // }

    // if (plane) {
    //   root.remove(plane)
    //   plane.geometry.dispose()
    //   ;(plane.material as THREE.Material).dispose()
    // planeMap?.dispose(); glowMap?.dispose()
      // plane = null
    // }
  }

  return { dispose,offsetParticles }
}
