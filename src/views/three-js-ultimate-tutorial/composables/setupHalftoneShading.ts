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
export async function setupHalftoneShading(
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
  root.position.set(0, 2, -3)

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

  let material = null
  const createMaterial = () => {
    // options.renderer.toneMapping = THREE.ACESFilmicToneMapping

    //material=new THREE.MeshStandardNodeMaterial({
    material = new THREE.MeshBasicNodeMaterial({
      side: THREE.DoubleSide,
    })

    const halftone = Fn(
      ([
         screenUV01=vec2(0,0),
        gapColor = color('#ff794d'),
        pointColor = color('#8e19b8'),
        repetition = float(100),
        direction = vec3(0, -1, 0),//-y方向
        low=float(-1),
        high=float(1)
      ]) => {
        const screenUV = screenUV01.mul(repetition).fract()
        const distToCenter = distance(screenUV, vec2(0.5))
        const radius = float(0.5)
        const circle = distToCenter.smoothstep(0, radius, distToCenter).oneMinus()

        const normalDir = normalWorld.normalize()
        //[-1,1]
        const intensity = direction.dot(normalDir)
        //smoothstep(-0.8, 1.5)：[-1,-0.8]=>0，[-0.8,1.0]=>[0,平滑但到不了1(因为1.5)]，黑色变少
        intensity.assign(intensity.smoothstep(low, high))

        circle.assign(circle.mul(intensity))
        return mix(gapColor,pointColor,circle)
      },
    )

    material.colorNode = Fn(() => {
      // const gapColor = vec3(0.5, 0.4, 0.2)
      // const pointColor = vec3(0.1, 0.4, 0.9)
      const gapColor = color('#ff794d')
      const pointColor = color('#8e19b8')
      const screenReputation = float(100)

      //分量相除：(x/x, y/y) ≈ (1, 1)（非零处），几乎整屏都是白，不是 UV
      //WebGL 课本里的 gl_FragCoord 才是左下角；TSL 为了跟 WebGPU 对齐，screenCoordinate用的是左上。
      // const screenUV=screenCoordinate.div(screenCoordinate)
      //div(screenSize)会让screenUV的xy轴上的刻度不一致

      //screenSize：当前绘制缓冲的宽高，≈ 画布CSS宽 × pixelRatio，画布CSS高 × pixelRatio
      // const screenUV = screenCoordinate.div(screenSize.y).mul(screenReputation).fract()
      // const distToCenter = distance(screenUV, vec2(0.5))
      // const radius = float(0.5)
      // const circle = distToCenter.smoothstep(0, radius, distToCenter).oneMinus()

      //CSS 尺寸:     800 × 600
      // pixelRatio:   2  //一个 CSS「像素」背后往往有 2*2=4(横向约 2 个、纵向约 2 个) 个真实发光点。
      // screenSize:   约 (1600, 1200)     ← 物理像素
      // screenCoordinate: (0,0) 在左上，到约 (1600, 1200)

      // //-y方向
      // const direction = vec3(0, -1, 0)
      // const normalDir = normalWorld.normalize()
      // //[-1,1]
      // const intensity = direction.dot(normalDir)
      // //[-1,-0.8]=>0，[-0.8,1.0]=>[0,平滑但到不了1(因为1.5)]，黑色变少
      // intensity.assign(intensity.smoothstep(-0.8, 1.5))
      //
      // circle.assign(circle.mul(intensity))
      // return mix(gapColor,pointColor,circle)

      const screenUV = screenCoordinate.div(screenSize.y)
      const light=vec3(0,0,0)
      const ambient=getAmbientLight(vec3(1,1,1),float(1))
      const direction=getDirectionalLight(vec3(0,0,1),vec3(-2,3,1),
        float(20),vec3(0,0,0))
      light.addAssign(ambient)
      light.addAssign(direction)
      const finalColor=halftone(screenUV,color('#ff794d'),color('#8e19b8'),float(100),vec3(0, -1, 0),float(-0.8),float(1.5))
      finalColor.assign(halftone(screenUV,finalColor,color('#ffffff'),float(150),vec3(1.0, 1.0, 0.0),float(0.5),float(1.5)))
      return finalColor.mul(light)
    })()
  }
  createMaterial()

  let torusKnot: THREE.Mesh | null = null
  const createTorusKnot = () => {
    torusKnot = new THREE.Mesh(new THREE.TorusKnotGeometry(0.6, 0.25, 128, 32), material)
    torusKnot.position.x = 3
    root.add(torusKnot)
  }
  createTorusKnot()

  let sphere: THREE.Mesh | null = null
  const createSphere = () => {
    sphere = new THREE.Mesh(new THREE.SphereGeometry(), material)
    sphere.position.x = -3
    root.add(sphere)
  }
  createSphere()

  const loadSuzanneModel = async (): Promise<void> => {
    const loader = createGltfLoader()
    const gltf = await loader.loadAsync('model/others/suzanne.glb')
    const modelName = 'suzanneModel'
    gltf.scene.name = modelName
    suzanneScene = gltf.scene
    suzanneScene.traverse((child) => {
      if (child.isMesh) child.material = material
    })

    root.add(gltf.scene)
  }

  const timer = new THREE.Timer()
  timer.connect(document)
  const unsubscribeBeforeRender = options.onBeforeRender(() => {
    timer.update()
    const elapsed = timer.getElapsed()
    rotateEntities(elapsed)
  })

  const rotateEntities = (elapsed: number) => {
    if (suzanneScene) {
      suzanneScene.rotation.x = -elapsed * 0.1
      suzanneScene.rotation.y = elapsed * 0.2
    }

    if (sphere) {
      sphere.rotation.x = -elapsed * 0.1
      sphere.rotation.y = elapsed * 0.2
    }

    if (torusKnot) {
      torusKnot.rotation.x = -elapsed * 0.1
      torusKnot.rotation.y = elapsed * 0.2
    }
  }

  try {
    await loadSuzanneModel()
  } catch (error) {
    console.error('[setupCoffeSmoke] failed to load bakedModel', {
      url: SUZANNE_MODEL_URL,
      error,
    })
  }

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
