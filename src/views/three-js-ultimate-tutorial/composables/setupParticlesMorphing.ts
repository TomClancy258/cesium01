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
export async function setupParticlesMorphing(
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
  const textureLoader = new THREE.TextureLoader()

  const createGltfLoader = (): GLTFLoader => {
    dracoLoader ??= new DRACOLoader()
    dracoLoader.setDecoderPath(DRACO_DECODER_PATH)

    const loader = new GLTFLoader()
    loader.setDRACOLoader(dracoLoader)
    return loader
  }

  let modelsScene: THREE.Group | THREE.Object3D | null = null
  interface Particles {
    maxCount: number
    positions: THREE.InstancedBufferAttribute[]
    sizes: THREE.InstancedBufferAttribute | null
    uProgress: THREE.UniformNode<number>
    uSize: THREE.UniformNode<number>
  }
  const particles: Particles = {
    maxCount: 0,
    positions: [],
    sizes: null,
    uProgress: uniform(float(0)),
    uSize: uniform(float(0.5)),
  }

  const loadModels = async (): Promise<void> => {
    const loader = createGltfLoader()
    const gltf = await loader.loadAsync('model/others/models.glb')
    const modelName = 'models'
    gltf.scene.name = modelName
    modelsScene = gltf.scene
    // console.log("gltf", gltf);
    // suzanneScene.traverse((child) => {
    //   if (child.isMesh) child.material = material
    // })

    const positions = modelsScene.children.map((child) => child.geometry.attributes.position as THREE.BufferAttribute)
    // console.log("positions", positions);
    positions.forEach((position:THREE.BufferAttribute) => {
      if (position.count > particles.maxCount) {
        particles.maxCount = position.count
      }
    })

    positions.forEach((position:THREE.BufferAttribute) => {
      const originalArray = position.array
      const newArray = new Float32Array(particles.maxCount * 3)

      for (let i = 0; i < particles.maxCount; i++) {
        const i3 = i * 3

        if (i3 < originalArray.length) {
          newArray[i3 + 0] = originalArray[i3 + 0]
          newArray[i3 + 1] = originalArray[i3 + 1]
          newArray[i3 + 2] = originalArray[i3 + 2]
        } else {
          const randomIndex = Math.floor(position.count * Math.random()) * 3
          newArray[i3 + 0] = originalArray[randomIndex + 0]
          newArray[i3 + 1] = originalArray[randomIndex + 1]
          newArray[i3 + 2] = originalArray[randomIndex + 2]
        }
      }

      particles.positions.push(new THREE.InstancedBufferAttribute(newArray, 3))
    })

    // CPU 预烘焙 aSize（对齐 Journey），每颗粒子一个随机大小
    const sizesArray = new Float32Array(particles.maxCount)
    for (let i = 0; i < particles.maxCount; i++) {
      sizesArray[i] = Math.random()
    }
    particles.sizes = new THREE.InstancedBufferAttribute(sizesArray, 1)
    // root.add(gltf.scene)
  }

  let particlesMesh:THREE.Mesh|null=null
  const createParticles=()=>{
    const sourcePositionAttribute = particles.positions[0]
    const targetPositionAttribute = particles.positions[1]
    // 他是 tsl 节点，别放进 particles.positions 里
    const sourceInstancePosition = instancedBufferAttribute(sourcePositionAttribute)
    const targetInstancePosition = instancedBufferAttribute(targetPositionAttribute)
    const aSize = instancedBufferAttribute(particles.sizes!)

    const particlesMaterial = new THREE.PointsNodeMaterial({
      // positionNode: instancePosition,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      sizeAttenuation: true,
    })

    particlesMesh = new THREE.Sprite(particlesMaterial)
    particlesMesh.count = particles.maxCount
    root.add(particlesMesh)

    particlesMaterial.positionNode=Fn(()=>{
      //noise=[0,1]
      // const noise=mx_noise_float(sourceInstancePosition).add(1).mul(0.5)

      //没有固定全部粒子在其自己的 0.4 内完成变换
      // const progress=particles.uProgress.smoothstep(noise,1)
      // const positionFromLocal=progress.mix(sourceInstancePosition,targetInstancePosition)

      const sourceNoise=mx_noise_float(sourceInstancePosition)
      const targetNoise=mx_noise_float(targetInstancePosition)
      const noise = mix(sourceNoise, targetNoise, particles.uProgress);
      noise.assign(noise.add(1).mul(0.5))

      const duration=float(0.6)
      const delay=duration.oneMinus().mul(noise)
      const end=delay.add(duration)
      const progress=particles.uProgress.smoothstep(delay,end)
      const positionFromLocal=progress.mix(sourceInstancePosition,targetInstancePosition)

      return positionFromLocal
    })()

    particlesMaterial.sizeNode = aSize.mul(particles.uSize,0.3)
    //方案	                                  区别
    // hash(instanceIndex)                  GPU，值和instanceIndex有关
    // rand(position.xy)                    和顶点坐标有关
    // InstancedBufferAttribute（aSize）     CPU 预烘焙，完全随机

    particlesMaterial.opacityNode = Fn(() => {
      const radius = float(0.5)
      const distToCenter = distance(uv(), vec2(0.5, 0.5))
      const aa = max(fwidth(distToCenter), 0.002)
      const circle = distToCenter.smoothstep(radius.sub(aa), radius.add(aa)).oneMinus()
      return circle
    })()
  }


  try {
    await loadModels()
    createParticles()
  } catch (error) {
    console.error(error)
  }

  const timer = new THREE.Timer()
  timer.connect(document)
  const unsubscribeBeforeRender = options.onBeforeRender(() => {
    timer.update()
  })

  let paneContainer=null
  let particlesPane=null
  const createPane = () => {
    //不会自动清掉。 局部变量出作用域，只是 JS 里没名字了；DOM 和 Pane 内部监听还挂着。
    paneContainer = document.createElement('div')
    Object.assign(paneContainer.style, {
      position: 'fixed',
      top: '100px',
      right: '8px',
      // zIndex: '1000',
    })
    document.body.appendChild(paneContainer)

    particlesPane = new Pane({ title: 'ModelParticles', container:paneContainer })

    const particlesFolder = particlesPane.addFolder({ title: 'Particles' })
    particlesFolder.addBinding(particles.uProgress, 'value', {
      label: 'uProgress',
      min: 0,
      max: 1,
      step: 0.01,
    })
    particlesFolder.addBinding(particles.uSize, 'value', {
      label: 'uSize',
      min: 0,
      max: 2,
      step: 0.01,
    })

    // const earthFolder = particlesPane.addFolder({ title: 'Earth' })
    // earthFolder.addBinding(earthParams.atmosphere.uTwilightColor, 'value', {
    //   label: 'uTwilightColor',
    //   color: { type: 'float' },
    // })
  }
  createPane()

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
    unsubscribeBeforeRender()

    // glb 场景：即使没 root.add，也要清几何/材质
    if (modelsScene) {
      modelsScene.removeFromParent()
      disposeObject3D(modelsScene)
      modelsScene = null
    }

    // 从模型拷出来的实例属性
    particles.positions.forEach((attr) => attr.dispose())
    particles.positions.length = 0
    particles.sizes?.dispose()
    particles.sizes = null

    disposeObject3D(root) // Sprite 不走 Mesh 分支时，下面再兜底
    if (particlesMesh) {
      const mat = particlesMesh.material as THREE.Material
      mat?.dispose()
      particlesMesh = null
    }

    scene.value?.remove(root)

    dracoLoader?.dispose()
    dracoLoader = null

    if (particlesPane) {
      particlesPane.dispose()
      particlesPane = null
    }
    if (paneContainer) {
      paneContainer.remove()
      paneContainer = null
    }
  }

  return { dispose }
}
