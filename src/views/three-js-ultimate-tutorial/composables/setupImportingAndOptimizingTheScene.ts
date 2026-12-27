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

  const textureLoader = new THREE.TextureLoader()

  let dracoLoader: DRACOLoader | null = null
  let loader: GLTFLoader | null = null

  const createGltfLoader = (): GLTFLoader => {
    dracoLoader = new DRACOLoader()
    dracoLoader.setDecoderPath(DRACO_DECODER_PATH)
    loader = new GLTFLoader()
    loader.setDRACOLoader(dracoLoader)
  }
  createGltfLoader()

  let modelScene: THREE.Group | THREE.Object3D | null = null
  let bakedTexture: THREE.Texture | null = null
  const loadModel = async (): Promise<void> => {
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
      side:THREE.DoubleSide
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
      const noiseSpeed=float(0.1)
      const noiseFrequency=float(5)
      const noiseStrength=float(0.3)
      const noise=mx_noise_float(
        vec3(
          uv().mul(noiseFrequency),
          time.mul(noiseSpeed)
        )
      )
        // .mul(noiseStrength)

      noise.assign(
        mx_noise_float(
          vec3(
            uv().add(noise).mul(noiseFrequency),
            time.mul(noiseSpeed.add(0.1))
          )
        )
          // .mul(0.5).add(0.5)
          // .mul(noiseStrength)
      )

      // noise.addAssign(1)
      // noise.mulAssign(0.5)
//上下都得结果范围在[-1,1]才能映射到[0,1]
//       noise.mulAssign(0.5)
//       noise.addAssign(0.5)

      const uvFromCenter = uv().sub(0.5).mul(2.0)
      const distToCenter = uvFromCenter.length()

      noise.addAssign(distToCenter.sub(0.5).mul(2))

      const maskEdge=float(-0.2)
      const maskAA=max(fwidth(noise),0.002)
      const mask=smoothstep(
        maskEdge.sub(maskAA),
        maskEdge.add(maskAA),
        noise
      ) //smoothstep已经[0,1]了

      const maskColor=color('red')
      const outerColor=color('pink')

      const finalColor=mix(maskColor,outerColor,mask)

      return finalColor
    })()
  }

  let fireflyTexture:THREE.Texture|null=null
  const createFirefly=async ()=>{
    const radius=1
    const count=20
    const size =0.2
    const length=3

    const positions=new Float32Array(count*3)
    const sizes=new Float32Array(count)

    const sphericalPosition = new THREE.Vector3()
    //这是在以原点为中心的球坐标里取一个随机点
    for (let i = 0; i < count; i++) {
      const spherical = new THREE.Spherical(
        radius*(0.7+ 0.3*Math.random()),
        Math.random() * Math.PI, // phi：从 +Y 往下偏多少
        Math.random() * Math.PI * 2 // theta：绕 Y 轴转多少
      )
      //它只是把球坐标 (radius, theta, phi) 转成笛卡尔坐标 (x, y, z)，仍相对局部原点 (0,0,0)，不是世界坐标。
      sphericalPosition.setFromSpherical(spherical)

      const i3=i*3
      positions[i3]=sphericalPosition.x
      positions[i3+1]=sphericalPosition.y
      positions[i3+2]=sphericalPosition.z

      // positions[i3]=(Math.random()-0.5)*length
      // positions[i3+1]=(Math.random()-0.5)*length
      // positions[i3+2]=(Math.random()-0.5)*length

      sizes[i]=Math.random()*size
    }

    const positionAttribute=new THREE.InstancedBufferAttribute(positions,3)
    const sizeAttribute=new THREE.InstancedBufferAttribute(sizes,1)
    //铁砧：positions / velocities / lives 要 compute 爆炸、每帧更新 → 必须 instancedArray。
    //烟花：球面方向 CPU 预烘焙，动画只靠 uProgress → InstancedBufferAttribute 就够。
    const seedPosition = instancedBufferAttribute(positionAttribute)
    const seedSize = instancedBufferAttribute(sizeAttribute)
    fireflyTexture = await textureLoader.loadAsync('/textures/particles/1.png')
    const material = new THREE.PointsNodeMaterial({
      sizeNode: seedSize,
      // positionNode: seedPosition,
      // alphaMap:fireflyTexture,// 灰度当透明度（常用 G 通道）
      blending: THREE.AdditiveBlending,
      transparent: true,
      depthWrite: false,
    })

    const firefly= new THREE.Sprite(material)
    firefly.count = count
    // firefly.position.copy(position)
    // root.worldToLocal(firefly.position)
    firefly.position.y=radius
    firefly.frustumCulled = false
    root.add(firefly)

    material.positionNode=Fn(()=>{
      const offsetSpeed=float(1)
      const offsetStrength=float(1)
      const positionFromLocal=seedPosition.toVar()
      positionFromLocal.y.addAssign(
        sin(time.add(instanceIndex).mul(offsetSpeed))
          .mul(offsetStrength)
          .mul(seedSize)
      )
      // return seedPosition
      return positionFromLocal
    })()

    material.opacityNode=Fn(()=>{
      const uvFromCenter = uv().sub(0.5).mul(2.0)
      const distToCenter = uvFromCenter.length()
      const lightRadius=float(0.3)
      const light=lightRadius.div(distToCenter).sub(lightRadius)
      return light
    })()

  }

  try {
    await loadModel()
   await createFirefly()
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

    disposeObject3D(root)
    scene.value?.remove(root)

    dracoLoader?.dispose()
    dracoLoader = null
    // loader?.dispose()
    loader = null

    slicePane?.dispose()
    slicePane = null
    paneContainer?.remove()
    paneContainer = null

    bakedTexture?.dispose()
    fireflyTexture?.dispose()
  }

  return { dispose }
}
